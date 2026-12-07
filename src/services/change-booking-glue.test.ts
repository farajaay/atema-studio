// Glue tests for the change-booking Edge Function wiring (handlers.ts) with a
// mocked Supabase client. The pure policy engines (reschedule / otp / change
// math) have their own suites — these tests cover what was previously
// untested: token gating, OTP issuance/consumption, catalogue recompute,
// the DB writes, and what goes out over WhatsApp.

import { describe, it, expect } from 'vitest';
import {
  routeChangeRequest, type HandlerEnv,
} from '../../supabase/functions/change-booking/handlers';
import { hashOtp } from '../../supabase/functions/_shared/otp';
import { computePackageChange } from '../../supabase/functions/_shared/change';

// ── Mock Supabase client ──────────────────────────────────────────────────────
interface Call {
  table: string;
  op: 'select' | 'insert' | 'update';
  payload?: unknown;
  filters: Array<[string, unknown[]]>;
}
type Resp = { data?: unknown; error?: { message: string } | null };

function mockDb(route: (call: Call) => Resp | undefined) {
  const calls: Call[] = [];
  function from(table: string) {
    const call: Call = { table, op: 'select', filters: [] };
    calls.push(call);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const builder: any = {};
    for (const m of ['select', 'eq', 'neq', 'is', 'in', 'order', 'limit', 'gte']) {
      builder[m] = (...args: unknown[]) => { call.filters.push([m, args]); return builder; };
    }
    builder.insert = (payload: unknown) => { call.op = 'insert'; call.payload = payload; return builder; };
    builder.update = (payload: unknown) => { call.op = 'update'; call.payload = payload; return builder; };
    const resolve = () => Promise.resolve(route(call) ?? { data: null, error: null });
    builder.maybeSingle = resolve;
    builder.single = resolve;
    builder.then = (onF?: unknown, onR?: unknown) =>
      resolve().then(onF as never, onR as never);
    return builder;
  }
  return { client: { from }, calls };
}

const filterValue = (call: Call, name: string) =>
  call.filters.find(([m]) => m === name)?.[1];

// ── Fixtures ──────────────────────────────────────────────────────────────────
const TOKEN = 'a'.repeat(40);
const isoPlus = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const TODAY = () => new Date().toISOString().slice(0, 10);

function booking(over: Record<string, unknown> = {}) {
  return {
    id: 'b-1', booking_ref: 'ATEMA-260612-TESTREF1',
    customer_name: 'نورة', customer_phone: '+966512345678',
    customer_email: 'noura@example.test',
    package_id: 3, addon_ids: [],
    event_date: isoPlus(14), event_time: '18:00',
    location: 'الجبيل', status: 'confirmed', payment_status: 'paid',
    subtotal: 5200, vat: 780, total: 5980,
    vat_enabled: true, reschedule_count: 0,
    manage_token: TOKEN, discount_amount: 0,
    ...over,
  };
}

interface SentEmail { to: string; subject: string; html: string; text: string }
function env(
  messages: Array<{ phone?: string; message: string }> = [],
  emails: SentEmail[] = [],
  emailStatus: 'sent' | 'skipped' | 'failed' = 'sent',
): HandlerEnv {
  return {
    ownerPhone: '+966500000000',
    ownerEmail: 'studio@example.test',
    siteOrigin: 'https://example.test',
    notify: async (phone, message) => { messages.push({ phone, message }); },
    sendEmail: async ({ to, subject, html, text }) => {
      emails.push({ to, subject, html, text });
      return { status: emailStatus };
    },
    today: TODAY,
  };
}

/** Default router: token lookup hits, WA enabled, every write succeeds. */
function defaultRoute(b = booking()) {
  return (call: Call): Resp | undefined => {
    if (call.table === 'bookings' && call.op === 'select' && filterValue(call, 'eq')?.[0] === 'manage_token') {
      return { data: b };
    }
    if (call.table === 'app_settings') return { data: { wa_enabled: true } };
    return { data: null, error: null };
  };
}

// ── Token gate ────────────────────────────────────────────────────────────────
describe('routeChangeRequest token gate', () => {
  it('rejects a short token without touching the database', async () => {
    const db = mockDb(() => ({ data: null }));
    const res = await routeChangeRequest(db.client, { action: 'reschedule', token: 'short' }, env());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('token_invalid');
    expect(db.calls.length).toBe(0);
  });

  it('404s an unknown token', async () => {
    const db = mockDb(() => ({ data: null }));
    const res = await routeChangeRequest(db.client, { action: 'reschedule', token: TOKEN }, env());
    expect(res.status).toBe(404);
  });

  it('422s a cancelled booking before reaching any handler', async () => {
    const db = mockDb(defaultRoute(booking({ status: 'cancelled' })));
    const res = await routeChangeRequest(db.client, { action: 'request_otp', token: TOKEN }, env());
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe('booking_cancelled');
  });
});

// ── Reschedule ────────────────────────────────────────────────────────────────
describe('reschedule glue', () => {
  it('moves the date, bumps the counter, audits, and notifies both parties', async () => {
    const messages: Array<{ phone?: string; message: string }> = [];
    const newDate = isoPlus(20);
    const db = mockDb(defaultRoute());
    const res = await routeChangeRequest(db.client,
      { action: 'reschedule', token: TOKEN, newDate, newTime: '19:00' }, env(messages));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, eventDate: newDate, rescheduleCount: 1 });

    const upd = db.calls.find(c => c.table === 'bookings' && c.op === 'update');
    expect(upd?.payload).toMatchObject({ event_date: newDate, event_time: '19:00', reschedule_count: 1 });

    const audit = db.calls.find(c => c.table === 'booking_changes' && c.op === 'insert');
    expect(audit?.payload).toMatchObject({ kind: 'reschedule', actor: 'customer' });

    expect(messages).toHaveLength(2); // bride + owner
    expect(messages[0].message).toContain(newDate);
  });

  it('409s when the new date is taken and writes nothing', async () => {
    const db = mockDb((call) => {
      if (call.table === 'bookings' && call.op === 'select') {
        if (filterValue(call, 'eq')?.[0] === 'manage_token') return { data: booking() };
        return { data: [{ id: 'someone-else' }] }; // clash probe
      }
      if (call.table === 'app_settings') return { data: { wa_enabled: true } };
      return { data: null };
    });
    const res = await routeChangeRequest(db.client,
      { action: 'reschedule', token: TOKEN, newDate: isoPlus(20) }, env());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('date_unavailable');
    expect(db.calls.some(c => c.table === 'bookings' && c.op === 'update')).toBe(false);
  });

  it('always emails bride + studio, and reports both channels when WA is on', async () => {
    const messages: Array<{ phone?: string; message: string }> = [];
    const emails: SentEmail[] = [];
    const db = mockDb(defaultRoute());
    const res = await routeChangeRequest(db.client,
      { action: 'reschedule', token: TOKEN, newDate: isoPlus(20), newTime: '19:00' },
      env(messages, emails));

    expect(res.status).toBe(200);
    expect((await res.json()).notified).toEqual({ wa: true, email: true });
    expect(emails.map(e => e.to).sort()).toEqual(['noura@example.test', 'studio@example.test']);
    expect(messages.length).toBe(2); // bride + owner WA
  });

  it('skips WhatsApp entirely when the switch is off — email only, honestly reported', async () => {
    const messages: Array<{ phone?: string; message: string }> = [];
    const emails: SentEmail[] = [];
    const db = mockDb((call) => {
      if (call.table === 'bookings' && call.op === 'select' && filterValue(call, 'eq')?.[0] === 'manage_token') {
        return { data: booking() };
      }
      if (call.table === 'app_settings') return { data: { wa_enabled: false } };
      return { data: null, error: null };
    });
    const res = await routeChangeRequest(db.client,
      { action: 'reschedule', token: TOKEN, newDate: isoPlus(20) }, env(messages, emails));

    expect(res.status).toBe(200);
    expect((await res.json()).notified).toEqual({ wa: false, email: true });
    expect(messages.length).toBe(0);           // WA code path never entered
    expect(emails.length).toBe(2);             // bride confirmation + studio alert
  });
});

// ── OTP issuance ──────────────────────────────────────────────────────────────
describe('request_otp glue', () => {
  it('stores only the salted hash, emails the code, never returns it', async () => {
    const emails: SentEmail[] = [];
    const db = mockDb(defaultRoute());
    const res = await routeChangeRequest(db.client, { action: 'request_otp', token: TOKEN }, env([], emails));

    expect(res.status).toBe(200);
    const resBody = await res.json();
    expect(resBody).toMatchObject({ ok: true, channel: 'email' });
    const ins = db.calls.find(c => c.table === 'booking_otps' && c.op === 'insert');
    const row = ins?.payload as { code_hash: string; salt: string; expires_at: string };
    expect(row.code_hash).toBeTruthy();
    expect(row.salt).toBeTruthy();
    expect(new Date(row.expires_at).getTime()).toBeGreaterThan(Date.now());

    // The emailed code (to the address on file) hashes to exactly what was stored…
    const mail = emails.find(e => e.to === 'noura@example.test');
    expect(mail).toBeTruthy();
    // The code follows the ": " after the booking ref — match there so the
    // ref's own digits (…-260612-…) don't shadow it.
    const code = mail?.text.match(/:\s*(\d{6})\b/)?.[1];
    expect(code).toBeTruthy();
    expect(await hashOtp(code!, row.salt)).toBe(row.code_hash);
    // …and the code never appears in the stored row, the subject, or the response.
    expect(row.code_hash).not.toContain(code);
    expect(mail?.subject).not.toContain(code!);
    expect(JSON.stringify(resBody)).not.toContain(code);
    // The anti-phishing line ships with every code.
    expect(mail?.text).toContain('لن يطلبه منكِ أبداً');
  });

  it('does not claim "sent" when there is no email on file', async () => {
    const emails: SentEmail[] = [];
    const db = mockDb(defaultRoute(booking({ customer_email: null })));
    const res = await routeChangeRequest(db.client, { action: 'request_otp', token: TOKEN }, env([], emails));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false, error: 'no_email_on_file' });
    // No code is minted when it can't be delivered.
    expect(db.calls.some(c => c.table === 'booking_otps' && c.op === 'insert')).toBe(false);
    expect(emails).toHaveLength(0);
  });

  it('advances to code entry even on a flaky SMTP status (code is already stored)', async () => {
    // The OTP row is minted BEFORE sending and the email now goes out in the
    // background, so a flaky/failed SMTP status must NOT block code entry — the
    // handler returns ok:true optimistically (delivery is best-effort + audited).
    // Hard-failing stranded the bride with a code she'd actually received.
    const emails: SentEmail[] = [];
    const db = mockDb(defaultRoute());
    const res = await routeChangeRequest(db.client, { action: 'request_otp', token: TOKEN }, env([], emails, 'failed'));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    // The code WAS minted (so a delivered-but-flaky-status email still works).
    expect(db.calls.some(c => c.table === 'booking_otps' && c.op === 'insert')).toBe(true);
  });
});

// ── Package change ────────────────────────────────────────────────────────────
const PKG_ROYAL = { id: 4, price: 10500, active: true, name_ar: 'الملكية', name_en: 'Royal' };
const ADDON_HENNA = { id: 'henna', price: 2400, active: true };

async function otpRow(code: string) {
  const salt = 'fixed-salt';
  return {
    id: 'otp-1', code_hash: await hashOtp(code, salt), salt,
    expires_at: new Date(Date.now() + 5 * 60_000).toISOString(), attempts: 0,
  };
}

function changeRoute(opts: { otp?: Awaited<ReturnType<typeof otpRow>> | null; b?: ReturnType<typeof booking>; pkg?: typeof PKG_ROYAL | null; settings?: Record<string, unknown> }) {
  const b = opts.b ?? booking();
  return (call: Call): Resp | undefined => {
    if (call.table === 'bookings' && call.op === 'select') return { data: b };
    if (call.table === 'app_settings') return { data: { wa_enabled: true, ...opts.settings } };
    if (call.table === 'booking_otps' && call.op === 'select') return { data: opts.otp ?? null };
    // Atomic single-use consume: `update … is(consumed_at, null) … select()`
    // returns the row exactly once — the mock always "wins" the race.
    if (call.table === 'booking_otps' && call.op === 'update' &&
        (call.payload as { consumed_at?: string })?.consumed_at) return { data: { id: 'otp-1' } };
    if (call.table === 'packages') return { data: opts.pkg === undefined ? PKG_ROYAL : opts.pkg };
    if (call.table === 'addons') return { data: [ADDON_HENNA] };
    return { data: null, error: null };
  };
}

describe('change_package glue', () => {
  it('401s when no unconsumed OTP exists', async () => {
    const db = mockDb(changeRoute({ otp: null }));
    const res = await routeChangeRequest(db.client,
      { action: 'change_package', token: TOKEN, otp: '123456', packageId: 4 }, env());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('otp_required');
  });

  it('counts a wrong code as an attempt and rejects it', async () => {
    const db = mockDb(changeRoute({ otp: await otpRow('111111') }));
    const res = await routeChangeRequest(db.client,
      { action: 'change_package', token: TOKEN, otp: '222222', packageId: 4 }, env());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('otp_mismatch');
    const upd = db.calls.find(c => c.table === 'booking_otps' && c.op === 'update');
    expect(upd?.payload).toMatchObject({ attempts: 1 });
    expect(db.calls.some(c => c.table === 'bookings' && c.op === 'update')).toBe(false);
  });

  it('rejects an inactive package after consuming the OTP', async () => {
    const db = mockDb(changeRoute({
      otp: await otpRow('123456'), pkg: { ...PKG_ROYAL, active: false },
    }));
    const res = await routeChangeRequest(db.client,
      { action: 'change_package', token: TOKEN, otp: '123456', packageId: 4 }, env());
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe('package_invalid');
  });

  it('recomputes totals from the catalogue, persists the top-up, and links the payment', async () => {
    const messages: Array<{ phone?: string; message: string }> = [];
    const db = mockDb(changeRoute({ otp: await otpRow('123456') }));
    const res = await routeChangeRequest(db.client, {
      action: 'change_package', token: TOKEN, otp: '123456',
      packageId: 4, addOnIds: ['henna'],
      // A forged client total must be ignored:
      total: 1,
    }, env(messages));

    expect(res.status).toBe(200);
    const body = await res.json();
    // Royal 10,500 + henna 2,400 + Jubail fee 0 — exactly the pure engine's math.
    const expected = computePackageChange({
      newGrossSubtotal: 12900, oldTotal: 5980, discountAmount: 0, vatEnabled: true,
    });
    expect(body).toMatchObject({
      ok: true, subtotal: expected.subtotal, vat: expected.vat,
      total: expected.total, topUpDue: expected.topUpDue, direction: 'top_up',
    });

    const updates = db.calls.filter(c => c.table === 'bookings' && c.op === 'update');
    expect(updates[0].payload).toMatchObject({
      package_id: 4, addon_ids: ['henna'],
      subtotal: expected.subtotal, vat: expected.vat, total: expected.total,
    });
    expect(updates[1].payload).toMatchObject({ topup_amount_due: expected.topUpDue });

    const consumed = db.calls.find(c => c.table === 'booking_otps' && c.op === 'update');
    expect((consumed?.payload as { consumed_at?: string }).consumed_at).toBeTruthy();

    // The bride's WA message carries the manage link so she can pay the top-up.
    const sms = messages.find(m => m.phone === '+966512345678');
    expect(sms?.message).toContain(`https://example.test/#/manage/${TOKEN}`);
  });

  // «هدية من أتيما» carries on through every edit.
  const OFFER_ON  = { promo_enabled: true,  promo_percent: 15, promo_min_price: 5500 };
  const OFFER_OFF = { promo_enabled: false, promo_percent: 15, promo_min_price: 5500 };
  const expectedFor = (pct: number) => computePackageChange({
    newGrossSubtotal: 10500 - Math.round(10500 * pct / 100), oldTotal: 5980,
    discountAmount: 0, vatEnabled: true,
  });

  it('gives a booking made before the offer the live gift when she edits, and locks it in', async () => {
    const db = mockDb(changeRoute({ otp: await otpRow('123456'), settings: OFFER_ON }));
    const res = await routeChangeRequest(db.client,
      { action: 'change_package', token: TOKEN, otp: '123456', packageId: 4 }, env());
    expect(res.status).toBe(200);
    expect((await res.json()).total).toBe(expectedFor(15).total);
    const promoWrite = db.calls.find(c => c.table === 'bookings' && c.op === 'update' &&
      (c.payload as Record<string, unknown>).promo_percent !== undefined);
    expect(promoWrite?.payload).toMatchObject({ promo_percent: 15, promo_amount: 1575 });
  });

  it('keeps HER booked percentage even after the owner switches the offer off', async () => {
    const db = mockDb(changeRoute({
      otp: await otpRow('123456'), settings: OFFER_OFF, b: booking({ promo_percent: 10 }),
    }));
    const res = await routeChangeRequest(db.client,
      { action: 'change_package', token: TOKEN, otp: '123456', packageId: 4 }, env());
    expect((await res.json()).total).toBe(expectedFor(10).total);
  });

  it('charges full price when there is no offer and none was booked', async () => {
    const db = mockDb(changeRoute({ otp: await otpRow('123456'), settings: OFFER_OFF }));
    const res = await routeChangeRequest(db.client,
      { action: 'change_package', token: TOKEN, otp: '123456', packageId: 4 }, env());
    expect((await res.json()).total).toBe(expectedFor(0).total);
  });

  it('422s when the event date has already passed', async () => {
    const db = mockDb(changeRoute({
      otp: await otpRow('123456'), b: booking({ event_date: isoPlus(-2) }),
    }));
    const res = await routeChangeRequest(db.client,
      { action: 'change_package', token: TOKEN, otp: '123456', packageId: 4 }, env());
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe('event_passed');
  });
});

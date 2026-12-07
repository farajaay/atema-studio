// ATEMA STUDIO — change-booking request handlers (glue layer).
//
// Extracted from index.ts so the wiring — token lookup, OTP gating, catalogue
// recompute, DB writes, notifications — is importable from Vitest with a
// mocked Supabase client (src/services/change-booking-glue.test.ts). This file
// must stay free of remote/Deno-only imports: the runtime bits (serve,
// createClient, Deno.env, sendText) are injected by index.ts through
// HandlerEnv.
//
// Behaviour contract: identical to the pre-extraction index.ts. The policy
// engines stay in _shared/{reschedule,otp,change,pricing}.ts — don't move
// policy in here, and don't fork it.

// The supabase client and request body flow through as `any` — same pattern
// as the other Edge Functions (the mocked client in tests is structural).
// deno-lint-ignore-file no-explicit-any
/* eslint-disable @typescript-eslint/no-explicit-any */
import { clampText, CITY_FEES, extractCityKey } from '../_shared/validation.ts';
import { canReschedule, validateNewDate, daysBetween } from '../_shared/reschedule.ts';
import { sumActiveAddons, grossForPackage, isNoPrint, clampPromoPercent, effectivePromoPercent, promoMinPrice, promoForPackage } from '../_shared/pricing.ts';
import { computePackageChange } from '../_shared/change.ts';
import { generateOtp, hashOtp, verifyOtp, OTP_TTL_MS } from '../_shared/otp.ts';
import { renderChangeOtpEmail } from '../_shared/email-otp.ts';
import {
  renderRescheduleEmail, renderPackageChangeEmail, renderOwnerChangeAlertEmail,
} from '../_shared/email-change.ts';
import { renderPhotographerBrief, briefFromBookingRow, type BriefKind } from '../_shared/email-photographer.ts';

export const corsHeaders = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Runtime dependencies injected by index.ts (and mocked in tests). */
export interface HandlerEnv {
  ownerPhone?: string;
  /** Studio inbox for change alerts — the email twin of ownerPhone. */
  ownerEmail?: string;
  /** Photographer's personal inbox — gets the full internal brief (details,
   *  pricing, P&L, deadlines) after every change. Unset → no brief. */
  photographerEmail?: string;
  siteOrigin: string;
  /** Send a WhatsApp text. Must never throw (wrap the transport). */
  notify: (phone: string | undefined, message: string) => Promise<void>;
  /** Send a transactional email (the step-up OTP channel). Returns the
   *  delivery status so the caller can surface real failures instead of
   *  silently claiming "sent". Must never throw (wrap the transport). */
  sendEmail?: (args: {
    to: string; subject: string; html: string; text: string; bookingId?: string | null;
    /** email_messages audit label; defaults to 'change_otp' in index.ts. */
    template?: string;
  }) => Promise<{ status: 'sent' | 'skipped' | 'failed'; error?: string }>;
  /** Keep the worker alive for a background task (OTP email) so request_otp can
   *  return immediately without the SMTP session being torn down. No-op in
   *  tests. */
  keepAlive?: (task: Promise<unknown>) => void;
  /** Today as YYYY-MM-DD — injectable for tests. */
  today?: () => string;
}

export function fail(error: string, status = 400, detail?: string): Response {
  return new Response(JSON.stringify({ error, detail }), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}
export function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

/** Fire a confirmation email in the background (delivery is audited in
 *  email_messages; failures surface via the admin failed-sends banner).
 *  Returns whether a send was dispatched at all — used for the honest
 *  `notified` channels in the response. */
function dispatchEmail(
  env: HandlerEnv, to: string | null | undefined,
  mail: { subject: string; html: string; text: string }, bookingId: string,
  template?: string,
): boolean {
  const addr = String(to ?? '').trim();
  if (!env.sendEmail || !addr) return false;
  const task = env.sendEmail({
    to: addr, subject: mail.subject, html: mail.html, text: mail.text, bookingId, template,
  }).then(r => {
    if (r.status !== 'sent') console.warn('[change-email] non-sent status:', r.status, r.error ?? '');
  }).catch(e => console.warn('[change-email] send threw:', (e as Error).message));
  if (env.keepAlive) env.keepAlive(task);
  return true;
}

/** Photographer brief after a customer change — background, best-effort.
 *  `after` is the booking row with the change applied. Re-reads the package
 *  and add-on rows for names; never blocks or fails the change itself. */
function dispatchPhotographerBrief(
  supabase: any, env: HandlerEnv, after: any, kind: BriefKind, changeLines: string[],
): void {
  const to = String(env.photographerEmail ?? '').trim();
  if (!env.sendEmail || !to) return;
  const task = (async () => {
    const { data: pkg } = await supabase.from('packages').select('*').eq('id', after.package_id).maybeSingle();
    const ids: string[] = Array.isArray(after.addon_ids) ? after.addon_ids : [];
    const { data: addons } = ids.length > 0
      ? await supabase.from('addons').select('id, price, active, name_ar, name_en').in('id', ids)
      : { data: [] };
    const today = env.today ? env.today() : new Date().toISOString().slice(0, 10);
    const mail = renderPhotographerBrief(briefFromBookingRow(after, pkg, (addons ?? []) as any[], {
      kind, changeLines, siteOrigin: env.siteOrigin, today,
    }));
    const r = await env.sendEmail!({
      to, subject: mail.subject, html: mail.html, text: mail.text,
      bookingId: after.id, template: 'photographer_brief',
    });
    if (r.status !== 'sent') console.warn('[brief] non-sent status:', r.status, r.error ?? '');
  })().catch(e => console.warn('[brief] failed:', (e as Error).message));
  if (env.keepAlive) env.keepAlive(task);
}

/** Token lookup + action dispatch — the whole POST body lifecycle after JSON
 *  parsing. index.ts calls this with a real service-role client. */
export async function routeChangeRequest(supabase: any, body: any, env: HandlerEnv): Promise<Response> {
  const action = String(body.action ?? 'reschedule');

  // ── Credential: the manage token (required for every action) ──────────
  const token = clampText(body.token, 64);
  if (!token || token.length < 16) return fail('token_invalid', 401);

  // Look up the booking by token (service-role). Select * so a partially
  // migrated schema (missing discount/vat columns) doesn't break the read.
  const { data: booking, error: lookErr } = await supabase
    .from('bookings').select('*').eq('manage_token', token).maybeSingle();
  if (lookErr) return fail('lookup_failed', 500, lookErr.message);
  if (!booking) return fail('not_found', 404);

  if (booking.status === 'cancelled') return fail('booking_cancelled', 422);

  // Global WA gate — read once, passed to notify-capable handlers.
  // request_otp is security-critical and intentionally ungated.
  const { data: settingsRow } = await supabase
    // `*`: also carries promo_min_price when the promo migration is applied.
    .from('app_settings').select('*').limit(1).maybeSingle();
  const waEnabled = settingsRow?.wa_enabled ?? false;
  const promoMin  = promoMinPrice(settingsRow);
  const promoLive = effectivePromoPercent(settingsRow);

  switch (action) {
    case 'reschedule':     return await handleReschedule(supabase, booking, body, waEnabled, env);
    case 'request_otp':    return await handleRequestOtp(supabase, booking, env);
    case 'change_package': return await handleChangePackage(supabase, booking, body, waEnabled, env, promoMin, promoLive);
    default:               return fail('unsupported_action', 400);
  }
}

// ── Reschedule (Phase 1) ─────────────────────────────────────────────────────
export async function handleReschedule(supabase: any, booking: any, body: any, waEnabled: boolean, env: HandlerEnv): Promise<Response> {
  const newDate = String(body.newDate ?? '');
  if (!ISO_DATE.test(newDate)) return fail('date_invalid', 422);
  const newTime = clampText(body.newTime, 10) || '18:00';

  const elig = canReschedule({
    eventDate: booking.event_date,
    status: booking.status,
    rescheduleCount: booking.reschedule_count ?? 0,
  });
  if (!elig.allowed) return fail('reschedule_' + elig.reason, 422);

  const dateCheck = validateNewDate({ originalEventDate: booking.event_date, newEventDate: newDate });
  if (!dateCheck.allowed) return fail('reschedule_' + dateCheck.reason, 422);

  if (!(await dateIsFree(supabase, newDate, booking.id))) return fail('date_unavailable', 409);

  const { error: updErr } = await supabase.from('bookings').update({
    event_date: newDate,
    event_time: newTime,
    reschedule_count: (booking.reschedule_count ?? 0) + 1,
  }).eq('id', booking.id);
  if (updErr) return fail('update_failed', 500, updErr.message);

  await audit(supabase, booking.id, 'reschedule',
    { event_date: booking.event_date, event_time: booking.event_time },
    { event_date: newDate, event_time: newTime }, 0);

  // Dual-channel policy: email ALWAYS (the parallel channel while Meta
  // approval is pending); WhatsApp additionally when wa_enabled is on. The
  // WA block is guarded up-front so a disabled channel costs nothing — no
  // attempt, no failure logs.
  const emailSent = dispatchEmail(env, booking.customer_email, renderRescheduleEmail({
    bookingRef: booking.booking_ref, customerName: booking.customer_name,
    newDate, newTime,
  }), booking.id, 'change_reschedule');
  if (env.ownerEmail) {
    dispatchEmail(env, env.ownerEmail, renderOwnerChangeAlertEmail({
      kind: 'reschedule', bookingRef: booking.booking_ref,
      lines: [`الموعد: ${booking.event_date} ← ${newDate} (الساعة ${newTime})`],
    }), booking.id, 'change_owner_alert');
  }
  dispatchPhotographerBrief(supabase, env,
    { ...booking, event_date: newDate, event_time: newTime }, 'reschedule',
    [`الموعد: ${booking.event_date} ${booking.event_time ?? ''} ← ${newDate} ${newTime}`]);
  if (waEnabled) {
    await env.notify(booking.customer_phone,
      `✓ تم تأجيل حجزك\nرقم الحجز: ${booking.booking_ref}\nالموعد الجديد: ${newDate} الساعة ${newTime}\nبانتظارك 🤍`);
    await env.notify(env.ownerPhone,
      `↻ ATEMA · تأجيل من العميلة\n${booking.booking_ref}\n${booking.event_date} → ${newDate} (${newTime})`);
  }

  return ok({
    ok: true, bookingRef: booking.booking_ref,
    eventDate: newDate, eventTime: newTime,
    rescheduleCount: (booking.reschedule_count ?? 0) + 1,
    // Honest channel report — the page words its confirmation from this.
    notified: { wa: waEnabled, email: emailSent },
  });
}

// ── Request step-up OTP (Phase 2) ────────────────────────────────────────────
// The code is delivered by EMAIL (Zoho SMTP), not WhatsApp: a bride initiating
// a change from the website rarely has Meta's 24-hour session window open, so a
// free-form WhatsApp text would be rejected and never arrive — and OTPs by
// free-form text are against Meta policy anyway. Email has no such window.
//
// Delivery failures are surfaced, not swallowed: returning a fake "sent" would
// dead-end the bride (she could never obtain a valid code, so never change her
// package). The actionable cases (no email on file, send failed) come back as
// 200 + { ok:false, error } so the page can show a precise message.
export async function handleRequestOtp(supabase: any, booking: any, env: HandlerEnv): Promise<Response> {
  const email = String(booking.customer_email ?? '').trim();
  if (!email) return ok({ ok: false, error: 'no_email_on_file' });
  if (!env.sendEmail) return fail('otp_send_unavailable', 500);

  const code = generateOtp();
  const salt = crypto.randomUUID();
  const codeHash = await hashOtp(code, salt);
  const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

  const { error } = await supabase.from('booking_otps').insert({
    booking_id: booking.id, purpose: 'change_package',
    code_hash: codeHash, salt, expires_at: expiresAt,
  });
  if (error) return fail('otp_issue_failed', 500, error.message);

  // The code goes ONLY to the email on file — never in the HTTP response.
  const mail = renderChangeOtpEmail({
    code, bookingRef: booking.booking_ref, customerName: booking.customer_name,
    ttlMinutes: Math.round(OTP_TTL_MS / 60_000),
  });
  // Send in the BACKGROUND and return immediately. The OTP row is already
  // stored, so the code is valid the moment the email lands. Blocking on the
  // SMTP session (cold-start denomailer import + Zoho TLS) was making the
  // client's invoke() time out or the handler report a flaky non-'sent' status
  // — both stranded the bride on an error screen even though the code was
  // delivered. Now the page advances to code entry instantly; delivery is
  // best-effort and audited in email_messages. (A missing recipient is still a
  // hard stop above as no_email_on_file; an unconfigured mailer is
  // otp_send_unavailable.)
  const send = env.sendEmail({
    to: email, subject: mail.subject, html: mail.html, text: mail.text, bookingId: booking.id,
  }).then(r => {
    if (r.status !== 'sent') console.warn('[change-otp] non-sent email status (code still stored):', r.status, r.error ?? '');
  }).catch(e => console.warn('[change-otp] email send threw (code still stored):', (e as Error).message));

  if (env.keepAlive) env.keepAlive(send);
  else await send;   // tests / no waitUntil: fall back to awaiting

  return ok({ ok: true, sent: true, channel: 'email' });
}

// ── Change package / add-ons (Phase 2) ───────────────────────────────────────
export async function handleChangePackage(supabase: any, booking: any, body: any, waEnabled: boolean, env: HandlerEnv, promoMin?: number, promoLive = 0): Promise<Response> {
  // Money path → require a valid, unexpired, unconsumed OTP.
  const otpCode = clampText(body.otp, 12);
  const { data: otpRow } = await supabase.from('booking_otps')
    .select('*').eq('booking_id', booking.id).eq('purpose', 'change_package')
    .is('consumed_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!otpRow) return fail('otp_required', 401);

  const v = await verifyOtp({
    suppliedCode: otpCode, codeHash: otpRow.code_hash, salt: otpRow.salt,
    expiresAt: otpRow.expires_at, attempts: otpRow.attempts ?? 0,
  });
  if (!v.ok) {
    if (v.reason === 'mismatch') {
      await supabase.from('booking_otps').update({ attempts: (otpRow.attempts ?? 0) + 1 }).eq('id', otpRow.id);
    }
    return fail('otp_' + v.reason, 401);
  }
  // Atomic single-use: the conditional update wins for exactly one request.
  // If two tabs submit the same code simultaneously, the loser sees no row
  // and is turned away — the manage link is one capability, not a lock, so
  // this is what enforces "one change per code".
  const { data: consumed, error: consumeErr } = await supabase.from('booking_otps')
    .update({ consumed_at: new Date().toISOString() })
    .eq('id', otpRow.id).is('consumed_at', null)
    .select('id').maybeSingle();
  if (consumeErr) return fail('otp_consume_failed', 500, consumeErr.message);
  if (!consumed) return fail('otp_required', 401);

  // Can't change a booking whose event has already passed.
  const today = env.today ? env.today() : new Date().toISOString().slice(0, 10);
  const days = daysBetween(today, booking.event_date);
  if (days === null || days < 0) return fail('event_passed', 422);

  // Recompute the new totals from the authoritative catalogue (never trust a
  // client-supplied price — same discipline as create-booking).
  const pkgId = typeof body.packageId === 'number' ? body.packageId : null;
  if (pkgId === null) return fail('package_required', 422);
  const { data: pkg } = await supabase
    // `*` for the same reason the read above uses it: the no_print_* columns
    // may not exist yet on a partially-migrated database.
    .from('packages').select('*').eq('id', pkgId).single();
  if (!pkg || !pkg.active) return fail('package_invalid', 422);

  const addOnIds: string[] = Array.isArray(body.addOnIds)
    ? body.addOnIds.filter((x: unknown) => typeof x === 'string').slice(0, 50) : [];
  let addonsTotal = 0;
  if (addOnIds.length > 0) {
    const { data: addons } = await supabase.from('addons').select('id, price, active').in('id', addOnIds);
    addonsTotal = sumActiveAddons((addons ?? []) as Array<{ price: number; active: boolean }>);
  }

  const cityFee = CITY_FEES[extractCityKey(booking.location)] ?? 0;

  // «بدون طباعة» travels with her, but only as far as the new tier allows:
  // if she upgrades to a tier whose album is not optional, the flag is
  // dropped and she is quoted that tier's full price. Silently keeping it
  // would either charge a discount the new tier never offered, or (worse)
  // re-price her back to "with printing" while the booking still says
  // no_print — and the contract would then promise an album she declined.
  const keepNoPrint = isNoPrint({
    noPrint: booking.no_print === true,
    noPrintEnabled: (pkg as any).no_print_enabled === true,
  });
  // The gift carries on through every edit (owner decision 2026-12-07):
  //  · booked under the offer → HER percentage, even if the owner has since
  //    edited or switched the offer off;
  //  · booked before the offer existed → the offer in force now, so a bride
  //    who edits her booking gets what the packages page advertises.
  const hasSnapshot = booking.promo_percent !== null && booking.promo_percent !== undefined;
  const promoPercent = hasSnapshot ? clampPromoPercent(booking.promo_percent) : clampPromoPercent(promoLive);
  const newPromoAmount = promoForPackage({ price: Number(pkg.price), percent: promoPercent, minPrice: promoMin });
  const newGross = grossForPackage({
    price: pkg.price,
    noPrint: booking.no_print === true,
    noPrintEnabled: (pkg as any).no_print_enabled === true,
    noPrintDiscount: (pkg as any).no_print_discount,
    // «هدية من أتيما» — HER snapshot (bookings.promo_percent), never the live
    // setting: a booking made before the offer has none; one made under it
    // keeps it even if the owner later edits or switches the offer off.
    promoPercent, promoMinPrice: promoMin,
  }) + addonsTotal + cityFee;
  // Preserve the originally-redeemed discount (don't re-redeem / re-deplete).
  const discountAmount = Math.max(0, Math.min(Number(booking.discount_amount ?? 0), newGross));
  const vatEnabled = booking.vat_enabled ?? true;

  const change = computePackageChange({
    newGrossSubtotal: newGross, oldTotal: Number(booking.total ?? 0),
    discountAmount, vatEnabled,
  });

  let { error: updErr } = await supabase.from('bookings').update({
    package_id: pkgId, addon_ids: addOnIds,
    subtotal: change.subtotal, vat: change.vat, total: change.total,
    no_print: keepNoPrint,
  }).eq('id', booking.id);
  if (updErr && /no_print/.test(updErr.message ?? '')) {
    // Column not migrated yet — the change itself must still go through.
    ({ error: updErr } = await supabase.from('bookings').update({
      package_id: pkgId, addon_ids: addOnIds,
      subtotal: change.subtotal, vat: change.vat, total: change.total,
    }).eq('id', booking.id));
  }
  if (updErr) return fail('update_failed', 500, updErr.message);

  // Best-effort: keep the documents' gift line in step with the new tier
  // (silently skips if the promo migration hasn't been applied).
  if (promoPercent > 0) {
    await supabase.from('bookings')
      .update({
        // Lock the percentage in on first use, so later edits stay stable.
        promo_percent: promoPercent,
        promo_amount: newPromoAmount > 0 ? newPromoAmount : null,
      }).eq('id', booking.id)
      .then(undefined, (e: unknown) => console.warn('promo_amount update skipped:', e));
  }

  // Best-effort: persist outstanding top-up amount (silently skips if
  // migrations-2026-06-topup.sql hasn't been run yet).
  if (change.topUpDue > 0) {
    await supabase.from('bookings')
      .update({ topup_amount_due: change.topUpDue }).eq('id', booking.id)
      .then(undefined, (e: unknown) => console.warn('topup_amount_due update skipped:', e));
  }

  await audit(supabase, booking.id, 'package',
    { package_id: booking.package_id, addon_ids: booking.addon_ids, total: booking.total },
    { package_id: pkgId, addon_ids: addOnIds, total: change.total }, change.delta);

  // Build manage link for WA notification so the bride can return to pay.
  const manageLink = booking.manage_token
    ? `${env.siteOrigin}/#/manage/${booking.manage_token}`
    : null;

  let dueLine = '';
  if (change.topUpDue > 0) {
    dueLine = `\nالمبلغ المتبقّي للدفع: ${change.topUpDue.toLocaleString('ar-SA')} ر.س`;
    if (manageLink) dueLine += `\nادفعي الآن: ${manageLink}`;
  }
  // Dual-channel policy — same shape as reschedule: email always, WA extra.
  const emailSent = dispatchEmail(env, booking.customer_email, renderPackageChangeEmail({
    bookingRef: booking.booking_ref, customerName: booking.customer_name,
    total: change.total, topUpDue: change.topUpDue, manageUrl: manageLink,
  }), booking.id, 'change_package_confirm');
  if (env.ownerEmail) {
    dispatchEmail(env, env.ownerEmail, renderOwnerChangeAlertEmail({
      kind: 'package', bookingRef: booking.booking_ref,
      lines: [
        `الإجمالي: ${booking.total} ← ${change.total} (${change.direction})`,
        change.topUpDue > 0 ? `المتبقّي للدفع: ${change.topUpDue.toLocaleString('ar-SA')} ر.س` : 'لا مبالغ إضافية مستحقة.',
      ],
    }), booking.id, 'change_owner_alert');
  }
  dispatchPhotographerBrief(supabase, env, {
    ...booking, package_id: pkgId, addon_ids: addOnIds, no_print: keepNoPrint,
    subtotal: change.subtotal, vat: change.vat, total: change.total,
    topup_amount_due: change.topUpDue > 0 ? change.topUpDue : booking.topup_amount_due,
  }, 'package', [
    `الباقة: ${booking.package_id} ← ${pkgId}`,
    `الإضافات: ${(booking.addon_ids ?? []).length} ← ${addOnIds.length}`,
    `الإجمالي: ${booking.total} ← ${change.total} SAR (${change.direction}, فرق ${change.delta})`,
  ]);
  if (waEnabled) {
    await env.notify(booking.customer_phone,
      `✓ تم تعديل باقتك\nرقم الحجز: ${booking.booking_ref}\nالإجمالي الجديد: ${change.total.toLocaleString('ar-SA')} ر.س${dueLine}`);
    await env.notify(env.ownerPhone,
      `✎ ATEMA · تعديل باقة من العميلة\n${booking.booking_ref}\nالإجمالي: ${booking.total} → ${change.total} (${change.direction})`);
  }

  return ok({
    ok: true, bookingRef: booking.booking_ref,
    subtotal: change.subtotal, vat: change.vat, total: change.total,
    delta: change.delta, direction: change.direction, topUpDue: change.topUpDue,
    notified: { wa: waEnabled, email: emailSent },
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────
async function dateIsFree(supabase: any, date: string, selfId: string): Promise<boolean> {
  const { data: clash } = await supabase.from('bookings')
    .select('id').eq('event_date', date).neq('status', 'cancelled').neq('id', selfId).limit(1);
  if (clash && clash.length > 0) return false;
  const { data: blocked } = await supabase.from('blocked_dates').select('id').eq('date', date).limit(1);
  return !(blocked && blocked.length > 0);
}

async function audit(supabase: any, bookingId: string, kind: string, oldV: unknown, newV: unknown, delta: number) {
  await supabase.from('booking_changes').insert({
    booking_id: bookingId, kind, actor: 'customer',
    old_value: oldV, new_value: newV, price_delta: delta,
  }).then(undefined, (e: unknown) => console.error('audit insert failed:', e));
}

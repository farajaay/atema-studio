// ATEMA STUDIO — send-documents Edge Function (admin-only).
//
// Emails the bride the latest stored contract + invoice, plus the terms, from
// the «المستندات» card in the admin booking modal.
//
// Auth: the caller's Supabase session JWT must belong to a signed-in user
// (the studio's single admin — same model as photographer-briefs). The anon
// key is rejected. The recipient and the documents are read from the database,
// never from the request.
//
//   POST { bookingId, invoiceNumber } → { ok, status: 'sent'|'failed'|'skipped', error? }
//
// `invoiceNumber` is the version on the owner's screen: if a newer one exists
// the call is refused, so she never sends a document she hasn't seen.

import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { sendEmail } from '../_shared/email.ts';
import { renderDocumentsEmail, renderTermsDocument } from '../_shared/email-documents.ts';

const SUPABASE_URL          = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SITE_ORIGIN           = Deno.env.get('SITE_ORIGIN') ?? 'https://atemastudio.xyz';

const corsHeaders = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST')    return json({ error: 'method_not_allowed' }, 405);

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE);

  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: userData } = jwt ? await supabase.auth.getUser(jwt) : { data: { user: null } };
  if (!userData?.user) return json({ error: 'forbidden' }, 401);

  let body: { bookingId?: unknown; invoiceNumber?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const { bookingId, invoiceNumber } = body ?? {};
  if (typeof bookingId !== 'string' || !bookingId || typeof invoiceNumber !== 'string') {
    return json({ error: 'bad_request' }, 400);
  }

  const latest = (table: string, columns: string) => supabase.from(table)
    .select(columns).eq('booking_id', bookingId)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  const [bookingRes, contractRes, invoiceRes] = await Promise.all([
    supabase.from('bookings')
      .select('id, booking_ref, customer_name, customer_email, event_date, status, vat, manage_token')
      .eq('id', bookingId).maybeSingle(),
    latest('contracts', 'content_html'),
    latest('invoices', 'content_html, invoice_number'),
  ]);
  if (bookingRes.error || contractRes.error || invoiceRes.error) return json({ error: 'lookup_failed' }, 500);

  const b        = bookingRes.data;
  const contract = contractRes.data as unknown as { content_html: string } | null;
  const invoice  = invoiceRes.data as unknown as { content_html: string; invoice_number: string } | null;
  if (!b) return json({ error: 'not_found' }, 404);
  if (b.status !== 'confirmed' && b.status !== 'completed') return json({ error: 'not_confirmed' }, 409);
  if (!b.customer_email) return json({ error: 'no_email_on_file' }, 422);
  if (!contract || !invoice) return json({ error: 'documents_missing' }, 409);
  if (invoice.invoice_number !== invoiceNumber) return json({ error: 'documents_changed' }, 409);

  const mail = renderDocumentsEmail({
    bookingRef:   b.booking_ref,
    customerName: b.customer_name,
    eventDate:    b.event_date,
    manageUrl:    b.manage_token ? `${SITE_ORIGIN}/#/manage/${b.manage_token}` : null,
    siteOrigin:   SITE_ORIGIN,
  });
  const file = (label: string, html: string) => ({
    filename:    `ATEMA-${label}-${b.booking_ref}.html`,
    contentType: 'text/html; charset=utf-8',
    content:     new TextEncoder().encode(html),
  });
  const r = await sendEmail({
    to: b.customer_email, subject: mail.subject, html: mail.html, text: mail.text,
    template: 'booking_documents', bookingId: b.id,
    attachments: [
      file('Contract', contract.content_html),
      file('Terms', renderTermsDocument({ vatCharged: Number(b.vat) > 0 })),
      file('Invoice', invoice.content_html),
    ],
  });
  return json({ ok: r.status === 'sent', status: r.status, error: r.error });
});

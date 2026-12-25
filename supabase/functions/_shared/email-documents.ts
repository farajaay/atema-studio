// ATEMA STUDIO — "your documents" email (contract + terms + invoice).
//
// Sent from the admin booking modal (send-documents Edge Function) once the
// owner has confirmed the booking and issued its documents. Pure string
// assembly, stationery-dressed. Subject stays ASCII-only: denomailer 1.6.0
// emits broken RFC 2047 for mixed-script subjects.

import { STATIONERY, STATIONERY_FONTS_IMPORT } from './stationery.ts';
import { TC_CONTENT_AR, TC_CONTENT_EN, PDPL_CONTENT_AR, PDPL_CONTENT_EN } from './legal.ts';

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};
function esc(s: unknown): string {
  if (s === null || s === undefined) return '';
  return String(s).replace(/[&<>"']/g, c => HTML_ESCAPES[c]);
}

export interface DocumentsEmailData {
  bookingRef:    string;
  customerName?: string;
  eventDate:     string;          // yyyy-mm-dd
  manageUrl?:    string | null;
  siteOrigin?:   string;
}

/** Standalone terms + privacy page, the same copy as /policy. A booking that
 *  was charged no VAT must not receive terms saying prices include it. */
export function renderTermsDocument(opts: { vatCharged: boolean }): string {
  const S = STATIONERY;
  const terms = (html: string) => opts.vatCharged
    ? html
    : html.replace(/^\s*<li>[^\n]*(?:ضريبة القيمة المضافة|inclusive of 15% VAT)[^\n]*<\/li>\n/gm, '');
  return `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>ATEMA STUDIO — الشروط والأحكام</title>
<style>
  ${STATIONERY_FONTS_IMPORT}
  body{margin:0;padding:32px 16px;background:${S.paper};font-family:${S.fontBody};color:${S.ink}}
  main{max-width:720px;margin:0 auto;background:${S.card};border:1px solid ${S.borderHair};border-radius:12px;padding:32px 28px}
  h1{font-family:${S.fontWordmark};color:${S.goldDeep};text-align:center;letter-spacing:0.15em;font-size:24px;margin:0 0 6px}
  h2{font-family:${S.fontDisplayAr};text-align:center;font-size:18px;margin:0 0 26px}
  hr{border:0;border-top:1px solid ${S.borderHair};margin:26px 0}
  @media print{body{padding:0;background:${S.card}}main{border:0}}
</style></head>
<body><main>
  <h1>ATEMA STUDIO</h1>
  <h2>الشروط والأحكام وسياسة الخصوصية</h2>
  ${terms(TC_CONTENT_AR)}
  ${PDPL_CONTENT_AR}
  <hr>
  <div dir="ltr">
  ${terms(TC_CONTENT_EN)}
  ${PDPL_CONTENT_EN}
  </div>
</main></body></html>`;
}

export function renderDocumentsEmail(d: DocumentsEmailData): { subject: string; html: string; text: string } {
  const S = STATIONERY;
  const ref  = esc(d.bookingRef);
  const name = esc(d.customerName || '');
  const policyUrl = `${d.siteOrigin ?? 'https://atemastudio.xyz'}/#/policy`;
  const subject = `Your contract and invoice ${d.bookingRef} - ATEMA STUDIO`;

  const text = [
    d.customerName ? `${d.customerName}،` : '',
    `تأكّد حجزكِ (${d.bookingRef}) ليوم ${d.eventDate}، ومرفقٌ مع هذه الرسالة: العقد، والشروط والأحكام، والفاتورة.`,
    'احتفظي بها للرجوع إليها، وراسلينا إن رغبتِ في توضيح أي بند.',
    d.manageUrl ? `إدارة حجزك: ${d.manageUrl}` : '',
    `للتحقق من حساباتنا الرسمية: ${policyUrl}`,
    '',
    `Your booking ${d.bookingRef} for ${d.eventDate} is confirmed. Attached: your contract, terms and invoice.`,
  ].filter(Boolean).join('\n');

  const html = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:${S.paper};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${S.paper};padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:${S.card};border:1px solid ${S.borderHair};border-radius:16px;box-shadow:${S.cardShadow};overflow:hidden;">
        <tr><td style="background:${S.noirGrad};padding:26px 0;text-align:center;">
          <div style="font-family:${S.fontWordmark};color:${S.goldHi};font-size:24px;letter-spacing:6px;">ATEMA</div>
          <div style="font-family:${S.fontBody};color:${S.goldChampagne};font-size:10px;letter-spacing:4px;margin-top:4px;">STUDIO</div>
        </td></tr>
        <tr><td style="padding:30px 32px 10px;text-align:center;font-family:${S.fontBody};color:${S.ink};">
          ${name ? `<p style="margin:0 0 8px;font-size:15px;color:${S.inkSoft};">${name}،</p>` : ''}
          <p style="margin:0;font-size:14px;line-height:1.9;color:${S.inkSoft};">
            تأكّد حجزكِ <span style="color:${S.goldDeep};font-weight:700;">${ref}</span>
            ليوم <span dir="ltr" style="font-weight:700;">${esc(d.eventDate)}</span>،
            ومستنداتكِ مرفقة مع هذه الرسالة.
          </p>
        </td></tr>
        <tr><td style="padding:10px 32px;font-family:${S.fontBody};">
          <div style="background:${S.paperAlt};border:1px solid ${S.borderHair};border-radius:10px;padding:14px 18px;text-align:right;font-size:13px;color:${S.inkSoft};line-height:2.1;">
            العقد · Contract<br>الشروط والأحكام · Terms<br>الفاتورة · Invoice
          </div>
          <p style="margin:14px 0 0;font-size:12.5px;line-height:1.9;color:${S.inkMuted};text-align:center;">
            احتفظي بها للرجوع إليها، وراسلينا إن رغبتِ في توضيح أي بند.
            <br><span dir="ltr">Your booking is confirmed. Your contract, terms and invoice are attached.</span>
          </p>
        </td></tr>
        ${d.manageUrl ? `
        <tr><td style="padding:12px 32px 22px;text-align:center;">
          <a href="${esc(d.manageUrl)}" style="display:inline-block;background:${S.goldDeep};color:${S.card};font-family:${S.fontBody};font-size:13.5px;font-weight:700;text-decoration:none;border-radius:10px;padding:12px 30px;">إدارة الحجز</a>
        </td></tr>` : `<tr><td style="padding:4px 0 16px;"></td></tr>`}
        <tr><td style="background:${S.paperAlt};border-top:1px solid ${S.borderHair};padding:16px 32px;text-align:center;font-family:${S.fontBody};font-size:11px;color:${S.inkFaint};">
          لن نطلب منك أبداً بيانات بطاقة أو رمز تحقق. تحقّقي من حساباتنا الرسمية عبر
          <a href="${esc(policyUrl)}" style="color:${S.goldDeep};">صفحة السياسات</a>.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  return { subject, html, text };
}

import { describe, it, expect } from 'vitest';
import { finalPaymentReminder } from '../../supabase/functions/_shared/final-payment';
import { renderFinalPaymentEmail, renderInstallmentReminderEmail } from '../../supabase/functions/_shared/email-installment';
import { renderDocumentsEmail, renderTermsDocument } from '../../supabase/functions/_shared/email-documents';

const booking = {
  status: 'confirmed', payment_status: 'deposit_paid', total: 9520,
  event_date: '2027-01-20', installment_plan: null as number | null,
};

describe('finalPaymentReminder', () => {
  it('opens three days before the due date (event − 1) with the balance', () => {
    expect(finalPaymentReminder(booking, '2027-01-15')).toBeNull();
    expect(finalPaymentReminder(booking, '2027-01-16')).toEqual({
      amount: 4760, dueDate: '2027-01-19', windowStart: '2027-01-16',
    });
  });

  it('still catches up through the due day, then stops', () => {
    expect(finalPaymentReminder(booking, '2027-01-19')).not.toBeNull();
    expect(finalPaymentReminder(booking, '2027-01-20')).toBeNull();
  });

  it.each(['unpaid', 'awaiting_transfer', 'paid', 'refunded'])('skips payment_status %s', payment_status => {
    expect(finalPaymentReminder({ ...booking, payment_status }, '2027-01-16')).toBeNull();
  });

  it('skips cancelled bookings, installment plans and a step the owner closed', () => {
    expect(finalPaymentReminder({ ...booking, status: 'cancelled' }, '2027-01-16')).toBeNull();
    expect(finalPaymentReminder({ ...booking, installment_plan: 3 }, '2027-01-16')).toBeNull();
    expect(finalPaymentReminder(booking, '2027-01-16', 'done')).toBeNull();
    expect(finalPaymentReminder(booking, '2027-01-16', 'skipped')).toBeNull();
    expect(finalPaymentReminder(booking, '2027-01-16', 'pending')).not.toBeNull();
  });
});

const evil = '<img src=x onerror=alert(1)>';
const mails = {
  final: renderFinalPaymentEmail({ bookingRef: 'ATEMA-1', customerName: evil, amount: 4760, dueDate: '2027-01-19' }),
  installment: renderInstallmentReminderEmail({ bookingRef: 'ATEMA-1', customerName: evil, seq: 2, count: 3, amount: 100, dueDate: '2027-01-19' }),
  documents: renderDocumentsEmail({ bookingRef: 'ATEMA-1', customerName: evil, eventDate: '2027-01-20' }),
};

describe('bride emails', () => {
  it.each(Object.entries(mails))('%s: ASCII subject, escaped name', (_, m) => {
    expect(m.subject).toMatch(/^[\x20-\x7e]+$/);
    expect(m.html).not.toContain(evil);
  });

  it('words the final payment and the installment separately', () => {
    expect(mails.final.html).toContain('الدفعة الأخيرة من حجزك');
    expect(mails.final.html).not.toContain('خطة');
    expect(mails.installment.html).toContain('الدفعة الثانية من ثلاث من خطة دفعات حجزك');
  });
});

describe('renderTermsDocument', () => {
  it('drops only the VAT lines when the booking carried no VAT', () => {
    const withVat = renderTermsDocument({ vatCharged: true });
    const without = renderTermsDocument({ vatCharged: false });
    const items = (s: string) => s.match(/<li>/g)!.length;
    expect(withVat).toContain('ضريبة القيمة المضافة');
    expect(without).not.toMatch(/ضريبة القيمة المضافة|15% VAT/);
    expect(items(withVat) - items(without)).toBe(2);
    expect(without).toContain('الدفعة الثانية تُسدَّد');
  });
});

// ATEMA STUDIO — final-payment reminder policy (تذكير الدفعة الأخيرة).
//
// The contract (المادة الثانية) makes the balance due one day before the
// event. The bride gets one reminder BRIDE_LEAD_DAYS (3) before that due date.
// Bookings on an installment plan are excluded: their last دفعة already has
// its own reminder (installments.ts), and two emails would read as two debts.
//
// Dependency-free policy: the workflow-reminders cron enforces it, Vitest
// tests it.

import { addDaysIso, BRIDE_LEAD_DAYS, daysBetween } from './installments.ts';
import { amountOutstanding } from './payments.ts';

export const FINAL_PAYMENT_TEMPLATE = 'final_payment_reminder';

export interface FinalPaymentBooking {
  status:            string;
  payment_status:    string;
  total:             number;
  event_date:        string;          // yyyy-mm-dd
  installment_plan?: number | null;
}

export interface FinalPaymentReminder {
  amount:  number;
  dueDate: string;
  /** A reminder sent on/after this day counts as "already reminded"; an older
   *  one belonged to a previous event date (she rescheduled). */
  windowStart: string;
}

/** The reminder due today, or null. Only `deposit_paid` qualifies: `paid`
 *  owes nothing, and before that the deposit itself is still in question. */
export function finalPaymentReminder(
  b: FinalPaymentBooking, now: string, stepStatus?: string,
): FinalPaymentReminder | null {
  if (b.status === 'cancelled' || b.payment_status !== 'deposit_paid') return null;
  if ((b.installment_plan ?? 0) > 0) return null;
  // The owner ticked «تحصيل الدفعة الثانية» off in the workflow tab.
  if (stepStatus === 'done' || stepStatus === 'skipped') return null;

  const amount = amountOutstanding(b);
  if (amount <= 0) return null;

  const dueDate = addDaysIso(b.event_date, -1);
  const daysToDue = daysBetween(now, dueDate);
  if (daysToDue === null || daysToDue < 0 || daysToDue > BRIDE_LEAD_DAYS) return null;
  return { amount, dueDate, windowStart: addDaysIso(dueDate, -BRIDE_LEAD_DAYS) };
}

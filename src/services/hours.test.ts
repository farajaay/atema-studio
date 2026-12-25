import { describe, it, expect } from 'vitest';
import { hoursAr } from '../../supabase/functions/_shared/hours';

describe('hoursAr', () => {
  it.each([
    [0, '0 ساعات'], [1, 'ساعة واحدة'], [2, 'ساعتان'], [3, '3 ساعات'],
    [10, '10 ساعات'], [11, '11 ساعة'], [1.5, '1.5 ساعة'],
  ])('%s → %s', (n, expected) => expect(hoursAr(n)).toBe(expected));

  it('takes a digit formatter for the contract', () => {
    expect(hoursAr(4, n => n.toLocaleString('ar-SA'))).toBe('٤ ساعات');
  });
});

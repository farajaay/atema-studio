import { describe, it, expect } from 'vitest';
import {
  grossForPackage, promoForPackage, effectivePromoPercent, promoMinPrice,
  clampPromoPercent, PROMO_MAX_PERCENT,
} from '../../supabase/functions/_shared/pricing';

// «هدية من أتيما» — 15% off every tier priced at or above 5,500 SAR.
const ON = { promo_enabled: true, promo_percent: 15, promo_min_price: 5500 };

describe('promoForPackage', () => {
  it('gives 15% on every tier from 5,500 up — the threshold is inclusive', () => {
    expect(promoForPackage({ price: 5500,  percent: 15, minPrice: 5500 })).toBe(825);
    expect(promoForPackage({ price: 11200, percent: 15, minPrice: 5500 })).toBe(1680);
    expect(promoForPackage({ price: 13000, percent: 15, minPrice: 5500 })).toBe(1950);
    expect(promoForPackage({ price: 20000, percent: 15, minPrice: 5500 })).toBe(3000);
  });

  it('gives nothing below the threshold', () => {
    expect(promoForPackage({ price: 5499, percent: 15, minPrice: 5500 })).toBe(0);
    expect(promoForPackage({ price: 1800,  percent: 15, minPrice: 5500 })).toBe(0);
  });

  it('caps a fat-fingered percentage and never gives a package away', () => {
    expect(clampPromoPercent(150)).toBe(PROMO_MAX_PERCENT);
    expect(clampPromoPercent(-5)).toBe(0);
    expect(clampPromoPercent('abc')).toBe(0);
    expect(promoForPackage({ price: 20000, percent: 150, minPrice: 0 })).toBe(10000);
  });

  it('is off when no percentage is passed (old callers, old bookings)', () => {
    expect(promoForPackage({ price: 20000 })).toBe(0);
    expect(grossForPackage({ price: 20000 })).toBe(20000);
  });
});

describe('effectivePromoPercent / promoMinPrice', () => {
  it('reads the admin settings', () => {
    expect(effectivePromoPercent(ON)).toBe(15);
    expect(promoMinPrice(ON)).toBe(5500);
  });

  it('fails CLOSED: a switched-off or un-migrated database advertises nothing', () => {
    expect(effectivePromoPercent({ ...ON, promo_enabled: false })).toBe(0);
    expect(effectivePromoPercent({})).toBe(0);           // columns absent
    expect(effectivePromoPercent(null)).toBe(0);
    expect(promoMinPrice({})).toBe(5500);
  });
});

describe('grossForPackage with the gift', () => {
  it('takes the gift off the list price', () => {
    expect(grossForPackage({ price: 11200, promoPercent: 15, promoMinPrice: 5500 })).toBe(9520);
  });

  it('stacks with «بدون طباعة»: gift on the list price, then the fixed amount', () => {
    // Classic: 5,500 − 825 (15%) − 700 (no print) = 3,975
    expect(grossForPackage({
      price: 5500, promoPercent: 15, promoMinPrice: 5500,
      noPrint: true, noPrintEnabled: true, noPrintDiscount: 700,
    })).toBe(3975);
  });

  it('still never produces a free booking when both deductions are huge', () => {
    expect(grossForPackage({
      price: 6000, promoPercent: 50, promoMinPrice: 0,
      noPrint: true, noPrintEnabled: true, noPrintDiscount: 99999,
    })).toBe(1);
  });
});

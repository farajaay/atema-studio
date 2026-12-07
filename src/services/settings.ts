// ATEMA STUDIO — Global App Settings (singleton row)
// Controls VAT behaviour, seller identity on invoices, etc.

import { supabase } from './supabase';
import { clampPromoPercent, PROMO_DEFAULT_PERCENT, PROMO_DEFAULT_MIN_PRICE } from '../../supabase/functions/_shared/pricing';

export type ThemeName = 'noir' | 'ivory';

export interface AppSettings {
  vat_enabled:               boolean;
  vat_number:                string;
  cr_number:                 string;
  seller_name_ar:            string;
  seller_name_en:            string;
  theme:                     ThemeName;
  // WhatsApp automated-send gate
  wa_enabled:                boolean;
  // Public Films page (/#/films + nav links)
  films_enabled:             boolean;
  // «هدية من أتيما» — standing % off every package priced >= promo_min_price
  promo_enabled:             boolean;
  promo_percent:             number;
  promo_min_price:           number;
  // Payment method gates
  payment_card_enabled:      boolean;
  payment_mada_enabled:      boolean;
  payment_applepay_enabled:  boolean;
  payment_transfer_enabled:  boolean;
  updated_at?:               string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  vat_enabled:               false,
  vat_number:                '',
  cr_number:                 '',
  seller_name_ar:            'ATEMA Studio — فاطمة بوحسن',
  seller_name_en:            'ATEMA Studio',
  theme:                     'noir',
  wa_enabled:                false,
  films_enabled:             false,
  // Fail CLOSED: until the settings row is read (or the migration is
  // applied) no ribbon is shown and no price is cut.
  promo_enabled:             false,
  promo_percent:             PROMO_DEFAULT_PERCENT,
  promo_min_price:           PROMO_DEFAULT_MIN_PRICE,
  payment_card_enabled:      false,
  payment_mada_enabled:      false,
  payment_applepay_enabled:  false,
  payment_transfer_enabled:  true,
};

export const VAT_RATE = 0.15;

/** Fetches the singleton settings row (row id = 1). Falls back to defaults. */
export async function fetchSettings(): Promise<AppSettings> {
  if (!supabase) return DEFAULT_SETTINGS;
  const { data, error } = await supabase
    .from('app_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();
  if (error) {
    console.error('fetchSettings:', error.message);
    return DEFAULT_SETTINGS;
  }
  if (!data) return DEFAULT_SETTINGS;
  return {
    vat_enabled:               !!data.vat_enabled,
    vat_number:                data.vat_number    ?? '',
    cr_number:                 data.cr_number     ?? '',
    seller_name_ar:            data.seller_name_ar ?? DEFAULT_SETTINGS.seller_name_ar,
    seller_name_en:            data.seller_name_en ?? DEFAULT_SETTINGS.seller_name_en,
    theme:                     (data.theme === 'ivory' ? 'ivory' : 'noir') as ThemeName,
    wa_enabled:                !!data.wa_enabled,
    films_enabled:             data.films_enabled === true,
    promo_enabled:             data.promo_enabled === true,
    promo_percent:             clampPromoPercent(data.promo_percent ?? PROMO_DEFAULT_PERCENT),
    promo_min_price:           Number.isFinite(Number(data.promo_min_price)) && data.promo_min_price !== null
                                 ? Math.max(0, Number(data.promo_min_price)) : PROMO_DEFAULT_MIN_PRICE,
    payment_card_enabled:      !!data.payment_card_enabled,
    payment_mada_enabled:      !!data.payment_mada_enabled,
    payment_applepay_enabled:  !!data.payment_applepay_enabled,
    payment_transfer_enabled:  data.payment_transfer_enabled !== false,
    updated_at:                data.updated_at,
  };
}

/** Upserts the settings row (admin only — RLS enforces). */
export async function saveSettings(s: Partial<AppSettings>): Promise<boolean> {
  if (!supabase) return false;
  const payload = { id: 1, ...s, updated_at: new Date().toISOString() };
  let { error } = await supabase
    .from('app_settings')
    .upsert(payload, { onConflict: 'id' });
  // A flag whose migration isn't applied yet (films_enabled → 2026-10,
  // promo_* → 2026-12) must not sink the whole form: save everything else and
  // report the missing column as "not saved".
  const OPTIONAL = ['films_enabled', 'promo_enabled', 'promo_percent', 'promo_min_price'];
  const rest: Record<string, unknown> = { ...payload };
  const missing: string[] = [];
  for (let i = 0; i < OPTIONAL.length && error; i++) {
    const col = OPTIONAL.find(c => c in rest && new RegExp(c).test(error!.message));
    if (!col) break;
    delete rest[col]; missing.push(col);
    ({ error } = await supabase.from('app_settings').upsert(rest, { onConflict: 'id' }));
  }
  if (!error && missing.length > 0) {
    console.error(`saveSettings: columns missing (${missing.join(', ')}) — apply the matching migration`);
    return false;
  }
  if (error) { console.error('saveSettings:', error.message); return false; }
  return true;
}

// One shared read for the public surfaces (header, footer, /films route) so
// a page load costs a single app_settings request, not one per component.
let publicSettings: Promise<AppSettings> | null = null;
export function fetchSettingsOnce(): Promise<AppSettings> {
  if (!publicSettings) publicSettings = fetchSettings();
  return publicSettings;
}

/** Compute VAT given subtotal + global + per-booking flags. */
export function computeVat(subtotal: number, globalEnabled: boolean, perBookingEnabled = true): number {
  if (!globalEnabled || !perBookingEnabled) return 0;
  return Math.round(subtotal * VAT_RATE);
}

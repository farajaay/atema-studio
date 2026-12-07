-- ATEMA Studio — «هدية من أتيما»: the standing gift on the upper tiers.
-- Run once (idempotent — safe to re-run).
--
-- A percentage off the LIST price of every package priced at or above a
-- threshold. Owner decision 2026-12-07: 15% from 5,500 SAR (Classic, Royal,
-- Signature, Couture), editable in admin «إعدادات النظام».
--
-- Until this file is applied the offer simply does not exist: every surface
-- reads the absent columns as "no offer" (effectivePromoPercent in
-- supabase/functions/_shared/pricing.ts), so no ribbon is shown and no price
-- changes. Apply it, then the ribbon appears on the next page load.

begin;

-- ── 1. The three admin controls (public SELECT already exists on app_settings)
alter table app_settings
  add column if not exists promo_enabled   boolean not null default true,
  add column if not exists promo_percent   integer not null default 15,
  add column if not exists promo_min_price integer not null default 5500;

alter table app_settings drop constraint if exists app_settings_promo_percent_chk;
alter table app_settings add  constraint app_settings_promo_percent_chk
  check (promo_percent between 0 and 50);
alter table app_settings drop constraint if exists app_settings_promo_min_price_chk;
alter table app_settings add  constraint app_settings_promo_min_price_chk
  check (promo_min_price >= 0);

-- ── 2. The snapshot on each booking
-- promo_percent: the offer in force when she booked. change-booking re-applies
--   THIS number (never the live setting), so editing the setting later neither
--   takes a gift away from an existing bride. NULL = booked before the offer:
--   her first manage-link edit picks up the live offer and locks it in here.
-- promo_amount: riyals taken off the package, for the documents + audit.
alter table bookings
  add column if not exists promo_percent integer,
  add column if not exists promo_amount  integer;

alter table bookings drop constraint if exists bookings_promo_percent_chk;
alter table bookings add  constraint bookings_promo_percent_chk
  check (promo_percent is null or promo_percent between 0 and 50);
alter table bookings drop constraint if exists bookings_promo_amount_chk;
alter table bookings add  constraint bookings_promo_amount_chk
  check (promo_amount is null or promo_amount >= 0);

-- ── 3. Anon can't plant a gift
-- The constrained anonymous INSERT fallback (migrations-2026-06-fix-booking-
-- insert.sql) accepts whatever columns the browser sends. Without this guard a
-- crafted insert could write promo_percent = 50 and have change-booking honour
-- it on every later change. Only the service-role Edge Function sets these.
create or replace function public.bookings_promo_guard()
returns trigger language plpgsql as $$
begin
  if current_user = 'anon' then
    new.promo_percent := null;
    new.promo_amount  := null;
  end if;
  return new;
end $$;

drop trigger if exists bookings_promo_guard on bookings;
create trigger bookings_promo_guard
  before insert or update on bookings
  for each row execute function public.bookings_promo_guard();

commit;

-- Verify:
-- select promo_enabled, promo_percent, promo_min_price from app_settings;

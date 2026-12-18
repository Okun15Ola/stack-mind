-- Opada: a merchant's buyer emails can go out through Paywaken's own sending
-- domain, as "<sender_name> via Paywaken" with Reply-To the merchant, so a new
-- merchant needs no DNS or mail-server setup (Phase 2, piece 4).
-- Run manually in the Supabase SQL editor after 0024_merchant_credentials.sql.
-- Never run by tooling.
--
-- Deploy order: run this file, then merge (the act stage reads the column on
-- every run). Every existing merchant stays on 'own': nothing changes until a
-- merchant is switched AND Paywaken's login is set up (OPADA_SMTP_PLATFORM_*,
-- OPADA_MAIL_FROM_PLATFORM). Switched without the login, sends are refused
-- and fail visibly; they never fall back to another server.

begin;

alter table public.merchant_profile
  add column send_via text not null default 'own' check (send_via in ('own', 'platform'));

comment on column public.merchant_profile.send_via is 'own: merchant''s own From/SMTP. platform: Paywaken''s sending domain, "<sender_name> via Paywaken", Reply-To the merchant.';

commit;

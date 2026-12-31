-- Opada: out-of-credits wording per offer. A merchant can sell more than one
-- thing (PassMate: the Student plan and NCLEX prep), so a reported candidate
-- may name the offer it hit (journey_candidates.offer) and Kemi uses that
-- offer's own link and wording (merchant_profile.credits_offers). An offer with
-- no complete wording is never emailed. src/lib/journey.ts (creditsWording).
-- Run manually in the Supabase SQL editor after 0029_credits_wording.sql.
-- Never run by tooling.
--
-- Deploy order: RUN THIS FILE BEFORE MERGING. The act stage and the journey
-- endpoint read and write the new columns on every run.

begin;

alter table public.journey_candidates
  add column offer text check (offer is null or offer ~ '^[a-z][a-z0-9_]{0,31}$');

alter table public.merchant_profile
  add column credits_offers jsonb check (credits_offers is null or jsonb_typeof(credits_offers) = 'object');

commit;

-- Opada: the out-of-credits email in the merchant's own words. 0022's email
-- was written for finalyear.ng (a chapter, words). PassMate's version is about
-- a paid feature tried without a plan, so each merchant can set its own
-- subject, message and button. Null keeps the finalyear.ng wording.
-- src/lib/journey.ts (creditsEmail).
-- Run manually in the Supabase SQL editor after 0028_merchant_audits.sql.
-- Never run by tooling.
--
-- Deploy order: RUN THIS FILE BEFORE MERGING. The act stage reads the new
-- merchant_profile columns on every run, and without them every run fails.

begin;

alter table public.merchant_profile
  add column credits_subject text check (credits_subject is null or length(credits_subject) between 3 and 120),
  add column credits_message text check (credits_message is null or length(credits_message) between 20 and 1200),
  add column credits_button  text check (credits_button is null or length(credits_button) between 2 and 40);

commit;

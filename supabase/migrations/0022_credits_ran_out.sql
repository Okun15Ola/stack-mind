-- Opada: "out of credits" nudge. A merchant reports people who asked for
-- something that needed credits and had too few (finalyear.ng: a chapter
-- refused with "Not enough words."); Kemi emails them once per episode, an
-- hour later, unless they topped up. src/lib/journey.ts (creditsStep).
-- Run manually in the Supabase SQL editor after 0021_activation_nudge.sql.
-- Never run by tooling.
--
-- Deploy order: RUN THIS FILE BEFORE MERGING. The act stage reads the new
-- merchant_profile columns on every run, and without them every run fails.

begin;

alter table public.journey_candidates drop constraint journey_candidates_kind_check;
alter table public.journey_candidates
  add constraint journey_candidates_kind_check check (kind in ('activation', 'credits_ran_out'));

-- When it happened (credits_ran_out). Sign-up time stays required for activation.
alter table public.journey_candidates add column occurred_at timestamptz;
alter table public.journey_candidates alter column signed_up_at drop not null;
alter table public.journey_candidates
  add constraint journey_candidates_time_check check (
    (kind = 'activation' and signed_up_at is not null)
    or (kind = 'credits_ran_out' and occurred_at is not null)
  );
create index journey_candidates_occurred_idx on public.journey_candidates (merchant_id, kind, occurred_at);

alter table public.merchant_profile
  add column credits_url              text check (credits_url is null or credits_url ~ '^https://'),
  add column credits_offer            text,
  add column credits_live_approved_at timestamptz;

comment on column public.merchant_profile.credits_url is '"Out of credits" nudge: where the button goes. Null: no such nudges for this merchant.';
comment on column public.merchant_profile.credits_offer is '"Out of credits" nudge: the offer in brackets, e.g. "10,000 words for ₦3,999".';
comment on column public.merchant_profile.credits_live_approved_at is 'Okunola''s live sign-off for "out of credits" nudges. Null: dry-run only.';

commit;

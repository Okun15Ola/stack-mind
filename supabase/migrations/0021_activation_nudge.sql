-- Opada: Kemi's sign-up nudge ("activation"). A merchant's server reports,
-- every hour, the people who signed up and haven't used the product yet;
-- Kemi emails them once, then once more 3 days later, within the same limits
-- as payment recovery. src/lib/journey.ts.
-- Run manually in the Supabase SQL editor after 0020_buyer_feedback.sql.
-- Never run by tooling.
--
-- Deploy order: run this file, then merge.
--
-- What changes:
--   - journey_candidates: who the merchant last reported, and when. A person
--     is eligible only while the merchant keeps reporting them (the
--     equivalent of re-verifying a stall): once they start using the product
--     the merchant stops listing them, and Kemi stops within the hour.
--   - journey_sends: one row per person per step, claimed before sending,
--     dry_run or live. Counted in the contact cap with payment actions, so a
--     buyer never gets two messages from one merchant inside the cap window.
--   - merchant_profile: the activation link and wording, and its own live
--     sign-off. Null activation_url: no nudges for that merchant.

begin;

create table public.journey_candidates (
  id               uuid primary key default gen_random_uuid(),
  merchant_id      text not null references public.merchants (id),
  kind             text not null check (kind in ('activation')),
  -- The merchant's own pseudonymous id for the person (never their email).
  subject_ref      text not null check (subject_ref ~ '^[A-Za-z0-9_-]{8,64}$'),
  email            text not null check (email = lower(btrim(email))),
  signed_up_at     timestamptz not null,
  exam_date        date,
  first_reported_at timestamptz not null default now(),
  last_reported_at timestamptz not null default now(),
  unique (merchant_id, kind, subject_ref)
);
create index journey_candidates_due_idx on public.journey_candidates (merchant_id, kind, last_reported_at);

create table public.journey_sends (
  id            uuid primary key default gen_random_uuid(),
  candidate_id  uuid not null references public.journey_candidates (id) on delete cascade,
  merchant_id   text not null references public.merchants (id),
  step          smallint not null check (step in (1, 2)),
  mode          text not null check (mode in ('dry_run', 'live')),
  customer_hash text not null check (customer_hash ~ '^[0-9a-f]{64}$'),
  status        text not null default 'claimed' check (status in ('claimed', 'sent', 'skipped', 'failed')),
  created_at    timestamptz not null default now(),
  sent_at       timestamptz,
  unique (candidate_id, step)
);
create index journey_sends_cap_idx on public.journey_sends (merchant_id, customer_hash, created_at);

alter table public.merchant_profile
  add column activation_url              text check (activation_url is null or activation_url ~ '^https://'),
  add column activation_task             text,
  add column activation_exam_label       text,
  add column activation_live_approved_at timestamptz;

comment on column public.merchant_profile.activation_url is 'Sign-up nudge: where the button goes. Null: no nudges for this merchant.';
comment on column public.merchant_profile.activation_task is 'Sign-up nudge: the first thing to do, e.g. "your first 20 questions, picked from your courses".';
comment on column public.merchant_profile.activation_exam_label is 'Sign-up nudge, step 2: what the exam date counts down to, e.g. "NMCN exam".';
comment on column public.merchant_profile.activation_live_approved_at is 'Okunola''s live sign-off for sign-up nudges. Null: dry-run only.';

alter table public.journey_candidates enable row level security;
alter table public.journey_sends      enable row level security;
revoke all on public.journey_candidates from anon, authenticated;
revoke all on public.journey_sends      from anon, authenticated;

commit;

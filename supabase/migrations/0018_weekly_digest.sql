-- Opada: Kemi's weekly digest to each product's owner.
-- Run manually in the Supabase SQL editor after 0017_bachs_provider.sql.
-- Never run by tooling.
--
-- Deploy order: run this file, then merge. Until it runs, the digest claim
-- fails and the digest is skipped (logged); nothing else is affected.
--
-- One row per product per week, inserted before the email goes out, so each
-- digest is sent once however many act runs fall on Monday morning. Deleted
-- again if the send fails, so the next run retries.

begin;

create table public.digest_sends (
  merchant_id text not null references public.merchants (id),
  week_start  date not null,
  claimed_at  timestamptz not null default now(),
  primary key (merchant_id, week_start)
);

comment on table public.digest_sends is 'Weekly digests claimed or sent, one per merchant per week (Monday, in the merchant''s timezone).';

alter table public.digest_sends enable row level security;
revoke all on public.digest_sends from anon, authenticated;

commit;

-- Opada: "Kemi chases you": owner alerts for patterns across buyers (a spike
-- in card declines, bank transfers not arriving, Kemi's own emails failing,
-- many more unfinished payments than usual). src/lib/issues.ts.
-- Run manually in the Supabase SQL editor after 0018_weekly_digest.sql.
-- Never run by tooling.
--
-- Deploy order: run this file, then merge. Until it runs, the claim fails and
-- the alerts are skipped (logged); nothing else is affected.
--
-- One row per product per signal per day (UTC), inserted before the email
-- goes out, so each problem is reported at most once a day.

begin;

create table public.issue_alerts (
  merchant_id text not null references public.merchants (id),
  signal      text not null check (signal in ('send_failures', 'declines', 'transfers', 'surge')),
  day         date not null,
  claimed_at  timestamptz not null default now(),
  primary key (merchant_id, signal, day)
);

comment on table public.issue_alerts is 'Owner issue alerts claimed or sent, one per merchant per signal per day.';

alter table public.issue_alerts enable row level security;
revoke all on public.issue_alerts from anon, authenticated;

commit;

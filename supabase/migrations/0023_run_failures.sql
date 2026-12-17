-- Opada: one email to the operator when a scheduled run crashes, at most one
-- per job per day (src/lib/run-failure.ts). The act entrypoint now answers its
-- cron caller at once and runs the work after the response, so cron-job.org
-- no longer sees a failure; this is how one gets noticed instead.
-- Run manually in the Supabase SQL editor after 0022_credits_ran_out.sql.
-- Never run by tooling.
--
-- Deploy order: run this file, then merge. Until it runs, the claim fails and
-- the email is skipped (logged); nothing else is affected.

begin;

create table public.run_failures (
  job        text not null check (job in ('act')),
  day        date not null,
  claimed_at timestamptz not null default now(),
  primary key (job, day)
);

comment on table public.run_failures is 'Operator crash emails claimed or sent, one per scheduled job per day.';

alter table public.run_failures enable row level security;
revoke all on public.run_failures from anon, authenticated;

commit;

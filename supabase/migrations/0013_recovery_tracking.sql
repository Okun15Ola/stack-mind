-- Opada: did Kemi's message lead to a payment?
-- Run manually in the Supabase SQL editor. Not applied by the app.
--
-- A contacted stall counts as RECOVERED when it is resolved (the buyer paid,
-- on this reference or a later one, per the provider) within 72 hours of
-- Kemi's message. resolved_at is when Opada noticed the payment, not the
-- payment time itself; the act stage re-checks contacted stalls every 2
-- hours, so it can lag the real payment by up to ~2 hours.
--
-- BASELINE: in-scope stalls Kemi did NOT contact that were resolved within
-- 72 hours of stalling anyway. Compare the two rates. They are not a
-- controlled experiment (Kemi chooses whom to contact), so read the gap as a
-- signal, not proof.
--
-- Dry-run actions are counted separately (mode = 'dry_run'): "would have
-- contacted, and they paid anyway" is the natural-recovery rate for those
-- stalls.

begin;

-- One row per message Kemi sent, or would have sent in dry-run.
create view public.recovery_outcomes
with (security_invoker = true) as
select
  a.id                    as action_id,
  a.merchant_id,
  a.mode,
  a.remedy_type,
  a.executed_at           as contacted_at,
  s.id                    as stall_id,
  s.provider,
  s.amount,
  s.currency,
  (s.status = 'resolved'
     and s.resolved_at >= a.executed_at
     and s.resolved_at <= a.executed_at + interval '72 hours') as recovered,
  -- Final once 72 hours have passed, or once recovered.
  (a.executed_at <= now() - interval '72 hours'
     or (s.status = 'resolved' and s.resolved_at >= a.executed_at
         and s.resolved_at <= a.executed_at + interval '72 hours')) as settled,
  case when s.status = 'resolved' and s.resolved_at >= a.executed_at
       then s.resolved_at - a.executed_at end as time_to_pay
from public.actions a
join public.stalls s on s.id = a.stall_id
where a.executed_at is not null
  and (a.status = 'succeeded'
       or (a.status = 'skipped' and a.mode = 'dry_run' and a.result ->> 'dry_run' = 'true'));

-- Per merchant, month and mode. Amounts in minor units (kobo for NGN).
create view public.recovery_summary
with (security_invoker = true) as
select
  merchant_id,
  date_trunc('month', contacted_at)                                   as month,
  mode,
  currency,
  count(*)                                                            as contacted,
  count(*) filter (where recovered)                                   as recovered,
  count(*) filter (where not settled)                                 as still_open,
  round(100.0 * count(*) filter (where recovered)
        / nullif(count(*) filter (where settled), 0), 1)              as recovery_rate_pct,
  coalesce(sum(amount), 0)                                            as amount_contacted,
  coalesce(sum(amount) filter (where recovered), 0)                   as amount_recovered,
  percentile_cont(0.5) within group (order by time_to_pay)
    filter (where recovered)                                          as median_time_to_pay
from public.recovery_outcomes
group by 1, 2, 3, 4;

-- In-scope stalls Kemi never contacted (no sent or dry-run action), older
-- than 72 hours so the outcome is final.
create view public.recovery_baseline
with (security_invoker = true) as
select
  s.merchant_id,
  date_trunc('month', s.stalled_at)                                   as month,
  s.currency,
  count(*)                                                            as not_contacted,
  count(*) filter (where s.status = 'resolved'
                     and s.resolved_at <= s.stalled_at + interval '72 hours') as paid_anyway,
  round(100.0 * count(*) filter (where s.status = 'resolved'
                     and s.resolved_at <= s.stalled_at + interval '72 hours')
        / nullif(count(*), 0), 1)                                     as paid_anyway_pct
from public.stalls s
join public.merchant_profile p on p.merchant_id = s.merchant_id
where starts_with(s.provider_reference, p.reference_prefix)
  and s.stalled_at <= now() - interval '72 hours'
  and not exists (select 1 from public.recovery_outcomes o where o.stall_id = s.id)
group by 1, 2, 3;

revoke all on public.recovery_outcomes from anon, authenticated;
revoke all on public.recovery_summary  from anon, authenticated;
revoke all on public.recovery_baseline from anon, authenticated;

commit;

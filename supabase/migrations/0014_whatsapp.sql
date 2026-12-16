-- Opada: WhatsApp as a second channel for Kemi's Standing remedies.
-- Run manually in the Supabase SQL editor, after 0013. Not applied by the app.
--
-- Per merchant: the names of the approved WhatsApp templates for each remedy
-- (null = that remedy never goes on WhatsApp) and their language code.
-- Owner-written, like the rest of the profile.
--
-- contact_suppressions.email_hash now also holds sha256 of a WhatsApp number
-- (E.164) for buyers who replied STOP. Same 64-hex shape; the column name is
-- kept to avoid touching the live-action trigger. An opt-out on either
-- identity stops every channel.

begin;

alter table public.merchant_profile
  add column whatsapp_template_retry_link      text,
  add column whatsapp_template_transfer_option text,
  add column whatsapp_language                 text,
  add constraint merchant_profile_wa_template_check check (
    (whatsapp_template_retry_link is null or whatsapp_template_retry_link ~ '^[a-z0-9_]{1,512}$')
    and (whatsapp_template_transfer_option is null or whatsapp_template_transfer_option ~ '^[a-z0-9_]{1,512}$')
  ),
  add constraint merchant_profile_wa_language_check check (
    whatsapp_language is null or whatsapp_language ~ '^[a-z]{2,3}(_[A-Z]{2})?$'
  );

comment on column public.contact_suppressions.email_hash is
  'sha256 hex of a lower-cased email OR of an E.164 WhatsApp number. Either stops every channel.';

-- Recovery views gain the channel (dropped and recreated: a view can't
-- change its column order in place).
drop view public.recovery_baseline;
drop view public.recovery_summary;
drop view public.recovery_outcomes;

create view public.recovery_outcomes
with (security_invoker = true) as
select
  a.id                    as action_id,
  a.merchant_id,
  a.mode,
  coalesce(a.payload ->> 'channel', 'email') as channel,
  a.remedy_type,
  a.executed_at           as contacted_at,
  s.id                    as stall_id,
  s.provider,
  s.amount,
  s.currency,
  (s.status = 'resolved'
     and s.resolved_at >= a.executed_at
     and s.resolved_at <= a.executed_at + interval '72 hours') as recovered,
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

create view public.recovery_summary
with (security_invoker = true) as
select
  merchant_id,
  date_trunc('month', contacted_at)                                   as month,
  mode,
  channel,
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
group by 1, 2, 3, 4, 5;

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

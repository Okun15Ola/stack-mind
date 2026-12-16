-- Opada: a neutral fallback for diagnoses that couldn't name a reason.
-- Run manually in the Supabase SQL editor, after 0014. Not applied by the app.
--
-- Decided by Okunola, 16 December 2026. Most stalls on a hosted checkout are
-- "opened Paystack, closed it": Paystack records no failure reason, and the
-- diagnosis is honestly INSUFFICIENT_EVIDENCE. Until now that meant no
-- action. A merchant may now set ONE neutral remedy for those stalls, the
-- "your payment didn't finish, here's the link" message, because it fits
-- every reason and can't be the wrong thing to say.
--
-- Everything else still applies: re-verification before acting, one action
-- per stall, the contact cap, opt-outs, sending hours. The confidence floor
-- is never applied to INSUFFICIENT_EVIDENCE. Live sending needs its own
-- sign-off (fallback_live_approved_at), separate from the per-reason rules.

begin;

alter table public.merchant_profile
  add column fallback_remedy           text,
  add column fallback_live_approved_at timestamptz,
  add constraint merchant_profile_fallback_remedy_check check (fallback_remedy is null or fallback_remedy = 'email_retry_link'),
  add constraint merchant_profile_fallback_live_check check (fallback_live_approved_at is null or fallback_remedy is not null);

-- 0004 refused any action on an INSUFFICIENT_EVIDENCE diagnosis. Now: only
-- the stall's merchant's fallback remedy.
create or replace function public.guard_action_needs_a_reason()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.diagnoses d
    where d.id = new.diagnosis_id and d.reason = 'INSUFFICIENT_EVIDENCE'
  ) and not exists (
    select 1
    from public.diagnoses d
    join public.stalls s on s.id = d.stall_id
    join public.merchant_profile p on p.merchant_id = s.merchant_id
    where d.id = new.diagnosis_id and p.fallback_remedy = new.remedy_type
  ) then
    raise exception 'diagnosis % is INSUFFICIENT_EVIDENCE; only the merchant''s fallback remedy may be taken on it', new.diagnosis_id;
  end if;
  return new;
end;
$$;

-- Live: a signed-off Standing rule for the reason (as before), OR, for an
-- INSUFFICIENT_EVIDENCE diagnosis, the merchant's signed-off fallback.
create or replace function public.guard_action_mode()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.mode = 'live' and not exists (
    select 1
    from public.diagnoses d
    join public.stalls s on s.id = d.stall_id
    join public.mandate_rules r
      on r.merchant_id = s.merchant_id and r.reason = d.reason and r.remedy_type = new.remedy_type
    where d.id = new.diagnosis_id
      and r.enabled
      and r.band = 'standing'
      and r.live_approved_at is not null
  ) and not exists (
    select 1
    from public.diagnoses d
    join public.stalls s on s.id = d.stall_id
    join public.merchant_profile p on p.merchant_id = s.merchant_id
    where d.id = new.diagnosis_id
      and d.reason = 'INSUFFICIENT_EVIDENCE'
      and p.fallback_remedy = new.remedy_type
      and p.fallback_live_approved_at is not null
  ) then
    raise exception 'live action refused: no signed-off rule or fallback for remedy % on diagnosis %', new.remedy_type, new.diagnosis_id;
  end if;
  if new.mode = 'live' and new.customer_hash is not null and exists (
    select 1 from public.contact_suppressions s where s.email_hash = new.customer_hash
  ) then
    raise exception 'live action refused: the buyer opted out';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_action_needs_a_reason() from public, anon, authenticated;
revoke all on function public.guard_action_mode()           from public, anon, authenticated;

commit;

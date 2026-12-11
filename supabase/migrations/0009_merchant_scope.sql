-- Opada: every per-merchant row carries a merchant id, and the single-merchant
-- gate (0006) is lifted.
-- Run manually in the Supabase SQL editor, after 0008. Not applied by the app.
--
-- Why: Kemi is about to recover a second merchant's payments. Until now there
-- was one merchant, so stalls, the Mandate and actions carried no merchant id
-- and 0006 refused a second merchant's emitter key. AGENTS.md: lift that gate
-- only together with stalls.merchant_id AND a merchant filter in the trail
-- join. The join filter lands in the same PR as this file
-- (src/lib/diagnose.ts, loadBehaviourEvents).
--
-- The existing merchant (PassMate) keeps the merchant id it already uses for
-- its emitter key, read from emitter_keys below, never typed in. Every
-- existing stall, profile, rule and action is that merchant's.
--
-- What stays global on purpose: contact_suppressions. An opt-out is honoured
-- across every merchant (docs/brief.md, Guardrails).
--
-- Deploy order: run this file, then merge the PR. Between the two, the old
-- code's poll and act fail closed (they can't write a stall without a
-- merchant id, or find the profile by id = 1) and catch up on the next run.
-- After merging, set PAYSTACK_MERCHANT_ID in Vercel to the id this file
-- prints, then redeploy.

begin;

-- ---------------------------------------------------------------------------
-- merchants: the registry. Owner-written, like the Mandate. Every other
-- merchant_id points here, so a typo in PAYSTACK_MERCHANT_ID (or any future
-- provider's merchant setting) fails loudly at the first insert instead of
-- filing stalls under a merchant that doesn't exist.
-- ---------------------------------------------------------------------------
create table public.merchants (
  id          text primary key,
  created_at  timestamptz not null default now(),

  constraint merchants_id_check check (id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')
);

alter table public.merchants enable row level security;
alter table public.merchants force row level security;
revoke all on table public.merchants from anon, authenticated;

-- The existing merchant: whoever holds the emitter keys today. 0006 means
-- there is at most one. With none, there is nothing to infer it from, so
-- stop and say so rather than guess.
do $$
declare
  existing text[];
begin
  select array_agg(distinct merchant_id) into existing from public.emitter_keys;
  if existing is null or array_length(existing, 1) <> 1 then
    raise exception 'expected exactly one merchant in emitter_keys, found %. Insert the existing merchant into public.merchants by hand and replace the lookup below with its id.', coalesce(array_length(existing, 1), 0);
  end if;
  insert into public.merchants (id) values (existing[1]);
  raise notice 'existing merchant: % (set PAYSTACK_MERCHANT_ID to this)', existing[1];
end;
$$;

-- Exactly one row at this point.
create temporary table _existing_merchant on commit drop as select id from public.merchants;

-- emitter_keys: a key belongs to a registered merchant. Register a merchant
-- before generating its key's SQL.
alter table public.emitter_keys
  add constraint emitter_keys_merchant_fk foreign key (merchant_id) references public.merchants (id);

-- ---------------------------------------------------------------------------
-- stalls
-- ---------------------------------------------------------------------------
alter table public.stalls add column merchant_id text;
update public.stalls set merchant_id = (select id from _existing_merchant);
alter table public.stalls
  alter column merchant_id set not null,
  add constraint stalls_merchant_fk foreign key (merchant_id) references public.merchants (id);
create index stalls_merchant_stalled_idx on public.stalls (merchant_id, stalled_at);

-- ---------------------------------------------------------------------------
-- merchant_profile: one row per merchant, keyed by merchant_id (was id = 1).
-- ---------------------------------------------------------------------------
alter table public.merchant_profile add column merchant_id text;
update public.merchant_profile set merchant_id = (select id from _existing_merchant);
alter table public.merchant_profile
  drop constraint merchant_profile_single_row,
  drop constraint merchant_profile_pkey,
  alter column merchant_id set not null,
  add constraint merchant_profile_pkey primary key (merchant_id),
  add constraint merchant_profile_merchant_fk foreign key (merchant_id) references public.merchants (id);
alter table public.merchant_profile drop column id;

-- ---------------------------------------------------------------------------
-- mandate_rules: a rule belongs to one merchant's Mandate.
-- ---------------------------------------------------------------------------
alter table public.mandate_rules add column merchant_id text;
update public.mandate_rules set merchant_id = (select id from _existing_merchant);
alter table public.mandate_rules
  drop constraint mandate_rules_reason_remedy_key,
  alter column merchant_id set not null,
  add constraint mandate_rules_merchant_reason_remedy_key unique (merchant_id, reason, remedy_type),
  add constraint mandate_rules_merchant_fk foreign key (merchant_id) references public.merchants (id);

-- ---------------------------------------------------------------------------
-- actions: the merchant is always the stall's merchant. Set by the database,
-- never trusted from the app. The trigger name sorts first so it runs before
-- the other before-triggers on actions.
-- ---------------------------------------------------------------------------
alter table public.actions add column merchant_id text;
update public.actions a set merchant_id = s.merchant_id from public.stalls s where s.id = a.stall_id;
alter table public.actions
  alter column merchant_id set not null,
  add constraint actions_merchant_fk foreign key (merchant_id) references public.merchants (id);
drop index public.actions_customer_hash_idx;
create index actions_customer_hash_idx on public.actions (merchant_id, customer_hash, created_at desc)
  where customer_hash is not null;

create function public.set_action_merchant()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  select s.merchant_id into new.merchant_id from public.stalls s where s.id = new.stall_id;
  if new.merchant_id is null then
    raise exception 'action refused: stall % not found', new.stall_id;
  end if;
  return new;
end;
$$;

create trigger actions_0_set_merchant
  before insert or update of stall_id, merchant_id on public.actions
  for each row execute function public.set_action_merchant();

-- A live action needs a signed-off Standing rule in THIS merchant's Mandate,
-- for this diagnosis's reason and this remedy. Same as 0008, plus the
-- merchant: another merchant's sign-off never counts.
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
  ) then
    raise exception 'live action refused: no signed-off Standing rule for remedy % on diagnosis %', new.remedy_type, new.diagnosis_id;
  end if;
  if new.mode = 'live' and new.customer_hash is not null and exists (
    select 1 from public.contact_suppressions s where s.email_hash = new.customer_hash
  ) then
    raise exception 'live action refused: the buyer opted out';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Lift the 0006 gate. It already lifts itself once stalls.merchant_id exists;
-- dropping it makes that explicit. The trail join now filters by merchant.
-- ---------------------------------------------------------------------------
drop trigger emitter_keys_single_merchant on public.emitter_keys;
drop function public.guard_single_merchant();
drop function public.opada_merchant_count();

revoke all on function public.set_action_merchant() from public, anon, authenticated;
revoke all on function public.guard_action_mode()   from public, anon, authenticated;

commit;

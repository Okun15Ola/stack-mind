-- Opada: the Mandate and the act stage.
-- Run manually in the Supabase SQL editor. Not applied by the app.
--
-- The owner writes the Mandate; Kemi never writes it. App code only READS
-- merchant_profile and mandate_rules. Nothing in src/ inserts or updates them
-- (tests/guards.ts fails if it does). The owner edits them here, in SQL.
--
-- Same access model as every other table: RLS on, no policies, no grants to
-- client-facing roles. Only the service_role key can read or write.

begin;

-- ---------------------------------------------------------------------------
-- merchant_profile: who the emails come from and which stalls are theirs.
-- One row while the single-merchant gate holds (see 0006).
-- ---------------------------------------------------------------------------
create table public.merchant_profile (
  id                smallint primary key default 1,
  display_name      text not null,
  sender_name       text not null,
  reply_to          text not null,
  -- Kemi acts only on stalls whose Paystack reference starts with this. The
  -- Paystack account is shared by more than one product (PassMate and
  -- ShopCart), so this is what keeps one product's buyers out of another's
  -- emails.
  reference_prefix  text not null,
  -- Where the buyer goes to pay again. https only.
  retry_url         text not null,
  -- Local hours (inclusive start, exclusive end) in which Standing emails may
  -- go out. Anything outside is Ask-once in the brief, so Kemi just waits.
  quiet_end_hour    smallint not null default 8,
  quiet_start_hour  smallint not null default 20,
  timezone          text not null default 'Africa/Lagos',
  created_at        timestamptz not null default now(),

  constraint merchant_profile_single_row check (id = 1),
  constraint merchant_profile_prefix_check check (length(reference_prefix) between 2 and 32),
  constraint merchant_profile_retry_url_check check (retry_url like 'https://%'),
  constraint merchant_profile_reply_to_check check (reply_to ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  constraint merchant_profile_hours_check check (
    quiet_end_hour between 0 and 23 and quiet_start_hour between 1 and 24 and quiet_end_hour < quiet_start_hour
  )
);

-- ---------------------------------------------------------------------------
-- mandate_rules: reason -> remedy, with a band and an owner-set floor.
-- ---------------------------------------------------------------------------
create table public.mandate_rules (
  id                uuid primary key default gen_random_uuid(),
  reason            text not null,
  remedy_type       text not null,
  band              text not null,
  -- Owner-set minimum confidence in the REASON. Never compared against an
  -- INSUFFICIENT_EVIDENCE confidence: that outcome cannot appear here at all.
  min_confidence    numeric(4, 3) not null,
  enabled           boolean not null default true,
  -- Okunola's sign-off for this rule to send for real. Null: dry-run only,
  -- whatever the app's env says (enforced by guard_action_mode below).
  live_approved_at  timestamptz,
  created_at        timestamptz not null default now(),

  constraint mandate_rules_reason_remedy_key unique (reason, remedy_type),
  constraint mandate_rules_reason_check check (
    reason in ('NO_FUNDS_NOW', 'CARD_FAILING', 'PROVIDER_DOWN', 'NO_TRUST', 'UNANSWERED_QUESTION', 'FORGOT')
  ),
  constraint mandate_rules_remedy_check check (remedy_type in ('email_retry_link', 'email_transfer_option')),
  constraint mandate_rules_band_check check (band in ('standing', 'ask_once', 'never')),
  constraint mandate_rules_confidence_check check (min_confidence > 0 and min_confidence <= 1),
  -- Only a Standing rule can be signed off for live sending.
  constraint mandate_rules_live_band_check check (live_approved_at is null or band = 'standing')
);

-- ---------------------------------------------------------------------------
-- contact_suppressions: buyers who opted out. Never contacted again, by any
-- permission. Keyed by sha256 of the lower-cased email: no address stored.
-- ---------------------------------------------------------------------------
create table public.contact_suppressions (
  email_hash  text primary key,
  source      text not null,
  created_at  timestamptz not null default now(),

  constraint contact_suppressions_hash_check check (email_hash ~ '^[0-9a-f]{64}$'),
  constraint contact_suppressions_source_check check (source in ('unsubscribe', 'owner'))
);

-- ---------------------------------------------------------------------------
-- actions: one action per stall per remedy (a re-run never sends twice), and
-- the buyer's email hash so the contact cap can count without the address.
-- ---------------------------------------------------------------------------
alter table public.actions
  add column customer_hash text,
  add constraint actions_customer_hash_check check (customer_hash is null or customer_hash ~ '^[0-9a-f]{64}$'),
  add constraint actions_stall_remedy_key unique (stall_id, remedy_type);

create index actions_customer_hash_idx on public.actions (customer_hash, created_at desc)
  where customer_hash is not null;

-- A live action needs a signed-off Standing rule for this diagnosis's reason
-- and this remedy. Enforced here so no env var or code path can skip it.
create function public.guard_action_mode()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.mode = 'live' and not exists (
    select 1
    from public.diagnoses d
    join public.mandate_rules r on r.reason = d.reason and r.remedy_type = new.remedy_type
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

create trigger actions_mode_guard
  before insert or update of mode on public.actions
  for each row execute function public.guard_action_mode();

-- Lock down.
alter table public.merchant_profile      enable row level security;
alter table public.mandate_rules         enable row level security;
alter table public.contact_suppressions  enable row level security;
alter table public.merchant_profile      force row level security;
alter table public.mandate_rules         force row level security;
alter table public.contact_suppressions  force row level security;
revoke all on table public.merchant_profile     from anon, authenticated;
revoke all on table public.mandate_rules        from anon, authenticated;
revoke all on table public.contact_suppressions from anon, authenticated;
revoke all on function public.guard_action_mode() from public, anon, authenticated;

commit;

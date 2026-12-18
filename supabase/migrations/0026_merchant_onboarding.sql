-- Opada: self-serve merchant onboarding (Phase 3a, approved by Okunola
-- 18 December 2026).
-- Run manually in the Supabase SQL editor after 0025_platform_sending.sql.
-- Never run by tooling.
--
-- Until now every merchant, profile and rule was written by Okunola in SQL.
-- For a merchant to sign up on their own, the app must create those rows. It
-- does so ONLY through onboard_merchant() below, which:
--   - creates the merchant, its profile and its default rules in one
--     transaction;
--   - sets every live_approved_at (rules, fallback, nudges) to null: a new
--     merchant is ALWAYS dry-run, whatever the caller sends;
--   - turns the sign-up and out-of-credits nudges off (null URLs);
--   - sends via the platform (Paywaken's domain), links on OPADA_PUBLIC_URL;
--   - links the signed-in user to the merchant as its owner.
-- App code still never inserts, updates or deletes merchant_profile or
-- mandate_rules directly (mandateWriteViolations in tests/guards.ts), and
-- Kemi never changes rules. Going live stays a separate, deliberate step.
-- Only the service role can call it.

begin;

-- Who may manage which merchant. user_id is a Supabase Auth user.
create table public.merchant_accounts (
  user_id     uuid not null references auth.users (id) on delete cascade,
  merchant_id text not null references public.merchants (id) on delete cascade,
  role        text not null default 'owner' check (role in ('owner')),
  created_at  timestamptz not null default now(),
  primary key (user_id, merchant_id)
);
create index merchant_accounts_merchant_idx on public.merchant_accounts (merchant_id);

alter table public.merchant_accounts enable row level security;
revoke all on public.merchant_accounts from anon, authenticated;

comment on table public.merchant_accounts is 'Which signed-in user owns which merchant. Written only by onboard_merchant().';

create function public.onboard_merchant(
  p_user_id          uuid,
  p_merchant_id      text,
  p_display_name     text,
  p_owner_email      text,
  p_reference_prefix text,
  p_retry_url        text,
  p_timezone         text default 'Africa/Lagos'
) returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_user_id is null then raise exception 'onboard_merchant: no user'; end if;
  if char_length(btrim(coalesce(p_display_name, ''))) not between 2 and 60 then
    raise exception 'onboard_merchant: display name must be 2 to 60 characters';
  end if;

  insert into public.merchants (id) values (p_merchant_id);

  insert into public.merchant_profile
    (merchant_id, display_name, sender_name, reply_to, reference_prefix, retry_url,
     quiet_end_hour, quiet_start_hour, timezone, mail_from, send_via, unsubscribe_base_url,
     fallback_remedy, fallback_live_approved_at, owner_alert_email,
     activation_url, activation_live_approved_at, credits_url, credits_live_approved_at)
  values
    (p_merchant_id, btrim(p_display_name), btrim(p_display_name), lower(btrim(p_owner_email)),
     p_reference_prefix, p_retry_url,
     8, 20, coalesce(nullif(btrim(p_timezone), ''), 'Africa/Lagos'), null, 'platform', null,
     'email_retry_link', null, lower(btrim(p_owner_email)),
     null, null, null, null);

  -- The same safe Standing defaults finalyear.ng started with. All dry-run.
  insert into public.mandate_rules (merchant_id, reason, remedy_type, band, min_confidence, live_approved_at) values
    (p_merchant_id, 'FORGOT',       'email_retry_link', 'standing', 0.600, null),
    (p_merchant_id, 'CARD_FAILING', 'email_retry_link', 'standing', 0.700, null),
    (p_merchant_id, 'NO_FUNDS_NOW', 'email_retry_link', 'standing', 0.700, null);

  insert into public.merchant_accounts (user_id, merchant_id, role) values (p_user_id, p_merchant_id, 'owner');

  return p_merchant_id;
end;
$$;

revoke all on function public.onboard_merchant(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.onboard_merchant(uuid, text, text, text, text, text, text) to service_role;

comment on function public.onboard_merchant(uuid, text, text, text, text, text, text) is
  'Self-serve sign-up: merchant + profile + default dry-run rules + owner link, in one transaction. Never sets anything live.';

commit;

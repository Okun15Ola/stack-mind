-- Opada: merchant console sign-in by email link (Phase 3b).
-- Run manually in the Supabase SQL editor after 0026_merchant_onboarding.sql.
-- Never run by tooling.
--
-- Paywaken's own email sign-in, not Supabase Auth: the link is sent by
-- Paywaken's own mailer (no Supabase email limits, no public keys), and the
-- session is a signed cookie (src/lib/console-auth.ts). No passwords stored.
--   - console_users: one row per email that has signed in.
--   - sign_in_tokens: only a SHA-256 hash of each link's token, single use,
--     15 minutes. The token itself is never stored.
--   - merchant_accounts (0026) now points at console_users instead of
--     auth.users. It is empty until the console ships, so nothing moves.

begin;

create table public.console_users (
  id              uuid primary key default gen_random_uuid(),
  email           text not null unique check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  created_at      timestamptz not null default now(),
  last_sign_in_at timestamptz
);

create table public.sign_in_tokens (
  token_hash  text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  email       text not null check (email = lower(btrim(email))),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);
create index sign_in_tokens_email_idx on public.sign_in_tokens (email, created_at);

alter table public.merchant_accounts drop constraint merchant_accounts_user_id_fkey;
alter table public.merchant_accounts
  add constraint merchant_accounts_user_id_fkey foreign key (user_id) references public.console_users (id) on delete cascade;

alter table public.console_users enable row level security;
alter table public.sign_in_tokens enable row level security;
revoke all on public.console_users from anon, authenticated;
revoke all on public.sign_in_tokens from anon, authenticated;

comment on table public.sign_in_tokens is 'Console sign-in links: SHA-256 of the token only, single use, 15 minutes.';

commit;

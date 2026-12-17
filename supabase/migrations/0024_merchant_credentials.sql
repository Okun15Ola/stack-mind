-- Opada: payment-provider keys stored per merchant, encrypted
-- (src/lib/credentials.ts). Phase 2: a merchant can connect without Okunola
-- adding env vars in Vercel.
-- Run manually in the Supabase SQL editor after 0023_run_failures.sql.
-- Never run by tooling.
--
-- The ciphertext is AES-256-GCM under OPADA_CREDENTIALS_KEY, which lives only
-- in Vercel and the operator's .env.local, so this table alone reveals no key.
-- key_hint is the key's last 4 characters, for recognising which key is
-- stored. Only the service role reads or writes it.
--
-- Deploy order: run this file, then merge. Until OPADA_CREDENTIALS_KEY is set
-- in Vercel nothing reads this table, and every provider keeps using its env
-- key.

begin;

create table public.merchant_credentials (
  merchant_id text not null references public.merchants (id),
  provider    text not null check (provider in ('paystack', 'stripe', 'bachs')),
  ciphertext  text not null check (ciphertext like 'v1.%'),
  key_hint    text not null check (char_length(key_hint) <= 4),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (merchant_id, provider)
);

comment on table public.merchant_credentials is 'Payment-provider keys per merchant, AES-256-GCM encrypted by the app. Service role only.';

alter table public.merchant_credentials enable row level security;
revoke all on public.merchant_credentials from anon, authenticated;

commit;

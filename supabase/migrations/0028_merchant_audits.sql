-- Opada: the merchant console's 30-day dry-run audit (Phase 3c).
-- Run manually in the Supabase SQL editor after 0027_console_sign_in.sql.
-- Never run by tooling.
--
-- An audit reads the merchant's last 30 days from their payment provider,
-- works out what Kemi WOULD have done for each unfinished payment, and keeps
-- only a summary: counts, naira amounts, reasons and reference prefixes. No
-- buyer, no email, no reference is stored, and nobody is contacted. Audit
-- payments are never written to `stalls`, so nothing here can be acted on.

begin;

create table public.merchant_audits (
  id          uuid primary key default gen_random_uuid(),
  merchant_id text not null references public.merchants (id) on delete cascade,
  provider    text not null check (provider in ('paystack', 'stripe', 'bachs')),
  status      text not null default 'running' check (status in ('running', 'done', 'failed')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  summary     jsonb,
  error       text check (error is null or char_length(error) <= 200)
);
create index merchant_audits_merchant_idx on public.merchant_audits (merchant_id, started_at desc);

alter table public.merchant_audits enable row level security;
revoke all on public.merchant_audits from anon, authenticated;

comment on table public.merchant_audits is 'Console 30-day dry-run audits: summaries only (counts, amounts, reasons, prefixes). No buyer data.';

commit;

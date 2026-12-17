-- Opada: one-tap "why didn't you finish?" answers from Kemi's emails.
-- Run manually in the Supabase SQL editor after 0019_issue_alerts.sql.
-- Never run by tooling.
--
-- Deploy order: run this file, then merge. Until it runs, an answer fails to
-- save and the buyer sees a "reply to the email" message; nothing else breaks.
--
-- One answer per stall (the latest wins). The buyer's own word, reported from
-- their browser: shown to the owner, never first-hand evidence for a diagnosis.

begin;

create table public.buyer_feedback (
  stall_id    uuid primary key references public.stalls (id) on delete cascade,
  merchant_id text not null references public.merchants (id),
  answer      text not null check (answer in ('price', 'payment', 'looking', 'other')),
  answered_at timestamptz not null default now()
);

comment on table public.buyer_feedback is 'One-tap answers to "why didn''t you finish?" in Kemi''s emails. Buyer-reported; never first-hand evidence.';

create index buyer_feedback_merchant_idx on public.buyer_feedback (merchant_id, answered_at);

alter table public.buyer_feedback enable row level security;
revoke all on public.buyer_feedback from anon, authenticated;

commit;

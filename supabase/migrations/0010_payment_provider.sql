-- Opada: a stall belongs to a payment provider, not to Paystack by definition.
-- Run manually in the Supabase SQL editor after 0009_merchant_scope.sql.
-- Never run by tooling.
--
-- Deploy order: run this file, THEN merge the code that reads
-- provider_reference / provider_status. The old code reads
-- paystack_reference and breaks between the two steps, so run it right before
-- merging. Nothing else to set: every existing stall is a Paystack stall.
--
-- What changes:
--   - stalls.provider: which payment provider the stall came from. Every
--     existing row is 'paystack'. The check lists the providers the code
--     knows; adding one is a migration of its own.
--   - stalls.paystack_reference -> provider_reference, and
--     stalls.paystack_status   -> provider_status. Same values, provider-
--     neutral names. The abandoned_by check (0002) follows the rename by
--     itself: Postgres rewrites constraints on a column rename.
--   - Uniqueness was the reference alone. It is now (merchant, provider,
--     reference): two providers, or two merchants, may use the same reference
--     string without one stall swallowing the other.
--   - gateway_response stays as it is: it is Paystack's field and is only
--     ever read by the Paystack gateway rules.

begin;

alter table public.stalls
  add column provider text not null default 'paystack',
  add constraint stalls_provider_check check (provider in ('paystack'));
-- Default only for the backfill: every insert must say which provider.
alter table public.stalls alter column provider drop default;

alter table public.stalls rename column paystack_reference to provider_reference;
alter table public.stalls rename column paystack_status to provider_status;

alter table public.stalls drop constraint stalls_paystack_reference_key;
alter table public.stalls
  add constraint stalls_merchant_provider_reference_key unique (merchant_id, provider, provider_reference);

comment on column public.stalls.provider is 'Payment provider the stall came from (paystack).';
comment on column public.stalls.provider_reference is 'The provider''s reference for the payment (Paystack transaction reference).';
comment on column public.stalls.provider_status is 'Payment status as the provider reported it at ingest.';
comment on column public.stalls.abandoned_by is
  'Who classified it as abandoned: paystack (the provider''s own status said abandoned) or unstall (age threshold).';

commit;

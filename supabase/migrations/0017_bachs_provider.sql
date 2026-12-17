-- Opada: Bachs (finalyear.ng) as a third payment provider.
-- Run manually in the Supabase SQL editor after 0016_owner_alerts.sql.
-- Never run by tooling.
--
-- Deploy order: run this file, then merge. The old code never writes a Bachs
-- stall, so running it early is harmless.
--
-- What changes:
--   - stalls.provider may be 'bachs'.
--   - A poller_state row for the Bachs poller (its own cursor and lease).
--   - diagnoses.first_hand_evidence may hold 'bachs:substatus': Bachs's
--     failure code, counted only when the Bachs rules matched the same reason
--     (src/lib/first-hand.ts). Browser-originated evidence still never may.

begin;

alter table public.stalls drop constraint stalls_provider_check;
alter table public.stalls
  add constraint stalls_provider_check check (provider in ('paystack', 'stripe', 'bachs'));

comment on column public.stalls.provider is 'Payment provider the stall came from (paystack, stripe, bachs).';
comment on column public.stalls.provider_reference is
  'The provider''s reference for the payment: a Paystack transaction reference, a Stripe Checkout Session (cs_) or PaymentIntent (pi_) id, or the merchant''s own reference on a Bachs payment (finalyear.ng: words_).';
comment on column public.stalls.error_code is
  'Stripe: the failure code (decline_code, else Stripe''s error code). Bachs: the payment''s substatus. Verbatim. Paystack: none.';

insert into public.poller_state (id) values ('bachs_payments') on conflict (id) do nothing;

alter table public.diagnoses drop constraint diagnoses_first_hand_evidence_check;
alter table public.diagnoses
  add constraint diagnoses_first_hand_evidence_check check (
    first_hand_evidence <@ array['paystack:gateway_response', 'stripe:decline_code', 'bachs:substatus', 'server_observed:question_asked']::text[]
  );

commit;

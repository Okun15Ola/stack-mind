-- Wings Chess's Mandate. Okunola writes and runs this; Kemi never edits it.
-- Run AFTER migrations 0009 to 0012, in the Supabase SQL editor.
--
-- DRY-RUN: every rule below has live_approved_at = null. Kemi diagnoses and
-- records what she WOULD send (actions with mode = 'dry_run'), and nothing
-- reaches a buyer. To sign one rule off for live sending, after reviewing
-- its dry-run actions:
--   update public.mandate_rules set live_approved_at = now()
--   where merchant_id = 'wingschess' and reason = 'FORGOT' and remedy_type = 'email_retry_link';
-- Live also needs OPADA_ACT_LIVE=true, and before any sign-off:
--   - mail_from below verified with the SMTP provider (SPF/DKIM for
--     wingschess.com), and
--   - wingschess.com forwarding /api/v1/unsubscribe to Opada,
-- so a buyer only ever sees Wings Chess.
--
-- Buyers never see "Opada": the sender, From address, reply-to, link and
-- unsubscribe link are all Wings Chess's.

begin;

-- The merchant. If the emitter key SQL (npm run emitter-key) already
-- registered it, this does nothing.
insert into public.merchants (id) values ('wingschess') on conflict (id) do nothing;

-- reference_prefix 'cs_': Kemi acts only on expired Checkout Sessions. Failed
-- PaymentIntents ('pi_') are recorded and diagnosed but never acted on here:
-- Wings Chess only sells subscriptions, whose failed charges Stripe's own
-- Smart Retries and emails already chase (the double-contact rule).
-- Quiet hours are UTC: Wings Chess buyers are worldwide, so 08:00-20:00 UTC.
insert into public.merchant_profile
  (merchant_id, display_name, sender_name, reply_to, reference_prefix, retry_url,
   quiet_end_hour, quiet_start_hour, timezone, mail_from, unsubscribe_base_url, retry_note)
values (
  'wingschess',
  'Wings Chess',
  'Wings Chess',
  'hello@wingschess.com',
  'cs_',
  'https://wingschess.com/pricing?utm_source=email&utm_medium=recovery&utm_campaign=checkout',
  8, 20, 'UTC',
  'hello@wingschess.com',
  'https://wingschess.com',
  'No rush. The link below takes you straight back to Premium whenever you''re ready.'
);

-- Standing remedies only, all dry-run. No discount: none is in the Mandate.
--   FORGOT        -> one nudge with the link, then stop (one action per stall).
--   CARD_FAILING  -> the same link: Stripe's page lets them use another card.
--   NO_FUNDS_NOW  -> the link stays open, no pressure.
-- PROVIDER_DOWN, NO_TRUST and UNANSWERED_QUESTION have no rule. The transfer
-- remedy (bank transfer / USSD) is Paystack's and never used here.
insert into public.mandate_rules (merchant_id, reason, remedy_type, band, min_confidence, live_approved_at) values
  ('wingschess', 'FORGOT',       'email_retry_link', 'standing', 0.600, null),
  ('wingschess', 'CARD_FAILING', 'email_retry_link', 'standing', 0.700, null),
  ('wingschess', 'NO_FUNDS_NOW', 'email_retry_link', 'standing', 0.700, null);

commit;

-- PassMate's Mandate. Okunola writes and runs this; Kemi never edits it.
-- Run AFTER migration 0008, in the Supabase SQL editor.
--
-- Buyers' replies go to hello@passmate.ng.
--
-- Signed off for live sending by Okunola on 11 December 2026 ("full access,
-- work on her own"): every rule below has live_approved_at = now().
-- To pull one rule back to dry-run:
--   update public.mandate_rules set live_approved_at = null
--   where merchant_id = '<passmate-merchant-id>' and reason = 'NO_FUNDS_NOW' and remedy_type = 'email_retry_link';
-- To stop Kemi entirely: set OPADA_ACT_ENABLED to anything but "true".

begin;

-- Since migration 0009 the profile and rules are keyed by merchant. This file
-- was first run before 0009 (when the profile had id = 1); 0009 moved those
-- rows to PassMate's merchant id. Replace <passmate-merchant-id> with that id
-- (the one 0009 printed) only if you ever re-run this on a fresh database.
insert into public.merchant_profile (merchant_id, display_name, sender_name, reply_to, reference_prefix, retry_url)
values (
  '<passmate-merchant-id>',
  'PassMate',
  'Okunola from PassMate',
  'hello@passmate.ng',
  'pm_',
  'https://passmate.ng/app/plans?utm_source=email&utm_medium=opada&utm_campaign=recovery'
);

-- Standing: Kemi does these every time, without asking.
--   FORGOT        -> one nudge with the link, then stop (one action per stall).
--   CARD_FAILING  -> don't ask the card again: offer bank transfer / USSD.
--   NO_FUNDS_NOW  -> the link stays open, no pressure.
-- PROVIDER_DOWN, NO_TRUST and UNANSWERED_QUESTION have no rule: Kemi does
-- nothing for them until their remedies exist.
insert into public.mandate_rules (merchant_id, reason, remedy_type, band, min_confidence, live_approved_at) values
  ('<passmate-merchant-id>', 'FORGOT',       'email_retry_link',      'standing', 0.600, now()),
  ('<passmate-merchant-id>', 'CARD_FAILING', 'email_transfer_option', 'standing', 0.700, now()),
  ('<passmate-merchant-id>', 'NO_FUNDS_NOW', 'email_retry_link',      'standing', 0.700, now());

commit;

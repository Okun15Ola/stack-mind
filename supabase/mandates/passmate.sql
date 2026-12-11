-- PassMate's Mandate. Okunola writes and runs this; Kemi never edits it.
-- Run AFTER migration 0008, in the Supabase SQL editor.
--
-- Before running: replace REPLY_TO below with the address buyers should reply
-- to. The insert fails on purpose until you do.
--
-- Every rule starts with live_approved_at = null: dry-run only. To let one
-- rule send for real, after reviewing its dry-run actions:
--   update public.mandate_rules set live_approved_at = now()
--   where reason = 'FORGOT' and remedy_type = 'email_retry_link';

begin;

insert into public.merchant_profile (id, display_name, sender_name, reply_to, reference_prefix, retry_url)
values (
  1,
  'PassMate',
  'Okunola from PassMate',
  'REPLY_TO',
  'pm_',
  'https://passmate.ng/app/plans?utm_source=email&utm_medium=opada&utm_campaign=recovery'
);

-- Standing: Kemi does these every time, without asking.
--   FORGOT        -> one nudge with the link, then stop (one action per stall).
--   CARD_FAILING  -> don't ask the card again: offer bank transfer / USSD.
--   NO_FUNDS_NOW  -> the link stays open, no pressure.
-- PROVIDER_DOWN, NO_TRUST and UNANSWERED_QUESTION have no rule: Kemi does
-- nothing for them until their remedies exist.
insert into public.mandate_rules (reason, remedy_type, band, min_confidence) values
  ('FORGOT',       'email_retry_link',      'standing', 0.600),
  ('CARD_FAILING', 'email_transfer_option', 'standing', 0.700),
  ('NO_FUNDS_NOW', 'email_retry_link',      'standing', 0.700);

commit;

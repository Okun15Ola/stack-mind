-- finalyear.ng's Mandate. Okunola writes and runs this; Kemi never edits it.
-- Run AFTER migration 0017, in the Supabase SQL editor.
--
-- DRY-RUN: every rule below has live_approved_at = null, and so does the
-- fallback. Kemi diagnoses and records what she WOULD send (actions with
-- mode = 'dry_run'), nothing reaches a student, and the owner alert to
-- admin@finalyear.ng says "would have sent". To sign one rule off for live
-- sending, after reviewing its dry-run actions:
--   update public.mandate_rules set live_approved_at = now()
--   where merchant_id = 'finalyear' and reason = 'FORGOT' and remedy_type = 'email_retry_link';
-- and for the neutral reminder when Kemi can't tell why:
--   update public.merchant_profile set fallback_live_approved_at = now() where merchant_id = 'finalyear';
-- Before any sign-off:
--   - mail_from below verified with the SMTP provider (SPF/DKIM for
--     finalyear.ng), and
--   - finalyear.ng forwarding /api/v1/unsubscribe to Opada,
-- so a student only ever sees finalyear.ng.

begin;

insert into public.merchants (id) values ('finalyear') on conflict (id) do nothing;

-- reference_prefix 'words_': finalyear.ng's word top-ups (app/api/payment/
-- initialize). Kemi acts on nothing else on the Bachs account.
-- Quiet hours are Lagos time, as for PassMate.
insert into public.merchant_profile
  (merchant_id, display_name, sender_name, reply_to, reference_prefix, retry_url,
   quiet_end_hour, quiet_start_hour, timezone, mail_from, unsubscribe_base_url, retry_note,
   fallback_remedy, fallback_live_approved_at, owner_alert_email)
values (
  'finalyear',
  'finalyear.ng',
  'finalyear.ng',
  'support@finalyear.ng',
  'words_',
  'https://finalyear.ng/billing?utm_source=email&utm_medium=recovery&utm_campaign=topup',
  8, 20, 'Africa/Lagos',
  'support@finalyear.ng',
  'https://finalyear.ng',
  'Your words top-up didn''t go through. The link below takes you back to it: pay by card or bank transfer, whichever works.',
  'email_retry_link', null,
  'admin@finalyear.ng'
);

-- Standing remedies only, all dry-run. No discount. The transfer remedy is
-- Paystack's (its copy names USSD) and is not used here: the retry note
-- already offers bank transfer, which Bachs's checkout supports.
insert into public.mandate_rules (merchant_id, reason, remedy_type, band, min_confidence, live_approved_at) values
  ('finalyear', 'FORGOT',       'email_retry_link', 'standing', 0.600, null),
  ('finalyear', 'CARD_FAILING', 'email_retry_link', 'standing', 0.700, null),
  ('finalyear', 'NO_FUNDS_NOW', 'email_retry_link', 'standing', 0.700, null);

commit;

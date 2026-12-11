-- Opada: a merchant's buyers see only the merchant.
-- Run manually in the Supabase SQL editor after 0011_stripe_provider.sql.
-- Never run by tooling. Run it before merging: the act stage selects these
-- columns.
--
-- Three optional columns on merchant_profile. Null keeps exactly what
-- PassMate has today (OPADA_MAIL_FROM, OPADA_PUBLIC_URL, the default copy).
--   mail_from             the From address for this merchant's emails. Must be
--                         a domain the SMTP provider is verified to send for.
--   unsubscribe_base_url  the https origin of the unsubscribe link. The
--                         merchant's site must forward /api/v1/unsubscribe to
--                         Opada.
--   retry_note            the retry email's second paragraph, in the
--                         merchant's words. The default names card, transfer
--                         and USSD, which only fits Paystack merchants.

begin;

alter table public.merchant_profile
  add column mail_from text,
  add column unsubscribe_base_url text,
  add column retry_note text,
  add constraint merchant_profile_mail_from_check check (mail_from is null or mail_from ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  add constraint merchant_profile_unsubscribe_base_check check (
    unsubscribe_base_url is null or unsubscribe_base_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$'
  ),
  add constraint merchant_profile_retry_note_check check (retry_note is null or length(retry_note) between 10 and 400);

commit;

-- PassMate's fallback reminder. Okunola runs this AFTER migration 0015.
-- Signed off for live sending by Okunola on 16 December 2026.
--
-- When Kemi can't tell why a PassMate payment stopped, she sends the neutral
-- "your payment didn't finish, here's the link" email (or WhatsApp, if the
-- buyer opted in). To pull it back to dry-run:
--   update public.merchant_profile set fallback_live_approved_at = null where merchant_id = 'okunola';
-- To turn it off: set fallback_remedy = null as well.

update public.merchant_profile
set fallback_remedy = 'email_retry_link',
    fallback_live_approved_at = now()
where merchant_id = 'okunola';

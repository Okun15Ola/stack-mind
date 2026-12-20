-- ShopCart's Mandate. Okunola writes and runs this; Kemi never edits it.
-- Run in the Supabase SQL editor (stack-mind's project).
--
-- ShopCart shares PassMate's Paystack account. PassMate is scoped to 'pm_';
-- ShopCart's checkout references are 'CH-<time>-<random>' (campushub
-- app/api/orders/create-with-promo), so Kemi acts on nothing else here.
--
-- Its own key: ShopCart polls the shared account with a key stored for
-- merchant 'shopcart' (console → Connect → Paystack, a restricted rk_ key
-- with Transactions: Read). The env key belongs to PassMate only.
--
-- DRY-RUN: every rule and the fallback have live_approved_at = null. Kemi
-- records what she WOULD send and the owner alert says "would have sent";
-- no buyer is contacted. Before signing anything off:
--   - support@shopcart.ng must be able to send through Kemi: set
--     OPADA_SMTP_SHOPCART_HOST/_PORT/_USER/_PASS (Zoho) in Vercel, or move
--     ShopCart to send_via = 'platform' once Paywaken's mail is set up;
--   - unsubscribe and feedback links: with unsubscribe_base_url null they
--     use OPADA_PUBLIC_URL, so no forwarding is needed on shopcart.ng.
-- Then, per rule:
--   update public.mandate_rules set live_approved_at = now()
--   where merchant_id = 'shopcart' and reason = 'CARD_FAILING' and remedy_type = 'email_retry_link';
--   update public.merchant_profile set fallback_live_approved_at = now() where merchant_id = 'shopcart';

begin;

insert into public.merchants (id) values ('shopcart') on conflict (id) do nothing;

-- The cart survives an unpaid checkout (it is cleared only after payment),
-- so the retry link goes back to checkout. Quiet hours: Lagos, 8am to 8pm.
insert into public.merchant_profile
  (merchant_id, display_name, sender_name, reply_to, reference_prefix, retry_url,
   quiet_end_hour, quiet_start_hour, timezone, mail_from, send_via, unsubscribe_base_url, retry_note,
   fallback_remedy, fallback_live_approved_at, owner_alert_email)
values (
  'shopcart',
  'ShopCart',
  'ShopCart',
  'support@shopcart.ng',
  'CH-',
  'https://shopcart.ng/dashboard/checkout?utm_source=email&utm_medium=recovery&utm_campaign=checkout',
  8, 20, 'Africa/Lagos',
  'support@shopcart.ng',
  'own',
  null,
  'Your ShopCart order is still waiting for payment. Your cart is saved: the link below takes you back to checkout, where you can pay by card, bank transfer or USSD.',
  'email_retry_link', null,
  'okunolaolubanjo@gmail.com'
)
on conflict (merchant_id) do nothing;

-- Standing remedies only, all dry-run. No discount.
insert into public.mandate_rules (merchant_id, reason, remedy_type, band, min_confidence, live_approved_at) values
  ('shopcart', 'FORGOT',       'email_retry_link', 'standing', 0.600, null),
  ('shopcart', 'CARD_FAILING', 'email_retry_link', 'standing', 0.700, null),
  ('shopcart', 'NO_FUNDS_NOW', 'email_retry_link', 'standing', 0.700, null)
on conflict do nothing;

-- Let Okunola's console login manage ShopCart (Connect and the 30-day audit).
insert into public.merchant_accounts (user_id, merchant_id, role)
select u.id, 'shopcart', 'owner'
from public.console_users u
where u.email = 'okunolaolubanjo@gmail.com'
on conflict do nothing;

commit;

-- The console shows one business per login. To see ShopCart instead of the
-- test business, unlink the test business (its data stays; nothing is sent
-- for it). First find it:
--   select a.merchant_id, p.display_name from public.merchant_accounts a
--   join public.console_users u on u.id = a.user_id
--   left join public.merchant_profile p on p.merchant_id = a.merchant_id
--   where u.email = 'okunolaolubanjo@gmail.com';
-- then, with its merchant_id:
--   delete from public.merchant_accounts where merchant_id = '<test business id>';

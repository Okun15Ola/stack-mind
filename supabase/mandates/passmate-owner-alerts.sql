-- Where Kemi emails Okunola about PassMate's unfinished payments.
-- Run AFTER migration 0016. Change the address any time; set it to null to
-- stop the alerts. Each product (merchant profile) has its own address.

update public.merchant_profile
set owner_alert_email = 'okunolaolubanjo@gmail.com'
where merchant_id = 'okunola';

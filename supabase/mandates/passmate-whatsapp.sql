-- PassMate on WhatsApp. Okunola runs this AFTER migration 0014, and only
-- once both templates in docs/whatsapp-templates.md show "Active" in
-- WhatsApp Manager. A template name that isn't approved makes every send fail.
--
-- Turning WhatsApp off again: set OPADA_WHATSAPP_ENABLED to anything but
-- "true" (all merchants), or null the template names here (PassMate only).

update public.merchant_profile
set whatsapp_template_retry_link      = 'pm_finish_payment',
    whatsapp_template_transfer_option = 'pm_pay_by_transfer',
    whatsapp_language                 = 'en'
where merchant_id = 'okunola';

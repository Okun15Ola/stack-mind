# WhatsApp templates for Kemi

Business-initiated WhatsApp messages must use templates Meta has approved.
Create these in **WhatsApp Manager → Message templates → Create template**,
then put the template names on the merchant's profile
(`supabase/mandates/passmate-whatsapp.sql`).

Rules the wording follows, so Meta files it as **Utility** (cheaper, and
allowed for payment updates) rather than Marketing:

- It's about one transaction the buyer started. No offers, discounts or
  "don't miss out".
- One variable, `{{1}}`, the amount, never at the start or end of the text.
- A way out in every message ("Reply STOP"). The webhook
  (`/api/v1/whatsapp/webhook`) turns STOP into an opt-out on every channel.

If Meta re-categorises a template as Marketing, don't fight it with wording
tricks. Tell Okunola: Marketing templates cost more and have stricter
delivery limits.

## PassMate

### `pm_finish_payment` (remedy `email_retry_link`: FORGOT, NO_FUNDS_NOW)

- Category: **Utility** · Language: **English** (`en`)
- Body:

  > Hi, your PassMate payment of {{1}} didn't finish. Nothing was taken. You can complete it any time with the button below, by card, bank transfer or USSD.
  >
  > Reply STOP to stop these messages.

- Sample for `{{1}}`: `₦7,000`
- Button: **Visit website**, text `Finish payment`, static URL
  `https://passmate.ng/app/plans?utm_source=whatsapp&utm_medium=opada&utm_campaign=recovery`

### `pm_pay_by_transfer` (remedy `email_transfer_option`: CARD_FAILING)

- Category: **Utility** · Language: **English** (`en`)
- Body:

  > Hi, your card didn't go through for your PassMate payment of {{1}}. Nothing was taken, and it isn't anything you did. You don't need to try the same card: on the payment page you can choose Bank Transfer or USSD instead.
  >
  > Reply STOP to stop these messages.

- Sample for `{{1}}`: `₦7,000`
- Button: **Visit website**, text `Pay by transfer or USSD`, same static URL
  as above.

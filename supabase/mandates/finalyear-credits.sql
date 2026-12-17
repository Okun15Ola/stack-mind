-- finalyear.ng's "out of words" nudge (migration 0022). Okunola writes and runs this.
-- DRY-RUN until signed off:
--   update public.merchant_profile set credits_live_approved_at = now() where merchant_id = 'finalyear';

update public.merchant_profile
set credits_url   = 'https://finalyear.ng/billing?utm_source=email&utm_medium=kemi&utm_campaign=out_of_words',
    credits_offer = '10,000 words for ₦3,999'
where merchant_id = 'finalyear';

-- finalyear.ng's sign-up nudge (migration 0021). Okunola writes and runs this.
--
-- DRY-RUN until signed off: Kemi records who she WOULD nudge and nobody gets
-- an email. To go live:
--   update public.merchant_profile set activation_live_approved_at = now() where merchant_id = 'finalyear';
-- Setting up a project on finalyear.ng is free (no words), so that's the ask.

update public.merchant_profile
set activation_url        = 'https://finalyear.ng/project/setup?utm_source=email&utm_medium=kemi&utm_campaign=activation',
    activation_task       = 'setting up your project (your topic, chapters and citation style), which is free',
    activation_exam_label = null
where merchant_id = 'finalyear';

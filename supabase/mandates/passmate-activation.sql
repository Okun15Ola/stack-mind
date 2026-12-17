-- PassMate's sign-up nudge (migration 0021). Okunola writes and runs this.
-- Run AFTER migration 0021.
--
-- DRY-RUN until signed off: Kemi records who she WOULD nudge (journey_sends,
-- mode 'dry_run') and nobody gets an email. To go live, after checking them:
--   update public.merchant_profile set activation_live_approved_at = now() where merchant_id = 'okunola';
-- Live also needs OPADA_ACT_LIVE=true (already set for payment recovery).
--
-- /app/start sends each student to their first questions: Smart practice, or
-- the entrance-exam list for students getting into nursing.

update public.merchant_profile
set activation_url        = 'https://passmate.ng/app/start?utm_source=email&utm_medium=kemi&utm_campaign=activation',
    activation_task       = 'your first 20 questions, picked from your courses',
    activation_exam_label = 'NMCN exam'
where merchant_id = 'okunola';

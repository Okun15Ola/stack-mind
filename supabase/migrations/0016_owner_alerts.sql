-- Opada: owner alerts. Run manually in the Supabase SQL editor, after 0015.
--
-- Per merchant: the address Kemi emails the first time she handles an
-- unfinished payment (what she found, what she did), and again if that
-- payment is later paid. Null: no alerts for that merchant.
-- The stalls columns record that each alert went out, so it goes out once.

begin;

alter table public.merchant_profile
  add column owner_alert_email text,
  add constraint merchant_profile_owner_alert_email_check check (
    owner_alert_email is null or owner_alert_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  );

alter table public.stalls
  add column owner_alerted_at          timestamptz,
  add column owner_recovery_alerted_at timestamptz;

commit;

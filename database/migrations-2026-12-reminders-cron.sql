-- ATEMA STUDIO — daily reminders, scheduled by the database (December 2026)
--
-- GitHub's scheduler never started the "Daily reminders" workflow, so the
-- database now calls the workflow-reminders Edge Function itself, every day at
-- 05:17 UTC (08:17 KSA). The GitHub workflow stays as a later backup: whatever
-- was already sent is recorded, so the second run does not repeat it.
--
-- No secret lives in this file. A random token is created once inside Supabase
-- Vault; the function checks it through verify_reminders_token().
--
-- Deploy the function first, then apply this. Idempotent — safe to re-run.
--
-- To stop it:       select cron.unschedule('daily-reminders');
-- To see the runs:  select status, return_message, start_time
--                     from cron.job_run_details order by start_time desc limit 5;
-- To see replies:   select status_code, content, created
--                     from net._http_response order by created desc limit 5;

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'reminders_cron_token') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'reminders_cron_token',
      'Lets the daily-reminders cron job call the workflow-reminders function');
  end if;
end $$;

create or replace function public.verify_reminders_token(p_token text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from vault.decrypted_secrets
     where name = 'reminders_cron_token' and decrypted_secret = p_token
  );
$$;

revoke all on function public.verify_reminders_token(text) from public, anon, authenticated;
grant execute on function public.verify_reminders_token(text) to service_role;

-- Scheduling under an existing name replaces that job.
select cron.schedule('daily-reminders', '17 5 * * *', $job$
  select net.http_post(
    url     := 'https://kcvkxgcmnygodkvbvjzq.supabase.co/functions/v1/workflow-reminders',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets
                                      where name = 'reminders_cron_token')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$job$);

select jobname, schedule, active from cron.job where jobname = 'daily-reminders';

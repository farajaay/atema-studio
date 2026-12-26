-- ATEMA STUDIO — is the daily-reminders job alive?
--
-- Changes no data and emails nobody. Shows the job, its latest runs and the
-- function's latest replies, then asks the function for a dry run over the
-- same path the job uses (that reply appears the next time this is run).
-- Run it through the "apply migrations" workflow with this file as only-file.

select net.http_post(
  url     := 'https://kcvkxgcmnygodkvbvjzq.supabase.co/functions/v1/workflow-reminders?dry=1',
  headers := jsonb_build_object(
    'Content-Type',  'application/json',
    'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets
                                    where name = 'reminders_cron_token')),
  body    := '{}'::jsonb,
  timeout_milliseconds := 60000
);

select
  now() as checked_at,
  (select jsonb_agg(jsonb_build_object('job', jobname, 'schedule', schedule, 'active', active))
     from cron.job where jobname = 'daily-reminders') as job,
  (select jsonb_agg(r) from (
     select d.status, d.return_message, d.start_time
       from cron.job_run_details d join cron.job j using (jobid)
      where j.jobname = 'daily-reminders'
      order by d.start_time desc limit 3) r) as runs,
  (select jsonb_agg(r) from (
     select status_code, timed_out, error_msg, left(content, 400) as reply, created
       from net._http_response order by created desc limit 3) r) as replies;

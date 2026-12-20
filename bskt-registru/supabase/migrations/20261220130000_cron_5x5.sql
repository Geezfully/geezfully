-- From the 5×5 season the register reads only the 5×5 Google Sheet. The 3×3 sources stop, so they cannot write over
-- 3×3 history or clash with 5×5 games (5×5 match numbers start again at 1):
--   bskt-sheet-sync            (the 3×3 sheet, every 10 min)
--   bskt-results-sync*         (the 3×3 tournament site, three schedules)
-- The 3×3 functions stay deployed and can still be run by hand from the app; the jobs are kept in backup.cron_job_20261220.
-- The 30-day clean-up of the sync log, which rode along with the full site sync, gets its own daily job.
select cron.unschedule(jobname) from cron.job
 where jobname in ('bskt-sheet-sync', 'bskt-results-sync', 'bskt-results-sync-full', 'bskt-results-sync-offhours');

select cron.schedule('bskt-sheet5-sync', '2-59/10 * * * *', $$
  select net.http_post(
    url := 'https://sbkobwcuywnnmjsbrzqi.supabase.co/functions/v1/sheet5-sync',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000);
$$);

select cron.schedule('bskt-curatare-sync', '0 5 * * *', $$select public.curata_sync_rezultate()$$);

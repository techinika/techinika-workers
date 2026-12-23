-- Run as postgres after publish_scheduled_articles.sql.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_cron;

-- Fail during setup rather than scheduling a missing publisher.
SELECT 'public.publish_scheduled_articles()'::regprocedure;

-- Reapplying this migration as the same owner updates the named job.
SELECT cron.schedule(
  'publish-scheduled-articles',
  '*/5 * * * *',
  $job$
    DO $publish$
    DECLARE
      counts jsonb;
    BEGIN
      SET LOCAL ROLE service_role;
      counts := public.publish_scheduled_articles();
      RAISE LOG 'Scheduled articles: published=% failed=%',
        counts->>'published', counts->>'failed';
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Scheduled articles: failedRuns=1';
    END;
    $publish$;
  $job$
);

COMMIT;

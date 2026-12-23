BEGIN;

CREATE OR REPLACE FUNCTION public.publish_scheduled_articles()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  candidate record;
  article public.articles%ROWTYPE;
  published_count integer := 0;
  failed_count integer := 0;
BEGIN
  FOR candidate IN
    SELECT id FROM public.articles
    WHERE status = 'draft' AND scheduled_at IS NOT NULL AND scheduled_at <= now()
    ORDER BY scheduled_at, id
    FOR UPDATE SKIP LOCKED
  LOOP
    -- A failed snapshot rolls back just this article, leaving it due for retry.
    BEGIN
      UPDATE public.articles
      SET status = 'published', published_at = now(), scheduled_at = NULL, updated_at = now()
      WHERE id = candidate.id AND status = 'draft' AND scheduled_at <= now()
      RETURNING * INTO article;
      IF NOT FOUND THEN CONTINUE; END IF;

      INSERT INTO public.article_revisions (article_id, revision_number, snapshot, change_note)
      SELECT article.id, coalesce(max(r.revision_number), 0) + 1,
             to_jsonb(article), 'Auto-published on schedule'
      FROM public.article_revisions r WHERE r.article_id = article.id;
      published_count := published_count + 1;
    EXCEPTION WHEN OTHERS THEN
      failed_count := failed_count + 1;
    END;
  END LOOP;
  RETURN jsonb_build_object('published', published_count, 'failed', failed_count);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.publish_scheduled_articles() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_scheduled_articles() TO service_role;

COMMIT;

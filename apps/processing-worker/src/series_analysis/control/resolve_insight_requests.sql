-- The publisher holds the title and job locks. Both fresh publication and reuse have
-- established the same authoritative current pointer by this point. Never derive the
-- artifact ID from the current attempt: on reuse the attempt did not create it.
WITH waiting AS MATERIALIZED (
    SELECT i.id, t.current_artifact_id
    FROM public.series_insight_requests i
    JOIN series_analysis_title_states t ON t.game_title_id = i.game_title_id
    WHERE i.game_title_id = (SELECT id FROM game_titles WHERE legacy_id = $1)
      AND i.status = 'waiting' AND i.input_revision <= $2
      AND (
          -- A manual operation waits for the title revision. OCR must also belong to
          -- this exact attempt, not a pending follow-up for the same title.
          i.analysis_request_id IS NULL OR EXISTS (
              SELECT 1 FROM series_analysis_job_requests r
              WHERE r.id = i.analysis_request_id AND r.game_title_id = i.game_title_id
                AND r.input_revision = i.input_revision AND r.trigger = 'match_mutation'
                AND r.status = 'assigned' AND r.legacy_assigned_attempt_id = $3
          )
      )
    ORDER BY i.id FOR UPDATE OF i
), resolved AS (
    UPDATE public.series_insight_requests i
    SET status = CASE WHEN $4 THEN 'ready' ELSE 'failed' END,
        artifact_id = CASE WHEN $4 THEN w.current_artifact_id END,
        reason_code = CASE WHEN NOT $4 THEN 'analysis_failed' END,
        updated_at = clock_timestamp()
    FROM waiting w
    WHERE i.id = w.id
    RETURNING i.id, i.game_title_id
)
INSERT INTO public.series_insight_events (id, game_title_id, request_id, code)
SELECT gen_random_uuid(), game_title_id, id,
       CASE WHEN $4 THEN 'analysis_ready' ELSE 'analysis_failed' END
FROM resolved

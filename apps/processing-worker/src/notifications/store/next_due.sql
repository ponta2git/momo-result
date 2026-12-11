WITH pending AS NOT MATERIALIZED (
    SELECT id, kind, next_attempt_at, payload FROM discord_notifications
    WHERE family = 'result' AND status = 'PENDING' AND purged_at IS NULL
      AND ((kind = 'ocr_completed' AND schema_version = 2)
        OR (kind = 'analysis_completed' AND schema_version = 1))
      AND NOT (id = ANY($1::text[]))
), oldest_due AS (
    SELECT kind, octet_length(payload::text) AS bytes FROM pending
    WHERE NOT $3 AND next_attempt_at <= clock_timestamp()
    ORDER BY next_attempt_at, id LIMIT 1
), blocked AS (
    SELECT kind FROM oldest_due WHERE bytes > $2
), running AS (
    SELECT kind FROM discord_notifications WHERE family = 'result' AND id = ANY($1::text[])
), due AS (
    (SELECT p.next_attempt_at AS at FROM pending p
     WHERE ($3 OR octet_length(p.payload::text) <= $2)
       AND NOT EXISTS (
           SELECT FROM blocked b WHERE p.kind = b.kind
              OR NOT EXISTS (SELECT FROM running WHERE kind = b.kind)
              OR EXISTS (SELECT FROM running WHERE kind <> b.kind)
       )
     ORDER BY p.next_attempt_at, p.id LIMIT 1)
    UNION ALL
    SELECT min(claim_expires_at) FROM discord_notifications
    WHERE family = 'result' AND status IN ('IN_FLIGHT', 'CANCELLED') AND claim_token IS NOT NULL
      AND ((kind = 'ocr_completed' AND schema_version = 2)
        OR (kind = 'analysis_completed' AND schema_version = 1))
      AND NOT (id = ANY($1::text[]))
)
SELECT ceil(extract(epoch FROM (min(at) - clock_timestamp())) * 1000)::bigint FROM due

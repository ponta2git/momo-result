WITH item AS (SELECT $5::text::jsonb AS p)
INSERT INTO discord_notifications(id, family, kind, dedupe_key, payload, payload_hash, schema_version)
SELECT $1, 'result', $2, $1, p, $3, $4 FROM item
WHERE p->>'settingsGeneration' ~ '^(0|[1-9][0-9]{0,18})$'
  AND p->>'occurredAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
  AND CASE WHEN $6::text IS NOT NULL THEN
          p->>'sourceJobId' = $6 || (p#>>'{data,submissionId}')
          AND p#>>'{data,submissionId}' = (p#>>'{data,submissionId}')::uuid::text
          AND p#>>'{data,matchDraftId}' ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
          AND octet_length(p#>>'{data,matchDraftId}') <= $7
      ELSE jsonb_typeof(p#>'{data,matches}') = 'array'
      END

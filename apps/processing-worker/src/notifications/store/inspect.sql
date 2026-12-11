SELECT n.status = 'FAILED' AND n.purged_at IS NULL
       AND ((n.kind = 'ocr_completed' AND n.schema_version = 2)
         OR (n.kind = 'analysis_completed' AND n.schema_version = 1)) AS eligible,
       jsonb_build_object(
           'notificationId', n.id, 'sourceJobId', r.source_job_id, 'kind', n.kind, 'status', n.status,
           'attemptCount', n.attempt_count, 'maxAttempts', n.max_attempts, 'retryCycle', n.retry_cycle,
           'nextAttemptAt', n.next_attempt_at, 'claimExpiresAt', n.claim_expires_at,
           'cancelReason', n.cancel_reason, 'lastError', n.last_error, 'purgedAt', n.purged_at,
           'partCount', n.part_count, 'rendererVersion', n.renderer_version,
           'parts', COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                   'partNo', p.part_no, 'status', p.status,
                   'attemptCount', p.attempt_count, 'deliveredMessageId', p.delivered_message_id
               ) ORDER BY p.part_no)
               FROM discord_notification_parts p WHERE p.notification_id = n.id
           ), '[]'::jsonb)
       ) AS state
FROM discord_notifications n
JOIN discord_notification_results r ON r.notification_id = n.id
WHERE n.family = 'result' AND n.id = $1

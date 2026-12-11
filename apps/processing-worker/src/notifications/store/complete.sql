WITH progress AS MATERIALIZED (
    SELECT NOT EXISTS (
        SELECT FROM discord_notification_parts
        WHERE notification_id = $1 AND status <> 'DELIVERED'
    ) AS done
)
UPDATE discord_notifications
SET status = CASE WHEN status <> 'CANCELLED' AND done THEN 'DELIVERED' ELSE status END,
    claim_token = CASE WHEN status <> 'CANCELLED' AND NOT done THEN claim_token END,
    claim_expires_at = CASE WHEN status <> 'CANCELLED' AND NOT done THEN claim_expires_at END,
    delivered_at = CASE WHEN status <> 'CANCELLED' AND done THEN clock_timestamp() ELSE delivered_at END,
    terminal_at = CASE WHEN status <> 'CANCELLED' AND done THEN clock_timestamp() ELSE terminal_at END,
    last_error = CASE WHEN status <> 'CANCELLED' AND done THEN NULL ELSE last_error END,
    updated_at = clock_timestamp()
FROM progress
WHERE id = $1 AND family = 'result' AND claim_token = $2 AND claim_expires_at > clock_timestamp()

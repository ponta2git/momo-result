SELECT CASE
    WHEN NOT s.enabled THEN 'setting_off'
    WHEN s.generation <> r.settings_generation THEN 'stale_generation'
    WHEN EXISTS (
        SELECT FROM discord_notification_targets t LEFT JOIN match_drafts d ON d.legacy_id=t.target_id
        WHERE t.notification_id=r.notification_id AND t.target_kind='match_draft'
          AND (d.id IS NULL OR d.status IN ('confirmed','cancelled') OR d.confirmed_match_id IS NOT NULL)
    ) THEN 'draft_unavailable'
    WHEN EXISTS (
        SELECT FROM discord_notification_targets t LEFT JOIN matches m ON m.legacy_id=t.target_id
        WHERE t.notification_id=r.notification_id AND t.target_kind='match' AND m.id IS NULL
    ) THEN 'match_deleted'
END
FROM discord_notification_results r JOIN discord_notification_settings s ON s.kind=r.kind
WHERE r.notification_id=$1

//! Publication rechecks unapplied generated point sources and explicitly accepted applications.

use momo_analysis_core::{
    achievements::{self, AchievementCurve, AchievementPayload},
    radar,
};
use tokio_postgres::Transaction;

use crate::series_analysis::{
    control::{ClaimedJob, ControlError, radar::PublicationState},
    input_repository::{self, InputRepositoryError},
    radar_prepare,
};

/// The caller already owns the job lease, title revision and desired-generation locks.
/// Returning false keeps invalidation in the same commit as the existing terminal-failure rollback.
pub(super) async fn validate(
    transaction: &Transaction<'_>,
    claim: &ClaimedJob,
    radar_state: &PublicationState,
) -> Result<bool, ControlError> {
    let active = if matches!(
        radar_state,
        PublicationState::Existing {
            has_active_operation: false
        }
    ) {
        None
    } else {
        transaction.query_opt(
            "SELECT c.legacy_id,(SELECT legacy_id FROM series_radar_previews WHERE id=o.preview_id) FROM series_radar_title_states s \
             JOIN series_radar_operations o ON o.id=s.active_operation_id \
             JOIN series_radar_candidates c ON c.id=o.candidate_id AND c.game_title_id=s.game_title_id \
             WHERE s.game_title_id=(SELECT id FROM game_titles WHERE legacy_id=$1) AND s.generation=$2 \
               AND s.desired_basis_id IS NOT DISTINCT FROM (SELECT id FROM series_radar_basis_identities WHERE legacy_id=$3) \
               AND s.current_basis_id IS DISTINCT FROM s.desired_basis_id \
               AND o.kind='apply' AND o.status IN ('pending','running')",
            &[&claim.game_title_id, &claim.radar_generation, &claim.radar_basis_id],
        )
        .await?
    };
    let has_candidates: bool = transaction.query_one(
        "SELECT EXISTS(SELECT 1 FROM series_radar_candidates WHERE game_title_id=(SELECT id FROM game_titles WHERE legacy_id=$1) AND origin_kind='generated' AND status IN ('ready','unavailable','failed') AND result->'achievementGeneration'->'source' IS NOT NULL)",
        &[&claim.game_title_id],
    ).await?.try_get(0)?;
    if active.is_none() && !has_candidates {
        return Ok(true);
    }
    // Both freshness decisions use one locked input and one achievement calculation.
    let current = input_repository::load_in_transaction(
        transaction,
        &claim.game_title_id,
        claim.input_revision,
    )
    .await
    .map_err(current_input_error)?;
    let achievements = achievements::calculate(
        current.game_title_id(),
        current.achievements(),
        current.player_matches(),
        AchievementCurve::default(),
    );
    if has_candidates {
        invalidate_changed_generation_sources(transaction, claim, &achievements).await?;
    }
    let Some(active) = active else {
        // Already applied criteria stay frozen even if one of their historic records is corrected.
        return Ok(true);
    };
    let candidate_id: String = active.try_get(0)?;
    let (basis, saved_source) = radar_prepare::load_basis(
        transaction,
        claim.radar_basis_id.as_deref(),
        &claim.game_title_id,
    )
    .await
    .map_err(saved_basis_error)?;
    let manual = basis.as_ref().is_some_and(|basis| basis.manual.is_some());
    let preview = preview_source(transaction, claim, &candidate_id, active.try_get(1)?).await?;
    let source = if manual {
        &preview
    } else {
        saved_source.as_ref().ok_or(ControlError::InvalidMetadata)?
    };
    let mut current_snapshot =
        radar::snapshot(&current).map_err(|_invalid| ControlError::AuthoritativeInputContract)?;
    current_snapshot.achievements = Some(Box::new(achievements));
    let statistics_current = source
        .is_current_in(&current_snapshot)
        .map_err(|_invalid| ControlError::AuthoritativeInputContract)?;
    let valid = statistics_current && preview.achievements == current_snapshot.achievements;
    if !valid {
        let status = if manual || statistics_current {
            "ready"
        } else {
            "invalid"
        };
        let reason = if manual || statistics_current {
            "evaluation_changed"
        } else {
            "source_changed"
        };
        transaction.execute(
            "UPDATE series_radar_candidates SET status=$3,safe_failure_code=$4,updated_at=clock_timestamp() \
             WHERE legacy_id=$1 AND game_title_id=(SELECT id FROM game_titles WHERE legacy_id=$2)",
            &[&candidate_id, &claim.game_title_id,&status,&reason],
        ).await?;
        transaction
            .execute(
                "UPDATE series_radar_previews SET status='stale',updated_at=clock_timestamp() \
             WHERE candidate_id=(SELECT id FROM series_radar_candidates WHERE legacy_id=$1) AND status IN ('pending','ready')",
                &[&candidate_id],
            )
            .await?;
    }
    Ok(valid)
}

/// Only newly generated, unapplied candidates bind achievement point facts. Legacy and applied
/// criteria remain immutable; manual drafts keep their entered thresholds.
async fn invalidate_changed_generation_sources(
    transaction: &Transaction<'_>,
    claim: &ClaimedJob,
    achievements: &AchievementPayload,
) -> Result<(), ControlError> {
    let source = radar::AchievementGenerationSource::from_payload(achievements)
        .map_err(|_invalid| ControlError::AuthoritativeInputContract)?;
    let value = serde_json::to_value(source).map_err(|_invalid| ControlError::InvalidMetadata)?;
    transaction.execute(
        "WITH changed AS (UPDATE series_radar_candidates SET status='invalid',safe_failure_code='source_changed',updated_at=clock_timestamp() WHERE game_title_id=(SELECT id FROM game_titles WHERE legacy_id=$1) AND origin_kind='generated' AND status IN ('ready','unavailable','failed') AND result->'achievementGeneration'->'source' IS NOT NULL AND result->'achievementGeneration'->'source' IS DISTINCT FROM $2::jsonb RETURNING id) UPDATE series_radar_previews SET status='stale',updated_at=clock_timestamp() WHERE candidate_id IN (SELECT id FROM changed) AND status IN ('pending','ready')",
        &[&claim.game_title_id, &value],
    ).await?;
    Ok(())
}

async fn preview_source(
    transaction: &Transaction<'_>,
    claim: &ClaimedJob,
    candidate_id: &str,
    preview_id: Option<String>,
) -> Result<radar::RadarSourceSnapshot, ControlError> {
    let row = transaction
        .query_opt(
            "SELECT evaluation_snapshot, input_checksum FROM series_radar_previews
             WHERE legacy_id = $1
               AND candidate_id = (SELECT id FROM series_radar_candidates WHERE legacy_id = $2)
               AND game_title_id = (SELECT id FROM game_titles WHERE legacy_id = $3)
               AND octet_length(evaluation_snapshot::text) <= $4",
            &[
                &preview_id,
                &candidate_id,
                &claim.game_title_id,
                &radar_prepare::MAX_STORED_PAYLOAD_BYTES,
            ],
        )
        .await?
        .ok_or(ControlError::InvalidMetadata)?;
    let value: serde_json::Value = row.try_get(0)?;
    let source: radar::RadarSourceSnapshot =
        serde_json::from_value(value).map_err(|_invalid| ControlError::InvalidMetadata)?;
    source
        .normalized_for_validation(0)
        .map_err(|_invalid| ControlError::InvalidMetadata)?;
    if source.matches.is_empty()
        || source.game_title_id != claim.game_title_id
        || source
            .summary()
            .map_err(|_invalid| ControlError::InvalidMetadata)?
            .source_checksum
            != row.try_get::<_, String>(1)?
    {
        return Err(ControlError::InvalidMetadata);
    }
    Ok(source)
}

fn saved_basis_error(error: InputRepositoryError) -> ControlError {
    match error {
        InputRepositoryError::Postgres(error) => ControlError::Postgres(error),
        InputRepositoryError::TitleNotFound
        | InputRepositoryError::Superseded
        | InputRepositoryError::InputContract(_) => ControlError::InvalidMetadata,
    }
}

fn current_input_error(error: InputRepositoryError) -> ControlError {
    match error {
        InputRepositoryError::Postgres(error) => ControlError::Postgres(error),
        InputRepositoryError::TitleNotFound
        | InputRepositoryError::Superseded
        | InputRepositoryError::InputContract(_) => ControlError::AuthoritativeInputContract,
    }
}

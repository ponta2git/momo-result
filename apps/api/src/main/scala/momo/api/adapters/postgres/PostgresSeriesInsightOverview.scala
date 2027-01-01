package momo.api.adapters.postgres

import java.util.UUID

import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresInsightSchema.ConfigKey
import momo.api.contracts.seriesanalysis.SeriesAnalysisArtifactContract
import momo.api.domain.SeriesAnalysisScope
import momo.api.domain.SeriesInsight.*
import momo.api.util.Sha256

private[postgres] object PostgresSeriesInsightOverview:
  // A ceiling for confirmation only. The dispatcher must independently price the actual inputs.
  private val MaxTargetMicros = 140000L
  private val DefaultLimitMicros = 20000000L

  final case class Snapshot(revision: Long, artifact: Option[UUID], overview: Overview)
  private final case class Source(
      revision: Long,
      published: Option[UUID],
      updating: Boolean,
      targets: Int,
      supportedMaps: Boolean,
  ):
    val artifact: Option[UUID] = published.filter(_ => supportedMaps && !updating)
    val status: String =
      if !supportedMaps then "unavailable"
      else if updating then "updating"
      else if artifact.isDefined then "current"
      else "unavailable"

  private final case class Activity(
      reusable: Int,
      inProgress: Int,
      unknown: Int,
      blockingUnknown: Int,
      pending: Int,
      rebuilding: Boolean,
      latest: Option[String],
      lastRebuild: Option[UUID],
  )

  def controls(title: UUID): ConnectionIO[(Controls, String)] =
    sql"""
      SELECT extract(epoch FROM changed_at)::text, ocr_enabled, manual_enabled,
             enabled, reading_enabled, config_key
      FROM series_insight_controls WHERE game_title_id = $title
    """.query[(Controls, String)].option.map {
      case Some((flags, key)) => (PostgresInsightSchema.versioned(flags), key)
      case None => (disabled, ConfigKey)
    }

  private def budget: ConnectionIO[Budget] =
    sql"""
      SELECT to_char(m.month,'YYYY-MM'), coalesce(b.limit_micros,$DefaultLimitMicros),
        coalesce(b.reserved_micros,0), coalesce(b.spent_micros,0),
        coalesce(b.limit_micros - b.reserved_micros - b.spent_micros,$DefaultLimitMicros)
      FROM (SELECT date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo')::date AS month) m
      LEFT JOIN series_insight_budgets b USING (month)
    """.query[Budget].unique

  def preview(title: UUID, scope: SeriesAnalysisScope)(using ids: PostgresIdentities)
      : ConnectionIO[ReservationEstimate] =
    sql"""
      SELECT ${countTargets(title, fr"UNION ALL SELECT s.id, m.id")},
        ${PostgresMatchInsightReservation.pending(fr"c.game_title_id")},
        -- A stopped batch may still own reservations until recovery. Check the
        -- single active batch once, including any delivery already in flight.
        EXISTS (SELECT 1 FROM series_insight_batches b
          WHERE b.game_title_id = $title AND b.status IN ('preparing','running')
            AND (b.status = 'preparing' OR (
              SELECT bool_or(a.status = 'sending') OR
                (bool_or(a.status IN ('queued','leased')) AND NOT bool_or(a.status IN ('unknown','settled')))
              FROM series_insight_attempts a WHERE a.batch_id = b.id
            )))
      FROM season_masters s JOIN map_masters m ON m.game_title_id = s.game_title_id
      JOIN series_insight_controls c ON c.game_title_id = s.game_title_id
      WHERE s.game_title_id = $title AND c.ocr_enabled AND c.config_key = $ConfigKey
        AND ${PostgresInsightMaps.region(fr"m.name")} IS NOT NULL
        AND ${PostgresInsightMaps.supportsMatches(fr"$title")}
        AND s.id = ${ids.lookup(Entity.SeasonMasters, scope.seasonMasterId.map(_.value))}
        AND m.id = ${ids.lookup(Entity.MapMasters, scope.mapMasterId.map(_.value))}
    """.query[(Int, Boolean, Boolean)].option.map {
      case Some((n, pending, generating)) =>
        ReservationEstimate(true, n, MaxTargetMicros * n, pending, generating)
      case None => ReservationEstimate.unavailable
    }

  // A preview includes the unconfirmed pair. A pending recalculation uses the committed matches.
  private def countTargets(title: UUID, extra: Fragment): Fragment =
    fr"""(SELECT (4 * count(*))::int FROM (
      SELECT 1 FROM (
        SELECT season_master_id, map_master_id FROM matches WHERE game_title_id = $title
        $extra
      ) included
      GROUP BY GROUPING SETS ((),(season_master_id),(map_master_id),(season_master_id,map_master_id))
      HAVING count(*) > 0
    ) scopes)"""

  // Reuse the same validated non-empty scope index as the Worker for a current publication.
  private def source(title: UUID, supported: Boolean): ConnectionIO[Source] =
    sql"""
      WITH source AS (
        SELECT coalesce(s.input_revision,0) AS revision,
          CASE WHEN a.status = 'published' AND a.input_revision = s.input_revision
            AND a.algorithm_version = s.algorithm_version
            AND a.algorithm_version = (SELECT algorithm_version FROM series_analysis_release_state WHERE singleton_key = 'current')
            AND a.artifact_schema_version = s.artifact_schema_version
            AND a.validation_contract_id = s.validation_contract_id
            AND a.artifact_schema_version = ${SeriesAnalysisArtifactContract.ArtifactSchemaVersion}
            AND a.validation_contract_id = ${SeriesAnalysisArtifactContract.ValidationContractId}
            AND a.radar_generation = coalesce(r.generation, 0)
            AND a.radar_basis_id IS NOT DISTINCT FROM b.legacy_id
            AND a.match_context_chunk_count BETWEEN 0 AND 100000
            AND cardinality(a.scope_keys) <= a.match_context_chunk_count
            AND (cardinality(a.scope_keys) = 0) = (a.match_context_chunk_count = 0)
            AND a.aggregate_chunk_count = greatest(1, cardinality(a.scope_keys))
            AND a.review_chunk_count = a.aggregate_chunk_count
            THEN s.current_artifact_id END AS published,
          coalesce(s.pending_work, false) OR EXISTS (
            SELECT 1 FROM series_analysis_jobs j WHERE j.game_title_id = $title
              AND j.work_kind = 'analysis' AND j.status IN ('queued','running')
          ) AS updating,
          a.scope_keys
        FROM (VALUES ($title)) AS t(id)
        LEFT JOIN series_analysis_title_states s ON s.game_title_id = t.id
        LEFT JOIN series_analysis_artifact_identities i ON i.id = s.current_artifact_id AND i.game_title_id = t.id
        LEFT JOIN series_analysis_artifacts a ON a.id = i.legacy_id AND a.game_title_id = i.legacy_game_title_id
        LEFT JOIN series_radar_title_states r ON r.game_title_id = t.id
        LEFT JOIN series_radar_basis_identities b ON b.id = r.desired_basis_id
      )
      SELECT revision, published, updating,
        CASE WHEN published IS NOT NULL AND NOT updating THEN 4 * cardinality(scope_keys)
          ELSE ${countTargets(title, Fragment.empty)} END,
        CASE WHEN NOT $supported THEN true
          WHEN published IS NOT NULL AND NOT updating THEN ${PostgresInsightMaps.supportsPublication(
        title,
        fr"source.scope_keys"
      )}
          ELSE ${PostgresInsightMaps.supportsMatches(fr"$title")} END
      FROM source
    """.query[Source].unique

  private def activity(
      title: UUID,
      artifact: Option[UUID],
      config: Option[String]
  ): ConnectionIO[Activity] =
    // A rebuild can change the prompt without changing the public format. Keep the
    // old reading visible after a failure, but quote the new input for that target.
    // Only the worker can verify a binding before its first recorded attempt.
    sql"""
      WITH latest AS (
        SELECT DISTINCT ON (a.scope_key, a.member_id)
          a.scope_key, a.member_id, a.binding, a.status, a.batch_id, b.mode, b.status AS batch_status
        FROM series_insight_batches b JOIN series_insight_attempts a ON a.batch_id = b.id
        WHERE b.game_title_id = $title AND b.artifact_id = $artifact AND b.config_key = $config
        ORDER BY a.scope_key, a.member_id, (b.status = 'running') DESC, b.created_at DESC, b.id DESC
      ), reusable AS (
        SELECT t.scope_key, t.member_id
        FROM latest t JOIN series_insight_readings r USING (scope_key, member_id)
        JOIN series_insight_attempts a ON a.id = r.attempt_id
        JOIN series_insight_batches b ON b.id = a.batch_id
        WHERE r.artifact_id = $artifact AND a.status = 'succeeded'
          AND b.config_key = $config AND a.binding = t.binding
      ), pending AS (
        -- Ready work remains attached to the current publication during recalculation.
        -- Once the pointer changes, intake need not wait for the worker's retirement scan.
        SELECT id, operation FROM ${PostgresInsightRequests.eligible} q
        WHERE q.game_title_id = $title AND (q.status = 'waiting' OR q.artifact_id = (
          SELECT current_artifact_id FROM series_analysis_title_states WHERE game_title_id = $title
        ))
      )
      SELECT
        (SELECT count(*)::int FROM reusable),
        (SELECT count(*)::int FROM latest t
          WHERE t.status IN ('queued','leased','sending') AND t.mode = 'fill' AND t.batch_status = 'running'
            -- Recovery cancels the rest of an interrupted batch even after settlement.
            AND (t.status = 'sending' OR t.batch_id NOT IN (
              SELECT batch_id FROM latest WHERE status IN ('unknown','settled')
            ))
            AND NOT EXISTS (SELECT 1 FROM reusable r
              WHERE (r.scope_key, r.member_id) = (t.scope_key, t.member_id))),
        (SELECT count(*)::int FROM series_insight_attempts
          WHERE game_title_id = $title AND status = 'unknown'),
        (SELECT count(*)::int FROM series_insight_attempts WHERE artifact_id = $artifact AND status = 'unknown'),
        count(*)::int,
        count(*) FILTER (WHERE operation = 'rebuild') > 0
          OR EXISTS (SELECT 1 FROM series_insight_batches WHERE game_title_id = $title
            AND mode = 'rebuild' AND status IN ('preparing','running')),
        -- Show the operation doing the work, not an intake record it already covers.
        (SELECT status FROM series_insight_requests WHERE game_title_id = $title
          AND (status NOT IN ('waiting','ready') OR id IN (SELECT id FROM pending))
          AND NOT (status = 'cancelled' AND (
            (operation = 'ocr' AND reason_code = 'covered_by_rebuild') OR
            (operation = 'fill' AND reason_code = 'covered_by_fill')))
          ORDER BY created_at DESC, id DESC LIMIT 1),
        (SELECT id FROM series_insight_requests WHERE game_title_id = $title
          AND operation = 'rebuild' ORDER BY created_at DESC, id DESC LIMIT 1)
      FROM pending
    """.query[Activity].unique

  // On rollover the new month's balance covers only unsent work. A refusal before admission
  // has no attempts at all, so its required amount stays the full immutable batch quote.
  private def batch(title: UUID): ConnectionIO[Option[Batch]] =
    sql"""
      SELECT b.status, b.target_count,
        coalesce((sum(a.max_micros) FILTER (
          WHERE b.status = 'insufficient' AND a.status = 'cancelled'
        ))::bigint, b.required_micros),
        b.available_micros,
        count(*) FILTER (WHERE a.status = 'succeeded')::int,
        count(*) FILTER (WHERE a.status IN ('failed','settled'))::int,
        count(*) FILTER (WHERE a.status IN ('queued','leased','sending'))::int,
        count(*) FILTER (WHERE a.status = 'cancelled')::int,
        count(*) FILTER (WHERE a.status = 'unknown')::int
      FROM series_insight_batches b LEFT JOIN series_insight_attempts a ON a.batch_id = b.id
      WHERE b.id = (SELECT id FROM series_insight_batches WHERE game_title_id = $title
        ORDER BY (status IN ('running','preparing')) DESC, created_at DESC, id DESC LIMIT 1)
      GROUP BY b.id
    """.query[Batch].option

  def read(title: UUID, supported: Boolean): ConnectionIO[Snapshot] =
    for
      settings <- controls(title)
      (flags, key) = settings
      state <- source(title, supported)
      work <- activity(title, state.artifact, Option.when(key == ConfigKey)(key))
      last <- batch(title)
      funds <- budget
    yield
      def estimate(mode: String, count: Int): Estimate =
        val cost = count * MaxTargetMicros
        val quote = Sha256.hexUtf8(List(
          title.toString,
          state.revision.toString,
          state.status,
          state.artifact.toString,
          key,
          flags.version.toString,
          funds.month,
          mode,
          count.toString,
          cost.toString,
          work.lastRebuild.toString
        ).mkString("|"))
        Estimate(quote, count, cost, (cost - funds.availableMicros).max(0L))
      val reusable = work.reusable.min(state.targets)
      val inProgress = work.inProgress.min(state.targets - reusable)
      Snapshot(
        state.revision,
        state.artifact,
        Overview(
          flags,
          supported && PostgresInsightSchema.configurable(key, flags),
          state.targets,
          reusable,
          inProgress,
          estimate("fill", state.targets - reusable - inProgress),
          estimate("rebuild", state.targets),
          funds,
          work.pending,
          work.unknown,
          work.blockingUnknown,
          state.status,
          work.latest,
          last,
          work.rebuilding,
          Option.when(supported && PostgresInsightSchema.upgradeAvailable(key, flags))(true)
        )
      )

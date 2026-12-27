package momo.api.adapters.postgres

import java.util.UUID

import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.domain.SeriesAnalysisScope
import momo.api.domain.SeriesInsight.*
import momo.api.util.Sha256

private[postgres] object PostgresSeriesInsightOverview:
  // A ceiling for confirmation only. The dispatcher must independently price the actual inputs.
  private val MaxTargetMicros = 140000L
  private val DefaultLimitMicros = 20000000L
  val ConfigKey = "review-insight-v2"

  final case class Snapshot(revision: Long, artifact: Option[UUID], overview: Overview)
  private final case class Source(
      revision: Long,
      published: Option[UUID],
      updating: Boolean,
      targets: Int,
  ):
    val artifact: Option[UUID] = published.filterNot(_ => updating)
    val status: String =
      if updating then "updating" else if artifact.isDefined then "current" else "unavailable"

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
    """.query[(Controls, String)].option.map(_.getOrElse((disabled, ConfigKey)))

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
      SELECT s.id, m.id FROM season_masters s JOIN map_masters m ON m.game_title_id = s.game_title_id
      JOIN series_insight_controls c ON c.game_title_id = s.game_title_id AND c.ocr_enabled
      WHERE s.game_title_id = $title
        AND s.id = ${ids.lookup(Entity.SeasonMasters, scope.seasonMasterId.map(_.value))}
        AND m.id = ${ids.lookup(Entity.MapMasters, scope.mapMasterId.map(_.value))}
    """.query[(UUID, UUID)].option.flatMap {
      case Some((season, mapId)) =>
        source(title, fr"UNION ALL SELECT $season, $mapId").map(s =>
          ReservationEstimate(true, s.targets, MaxTargetMicros * s.targets)
        )
      case None => ReservationEstimate(false, 0, 0L).pure[ConnectionIO]
    }

  // The four players share each nonempty scope. Never synthesize missing season/map pairs.
  private def source(title: UUID, extra: Fragment): ConnectionIO[Source] =
    sql"""
      SELECT coalesce(s.input_revision,0),
        CASE WHEN a.status = 'published' AND a.input_revision = s.input_revision
          AND a.algorithm_version = s.algorithm_version
          AND a.artifact_schema_version = s.artifact_schema_version
          AND a.validation_contract_id IS NOT DISTINCT FROM s.validation_contract_id
          THEN s.current_artifact_id END,
        coalesce(s.pending_work, false) OR EXISTS (
          SELECT 1 FROM series_analysis_jobs j WHERE j.game_title_id = $title
            AND j.work_kind = 'analysis' AND j.status IN ('queued','running')
        ),
        m.targets
      FROM (
        SELECT (4 * count(*))::int AS targets FROM (
          SELECT 1 FROM (
            SELECT season_master_id, map_master_id FROM matches WHERE game_title_id = $title
            $extra
          ) included
          GROUP BY GROUPING SETS ((),(season_master_id),(map_master_id),(season_master_id,map_master_id))
          HAVING count(*) > 0
        ) scopes
      ) m
      LEFT JOIN series_analysis_title_states s ON s.game_title_id = $title
      LEFT JOIN series_analysis_artifact_identities i ON i.id = s.current_artifact_id AND i.game_title_id = $title
      LEFT JOIN series_analysis_artifacts a ON a.id = i.legacy_id
    """.query[Source].unique

  private def activity(
      title: UUID,
      artifact: Option[UUID],
      config: String
  ): ConnectionIO[Activity] =
    sql"""
      SELECT
        (SELECT count(*)::int FROM series_insight_readings r
          JOIN series_insight_attempts a ON a.id = r.attempt_id
          JOIN series_insight_batches b ON b.id = a.batch_id
          WHERE r.artifact_id = $artifact AND a.status = 'succeeded' AND b.config_key = $config),
        (SELECT count(*)::int FROM series_insight_attempts a
          JOIN series_insight_batches b ON b.id = a.batch_id
          WHERE a.artifact_id = $artifact AND a.status IN ('queued','leased','sending')
            AND b.mode = 'fill' AND b.config_key = $config
            AND NOT EXISTS (SELECT 1 FROM series_insight_readings r
              JOIN series_insight_attempts old ON old.id = r.attempt_id
              JOIN series_insight_batches done ON done.id = old.batch_id
              WHERE (r.artifact_id,r.scope_key,r.member_id) = (a.artifact_id,a.scope_key,a.member_id)
                AND done.config_key = $config AND old.status = 'succeeded')),
        (SELECT count(*)::int FROM series_insight_attempts
          WHERE game_title_id = $title AND status = 'unknown'),
        (SELECT count(*)::int FROM series_insight_attempts WHERE artifact_id = $artifact AND status = 'unknown'),
        count(*)::int,
        count(*) FILTER (WHERE operation = 'rebuild') > 0
          OR EXISTS (SELECT 1 FROM series_insight_batches WHERE game_title_id = $title
            AND mode = 'rebuild' AND status IN ('preparing','running')),
        -- A rebuild can satisfy a later OCR reservation. Show the operation doing the work.
        (SELECT status FROM series_insight_requests WHERE game_title_id = $title
          AND NOT (operation = 'ocr' AND status = 'cancelled' AND reason_code = 'covered_by_rebuild')
          ORDER BY created_at DESC, id DESC LIMIT 1),
        (SELECT id FROM series_insight_requests WHERE game_title_id = $title
          AND operation = 'rebuild' ORDER BY created_at DESC, id DESC LIMIT 1)
      FROM series_insight_requests WHERE game_title_id = $title AND status IN ('waiting','ready')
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
      state <- source(title, Fragment.empty)
      work <- activity(title, state.artifact, key)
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
          supported,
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
          work.rebuilding
        )
      )

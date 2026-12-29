package momo.api.adapters.postgres

import java.time.Instant

import cats.syntax.all.*
import io.circe.Json
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.PostgresInsightSchema.ConfigKey
import momo.api.adapters.postgres.PostgresSeriesAnalysisReviewProjection.{
  Previous,
  Publication,
  Reading
}
import momo.api.config.SeriesAnalysisReadConfig
import momo.api.contracts.seriesanalysis.SeriesAnalysisArtifactContract
import momo.api.domain.{SeriesAnalysisArtifactRef, SeriesAnalysisScope, SeriesReviewStatus}
import momo.api.util.Sha256

/**
 * Resolve the requested scope from the title's own pointers. No caller-supplied old ID,
 * provider payload, cost, account or generation identifiers cross the public boundary.
 */
private[postgres] object PostgresSeriesInsightReadings:
  import SeriesReviewStatus.*

  // Same bounds as the worker's analysis input (100,000 player rows per scope).
  private val Players = 4
  private val MaxMatches = 100000 / Players

  private final case class Body(attempt: String, bytes: Array[Byte])
  private final case class Player(
      member: String,
      waiting: Boolean,
      queued: Boolean,
      rejected: Boolean,
      batch: Option[String],
      attempt: Option[String],
      current: Option[Body],
      previous: Option[Body],
  ):
    def status: SeriesReviewStatus =
      if current.isDefined then Ready
      else if queued then Generating
      else if rejected then Failed
      else
        batch match
          // At rollover only the unsent targets are cancelled for lack of funds.
          // A failure that happened before rollover has its own outcome.
          case Some("insufficient") if attempt.forall(_ == "cancelled") => BudgetShortfall
          case Some("preparing") => Generating
          case Some("running") if attempt.exists(Set("queued", "leased", "sending")) => Generating
          case Some(_) => Failed
          case None if waiting => Reserved
          case None => NotGenerated

    def needsPrevious: Boolean = previous.isDefined &&
      (status == Generating || status == Failed || status == BudgetShortfall)

  private final case class Prior(
      ref: SeriesAnalysisArtifactRef,
      contract: String,
      revisions: Map[String, Long]
  )

  final class Snapshot private[PostgresSeriesInsightReadings] (
      players: List[Player],
      revisions: Map[String, Long],
      prior: Option[Prior],
  ):
    def memberIds: List[String] = players.map(_.member)

    def publications(
        chunk: DecodedSeriesAnalysisChunk,
        decode: Array[Byte] => Option[Json]
    ): Map[String, Publication] =
      players.map { player =>
        def read(body: Body, artifact: SeriesAnalysisArtifactRef, count: Int): Option[Reading] =
          decode(body.bytes).map(json =>
            Reading(
              Sha256.hexUtf8(body.attempt),
              artifact,
              chunk.scope,
              player.member,
              count,
              ConfigKey,
              json
            )
          )
        val previous =
          for
            old <- prior if player.needsPrevious
            raw <- player.previous
            answer <- read(raw, old.ref, old.revisions.size)
          yield Previous(old.ref.artifactId, old.contract, old.revisions, answer)
        player.member -> Publication(
          chunk.artifact.artifactId,
          ConfigKey,
          player.status,
          true,
          player.current.flatMap(read(_, chunk.artifact, revisions.size)),
          revisions,
          previous
        )
      }.toMap

  def load(
      row: SeriesAnalysisStoredChunk,
      scope: SeriesAnalysisScope,
      config: SeriesAnalysisReadConfig
  )
      : ConnectionIO[Option[Snapshot]] =
    val remaining = config.maxEncodedBytes.min(config.maxDecodedBytes) -
      row.encodedBytes.getOrElse(0)
    val maxBytes = remaining.min(config.maxResponseBytes) / Players
    PostgresInsightSchema.available.flatMap {
      case false => none[Snapshot].pure[ConnectionIO]
      case true =>
        players(row.artifact, scope, maxBytes).flatMap { rows =>
          if rows.size != Players then none[Snapshot].pure[ConnectionIO]
          else
            val needsOld = rows.exists(_.needsPrevious)
            for
              current <- if needsOld || rows.exists(_.current.isDefined) then
                sources(row.artifactId, scope, row.artifactGameTitleId.value)
              else Map.empty[String, Long].pure[ConnectionIO]
              old <- if needsOld && current.nonEmpty then previous(row.artifact, scope)
              else none[Prior].pure[ConnectionIO]
            yield Some(new Snapshot(rows, current, old))
        }
    }

  private def players(
      artifact: SeriesAnalysisArtifactRef,
      scope: SeriesAnalysisScope,
      maxBytes: Long
  )
      : ConnectionIO[List[Player]] =
    // A saved success takes precedence over a rebuild. Fetch at most one answer per member.
    def reading(pointer: Fragment): Fragment = fr"""
      SELECT r.attempt_id::text AS attempt,
        CASE WHEN octet_length(r.reading::text) <= $maxBytes
          THEN convert_to(r.reading::text,'UTF8') ELSE ''::bytea END AS payload
      FROM series_insight_readings r
      JOIN series_insight_attempts origin ON origin.id = r.attempt_id AND origin.status = 'succeeded'
      JOIN series_insight_batches source ON source.id = origin.batch_id AND source.config_key = $ConfigKey
      WHERE (r.game_title_id, r.artifact_id, r.scope_key, r.member_id) =
        (s.game_title_id, $pointer, ${scope.key}, m.id)
    """
    sql"""
      SELECT m.legacy_id,
        EXISTS (SELECT 1 FROM series_insight_requests q WHERE q.game_title_id = s.game_title_id
          AND q.status = 'waiting'),
        EXISTS (SELECT 1 FROM series_insight_requests q WHERE q.game_title_id = s.game_title_id
          AND q.status = 'ready' AND q.artifact_id = s.current_artifact_id),
        -- Pre-batch failures have no configuration key. Ignore failures before
        -- the last generator change, without discarding them on ordinary pauses.
        EXISTS (SELECT 1 FROM series_insight_requests q WHERE q.game_title_id = s.game_title_id
          AND q.artifact_id = s.current_artifact_id AND q.status IN ('failed','reconfirm')
          AND NOT EXISTS (SELECT 1 FROM series_insight_events e WHERE e.game_title_id = q.game_title_id
            AND e.code = 'configuration_changed' AND e.request_id IS NULL AND e.occurred_at >= q.updated_at)
          AND (b.id IS NULL OR (b.finished_at IS NOT NULL AND q.updated_at > b.finished_at))),
        b.status, a.status, now_read.attempt, now_read.payload, old_read.attempt, old_read.payload
      FROM series_analysis_artifact_identities i
      JOIN series_analysis_title_states s ON (s.current_artifact_id,s.game_title_id) = (i.id,i.game_title_id)
      JOIN series_insight_controls c ON c.game_title_id = i.game_title_id
        AND c.reading_enabled AND c.config_key = $ConfigKey
      JOIN series_analysis_outlook_reference_artifacts ref ON ref.artifact_id = i.legacy_id
        AND ref.scope_key = 'overall'
      JOIN members m ON m.legacy_id = ref.member_id
      LEFT JOIN LATERAL (
        SELECT id, status, finished_at FROM series_insight_batches
        WHERE game_title_id = s.game_title_id AND artifact_id = s.current_artifact_id
          AND config_key = $ConfigKey
        ORDER BY (status IN ('running','preparing')) DESC, created_at DESC, id DESC LIMIT 1
      ) b ON true
      LEFT JOIN series_insight_attempts a ON a.batch_id = b.id AND a.scope_key = ${scope.key}
        AND a.member_id = m.id
      LEFT JOIN LATERAL (${reading(fr"s.current_artifact_id")}) now_read ON true
      LEFT JOIN LATERAL (${reading(fr"s.previous_artifact_id")}) old_read
        ON now_read.attempt IS NULL
      WHERE i.legacy_id = ${artifact.artifactId} AND i.legacy_game_title_id = ${artifact.gameTitleId.value}
      LIMIT 5
    """.query[Player].to[List]

  // Only identifiers and revisions are needed here. In particular, do not load a whole
  // scope of match payloads merely to verify a single uncited correction.
  private def sources(
      id: String,
      scope: SeriesAnalysisScope,
      title: String
  ): ConnectionIO[Map[String, Long]] =
    sql"""
      SELECT c.match_id, c.source_match_revision, a.item_count
      FROM series_analysis_scope_aggregate_artifacts a
      JOIN series_analysis_match_context_artifacts c USING (artifact_id,scope_key)
      JOIN matches m ON m.legacy_id = c.match_id AND m.analysis_revision = c.source_match_revision
      JOIN game_titles g ON g.id = m.game_title_id AND g.legacy_id = $title
      WHERE a.artifact_id = $id AND a.scope_key = ${scope.key} AND a.scope_kind = ${scope.kind}
        AND a.season_master_id IS NOT DISTINCT FROM ${scope.seasonMasterId.map(_.value)}
        AND a.map_master_id IS NOT DISTINCT FROM ${scope.mapMasterId.map(_.value)}
        AND a.item_count BETWEEN 4 AND ${MaxMatches * Players}
        AND char_length(c.match_id) <= ${SeriesAnalysisArtifactContract.OpaqueIdCodePoints}
      LIMIT ${MaxMatches + 1}
    """.query[(String, Long, Int)].to[List].map { rows =>
      if rows.headOption.exists(_._3 == rows.length * Players) then
        rows.iterator.map((id, revision, _) => id -> revision).toMap
      else Map.empty
    }

  private def previous(
      current: SeriesAnalysisArtifactRef,
      scope: SeriesAnalysisScope
  ): ConnectionIO[Option[Prior]] =
    sql"""
      SELECT a.id, a.input_revision, a.artifact_schema_version, a.published_at, rb.created_at,
        a.radar_applied_at, a.validation_contract_id
      FROM series_analysis_artifact_identities i
      JOIN series_analysis_title_states s ON s.current_artifact_id = i.id AND s.game_title_id = i.game_title_id
      JOIN series_analysis_artifact_identities p ON p.id = s.previous_artifact_id AND p.game_title_id = s.game_title_id
      JOIN series_analysis_artifacts a ON a.id = p.legacy_id AND a.game_title_id = i.legacy_game_title_id
      JOIN series_analysis_scope_aggregate_artifacts before_all ON before_all.artifact_id = a.id
        AND before_all.scope_key = 'overall'
      JOIN series_analysis_scope_aggregate_artifacts after_all ON after_all.artifact_id = i.legacy_id
        AND after_all.scope_key = 'overall'
      LEFT JOIN series_radar_bases rb ON rb.id = a.radar_basis_id AND rb.game_title_id = a.game_title_id
      WHERE i.legacy_id = ${current.artifactId} AND a.status = 'published'
        AND a.input_revision < ${current.inputRevision} AND a.algorithm_version = ${current.algorithmVersion}
        AND a.validation_contract_id IS NOT NULL AND ${scope.key} = ANY(a.scope_keys)
        -- Revisions advance per title, including changes to achievements. Count additions
        -- across all scopes, so an extra game on another map does not invalidate this one.
        AND after_all.item_count - before_all.item_count =
          (${current.inputRevision} - a.input_revision) * $Players
        AND NOT EXISTS (
          SELECT 1 FROM series_analysis_match_context_artifacts n
          LEFT JOIN series_analysis_match_context_artifacts o
            ON o.artifact_id = a.id AND o.scope_key = n.scope_key AND o.match_id = n.match_id
          WHERE n.artifact_id = i.legacy_id AND n.scope_key = 'overall'
            AND n.source_match_revision <> coalesce(o.source_match_revision, 0)
        )
    """.query[(
        String,
        Long,
        Int,
        Instant,
        Option[Instant],
        Option[Instant],
        String
    )].option.flatMap(
      _.traverse { (id, revision, schema, published, basis, applied, contract) =>
        val ref = SeriesAnalysisArtifactRef(
          id,
          current.gameTitleId,
          revision,
          current.algorithmVersion,
          schema,
          published,
          basis,
          applied
        )
        sources(id, scope, current.gameTitleId.value).map(Prior(ref, contract, _))
      }
    )

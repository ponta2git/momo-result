package momo.api.adapters.postgres

import java.time.Instant

import cats.syntax.all.*
import io.circe.Json
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.doobie.{ConnectionIO, Fragment}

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
 * Resolve the latest successful reading per member from the current publication. No caller-supplied old ID,
 * provider payload, cost, account or generation identifiers cross the public boundary.
 */
private[postgres] object PostgresSeriesInsightReadings:
  import SeriesReviewStatus.*

  // Same bounds as the worker's analysis input (100,000 player rows per scope).
  private val Players = 4
  private val MaxMatches = 100000 / Players

  private final case class Body(
      artifactId: String,
      isCurrent: Boolean,
      attempt: String,
      bytes: Array[Byte]
  )
  private final case class Player(
      member: String,
      waiting: Boolean,
      queued: Boolean,
      rejected: Boolean,
      batch: Option[String],
      attempt: Option[String],
      interrupted: Boolean,
      reading: Option[Body],
  ):
    def current: Option[Body] = reading.filter(_.isCurrent)
    def previous: Option[Body] = reading.filterNot(_.isCurrent)

    def status: SeriesReviewStatus =
      if current.isDefined then Ready
      else if queued then Generating
      else
        batch match
          case Some("preparing") => Generating
          case Some("running") if attempt.contains("sending") => Generating
          case Some("running") if !interrupted && attempt.exists(Set("queued", "leased")) =>
            Generating
          // A fresh reservation for the next publication supersedes an earlier failure.
          case _ if waiting => Reserved
          case _ if rejected => Failed
          // At rollover only the unsent targets are cancelled for lack of funds.
          // A failure that happened before rollover has its own outcome.
          case Some("insufficient") if attempt.forall(_ == "cancelled") => BudgetShortfall
          // A map change may withdraw a successful answer without changing its charge.
          // A fill may also have skipped this player because an answer existed at the time.
          case _ if attempt.forall(_ == "succeeded") => NotGenerated
          case _ => Failed

  private final case class Prior(
      ref: SeriesAnalysisArtifactRef,
      contract: String,
      revisions: Map[String, Long]
  )

  final class Snapshot private[PostgresSeriesInsightReadings] (
      players: List[Player],
      revisions: Map[String, Long],
      priors: Map[String, Prior],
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
            raw <- player.previous
            old <- priors.get(raw.artifactId)
            answer <- read(raw, old.ref, old.revisions.size)
          yield Previous(raw.artifactId, old.contract, old.revisions, answer)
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
            // A partially completed batch can leave different members on different publications.
            // Verify each distinct source once, bounded by the fixed player count.
            val priorIds = rows.flatMap(_.previous.map(_.artifactId)).distinct
            for
              current <- if rows.exists(_.reading.isDefined) then
                sources(row.artifactId, scope, row.artifactGameTitleId.value)
              else Map.empty[String, Long].pure[ConnectionIO]
              old <- if current.nonEmpty then
                priorIds.traverse(previous(row.artifact, scope, current, _))
              else List.empty[Option[Prior]].pure[ConnectionIO]
            yield Some(new Snapshot(
              rows,
              current,
              old.flatten.map(p => p.ref.artifactId -> p).toMap
            ))
        }
    }

  // A newer input can already invalidate the last publication while analysis is queued,
  // running or failed. As in the worker's material/publication.sql, only new unedited
  // matches may account for the gap. Check the title, including other maps and seasons.
  private def inputsCompatible(artifact: SeriesAnalysisArtifactRef): Fragment =
    val revision = artifact.inputRevision
    fr"""
      CASE
        WHEN s.input_revision = $revision THEN true
        WHEN s.input_revision > $revision THEN
          (SELECT count(DISTINCT j.input_revision) FROM series_analysis_job_requests j
           WHERE j.game_title_id = s.game_title_id AND j.trigger = 'match_mutation'
             AND j.input_revision > $revision AND j.input_revision <= s.input_revision)
            = s.input_revision - $revision
          AND EXISTS (
            SELECT 1 FROM series_analysis_scope_aggregate_artifacts x
            JOIN matches m ON m.game_title_id = s.game_title_id
            LEFT JOIN series_analysis_match_context_artifacts c
              ON c.artifact_id = x.artifact_id AND c.scope_key = x.scope_key AND c.match_id = m.legacy_id
            WHERE x.artifact_id = i.legacy_id AND x.scope_key = 'overall'
              AND x.item_count > 0 AND x.item_count % $Players = 0
            GROUP BY x.item_count
            HAVING count(*) FILTER (WHERE c.source_match_revision = m.analysis_revision) = x.item_count / $Players
               AND count(*) FILTER (WHERE c.match_id IS NULL AND m.analysis_revision = 0) = s.input_revision - $revision
               AND count(*) = x.item_count / $Players + (s.input_revision - $revision)
          )
        ELSE false
      END
    """

  private def players(
      artifact: SeriesAnalysisArtifactRef,
      scope: SeriesAnalysisScope,
      maxBytes: Long
  )
      : ConnectionIO[List[Player]] =
    // Select one success before validating it. Never skip a newer hold or an unreadable
    // answer to resurface a superseded proposal. Rebuilds keep their last saved success.
    // Materialize the compatibility check once for all four members. A waiting
    // request belongs to the next publication, so it survives withdrawal of this one.
    sql"""
      WITH title AS MATERIALIZED (
        SELECT s.game_title_id, s.current_artifact_id, i.legacy_id, i.legacy_game_title_id,
          ${inputsCompatible(artifact)} AS readable
        FROM series_analysis_artifact_identities i
        JOIN series_analysis_title_states s ON (s.current_artifact_id,s.game_title_id) = (i.id,i.game_title_id)
        JOIN series_insight_controls c ON c.game_title_id = i.game_title_id
          AND c.reading_enabled AND c.config_key = $ConfigKey
        WHERE i.legacy_id = ${artifact.artifactId} AND i.legacy_game_title_id = ${artifact.gameTitleId.value}
      )
      SELECT m.legacy_id,
        EXISTS (SELECT 1 FROM ${PostgresInsightRequests.eligible} q WHERE q.game_title_id = s.game_title_id
          AND q.status = 'waiting'),
        s.readable AND EXISTS (SELECT 1 FROM ${PostgresInsightRequests.eligible} q
          WHERE q.game_title_id = s.game_title_id AND q.status = 'ready' AND q.artifact_id = s.current_artifact_id),
        -- Pre-batch failures have no configuration key. Ignore failures before
        -- the last generator change, without discarding them on ordinary pauses.
        s.readable AND EXISTS (SELECT 1 FROM series_insight_requests q WHERE q.game_title_id = s.game_title_id
          AND q.artifact_id = s.current_artifact_id AND q.status IN ('failed','reconfirm')
          AND NOT EXISTS (SELECT 1 FROM series_insight_events e WHERE e.game_title_id = q.game_title_id
            AND e.code = 'configuration_changed' AND e.request_id IS NULL AND e.occurred_at >= q.updated_at)
          AND (b.id IS NULL OR (b.finished_at IS NOT NULL AND q.updated_at > b.finished_at))),
        b.status, a.status,
        -- Recovery will cancel all unsent work, even if the charge has already been settled.
        EXISTS (SELECT 1 FROM series_insight_attempts stopped
          WHERE b.status = 'running' AND stopped.batch_id = b.id AND stopped.status IN ('unknown','settled')),
        last_read.legacy_id, last_read.is_current, last_read.attempt,
        CASE WHEN last_read.attempt IS NULL THEN NULL
          WHEN octet_length(last_read.reading::text) <= $maxBytes
          THEN convert_to(last_read.reading::text,'UTF8') ELSE ''::bytea END
      FROM title s
      JOIN series_analysis_outlook_reference_artifacts ref ON ref.artifact_id = s.legacy_id
        AND ref.scope_key = 'overall'
      JOIN members m ON m.legacy_id = ref.member_id
      LEFT JOIN LATERAL (
        SELECT id, status, finished_at FROM series_insight_batches
        WHERE s.readable AND game_title_id = s.game_title_id AND artifact_id = s.current_artifact_id
          AND config_key = $ConfigKey
        ORDER BY (status IN ('running','preparing')) DESC, created_at DESC, id DESC LIMIT 1
      ) b ON true
      LEFT JOIN series_insight_attempts a ON a.batch_id = b.id AND a.scope_key = ${scope.key}
        AND a.member_id = m.id
      LEFT JOIN LATERAL (
        SELECT p.legacy_id, r.artifact_id = s.current_artifact_id AS is_current,
          r.attempt_id::text AS attempt, r.reading
        FROM series_insight_readings r
        JOIN series_insight_attempts origin ON origin.id = r.attempt_id AND origin.status = 'succeeded'
        JOIN series_insight_batches source ON source.id = origin.batch_id AND source.config_key = $ConfigKey
        JOIN series_analysis_artifact_identities p ON (p.id,p.game_title_id) = (r.artifact_id,r.game_title_id)
        JOIN series_analysis_artifacts pub ON pub.id = p.legacy_id AND pub.game_title_id = s.legacy_game_title_id
        WHERE s.readable AND (r.game_title_id, r.scope_key, r.member_id) = (s.game_title_id, ${scope.key}, m.id)
          AND pub.status = 'published'
        ORDER BY is_current DESC, pub.input_revision DESC, pub.published_at DESC,
          r.published_at DESC, r.artifact_id DESC
        LIMIT 1
      ) last_read ON true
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
      scope: SeriesAnalysisScope,
      revisions: Map[String, Long],
      priorId: String
  ): ConnectionIO[Option[Prior]] =
    sql"""
      SELECT a.id, a.input_revision, a.artifact_schema_version, a.published_at, rb.created_at,
        a.radar_applied_at, a.validation_contract_id
      FROM series_analysis_artifact_identities i
      JOIN series_analysis_title_states s ON s.current_artifact_id = i.id AND s.game_title_id = i.game_title_id
      JOIN series_analysis_artifacts active ON active.id = i.legacy_id
      JOIN series_analysis_artifacts a ON a.id = $priorId AND a.game_title_id = i.legacy_game_title_id
      JOIN series_analysis_scope_aggregate_artifacts before_all ON before_all.artifact_id = a.id
        AND before_all.scope_key = 'overall'
      JOIN series_analysis_scope_aggregate_artifacts after_all ON after_all.artifact_id = i.legacy_id
        AND after_all.scope_key = 'overall'
      LEFT JOIN series_radar_bases rb ON rb.id = a.radar_basis_id AND rb.game_title_id = a.game_title_id
      WHERE i.legacy_id = ${current.artifactId} AND a.status = 'published'
        AND a.algorithm_version = active.algorithm_version
        AND a.artifact_schema_version = active.artifact_schema_version
        AND a.validation_contract_id = active.validation_contract_id
        AND ${scope.key} = ANY(a.scope_keys)
        -- A cancelled radar operation advances the job fence without changing the
        -- applied basis. A republish at the same revision must be identical.
        AND a.radar_basis_id IS NOT DISTINCT FROM active.radar_basis_id
        AND a.radar_applied_at IS NOT DISTINCT FROM active.radar_applied_at
        AND (a.input_revision < active.input_revision OR
          (a.input_revision = active.input_revision AND a.source_input_checksum = active.source_input_checksum
           AND a.root_checksum = active.root_checksum))
        -- Revisions advance per title, including changes to achievements. Count additions
        -- across all scopes, so an extra game on another map does not invalidate this one.
        AND after_all.item_count - before_all.item_count =
          (active.input_revision - a.input_revision) * $Players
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
        sources(id, scope, current.gameTitleId.value).map { old =>
          // Retain the current map's identifiers across all prior publications.
          // Reject the entire reading if even an uncited match is missing or changed.
          val unchanged = revisions.filter((key, value) => old.get(key).contains(value))
          Prior(ref, contract, if unchanged.size == old.size then unchanged else Map.empty)
        }
      }
    )

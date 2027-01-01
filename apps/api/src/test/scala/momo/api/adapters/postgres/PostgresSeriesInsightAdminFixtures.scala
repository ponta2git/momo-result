package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets
import java.util.UUID

import cats.effect.IO
import cats.syntax.all.*
import org.typelevel.doobie.ConnectionIO
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.domain.ids.{AccountId, GameTitleId}
import momo.api.integration.IntegrationSuite

private[postgres] trait PostgresSeriesInsightAdminFixtures extends IntegrationSuite:
  protected val title = GameTitleId.unsafeFromString("gt_momotetsu_2")
  protected val other = GameTitleId.unsafeFromString("title_world")
  protected val admin = AccountId.unsafeFromString("account_ponta")
  protected val user = AccountId.unsafeFromString("account_eu")
  protected val operator = AccountId.unsafeFromString("account_insight_operator")
  protected val publication = UUID.randomUUID()
  protected val previousConfigs = List(
    "review-insight-v2",
    "review-insight-v3",
    "review-insight-v4",
    "review-insight-v5",
    "review-insight-v6",
    "review-insight-v7",
    "review-insight-v8",
    "review-insight-v9",
    "review-insight-v10",
    "review-insight-v11"
  )

  // Check the owner schema independently of the production availability probe.
  protected def ledgerInstalled: IO[Boolean] =
    sql"SELECT to_regclass('public.series_insight_requests') IS NOT NULL"
      .query[Boolean].unique.transact(transactor)

  protected def seedTitles: IO[Unit] = (sql"""
      INSERT INTO game_titles(id, legacy_id, name, layout_family, display_order)
      VALUES (gen_random_uuid(), ${title.value}, '桃鉄2', 'momotetsu_2', 1),
             (gen_random_uuid(), ${other.value}, 'World', 'world', 2)
    """.update.run *> sql"""
      INSERT INTO series_analysis_title_states (
        game_title_id, input_revision, algorithm_version, artifact_schema_version,
        validation_contract_id, notification_baseline_state
      )
      SELECT g.id, 1, r.algorithm_version, r.artifact_schema_version,
             r.validation_contract_id, 'initial'
      FROM game_titles g CROSS JOIN series_analysis_release_state r
      WHERE r.singleton_key = 'current'
    """.update.run).void.transact(transactor)

  protected def withLedger(body: => IO[Unit]): IO[Unit] =
    // Financial history intentionally survives title cleanup. Isolate it in this test container.
    val reset = sql"""
      TRUNCATE TABLE series_insight_requests, series_insight_batches,
                     series_insight_budgets CASCADE
    """.update.run.void.transact(transactor)
    val actor = sql"""
      INSERT INTO momo_login_accounts(id, legacy_id, discord_user_id, display_name, role)
      VALUES (gen_random_uuid(), ${operator.value}, 'insight-operator', 'Operator', 'operator')
    """.update.run.void.transact(transactor)
    val remove =
      (sql"""
      DELETE FROM idempotency_keys WHERE account_id = (
        SELECT id FROM momo_login_accounts WHERE legacy_id = ${operator.value}
      )
    """.update.run *>
        sql"DELETE FROM momo_login_accounts WHERE legacy_id = ${operator.value}"
          .update.run).void.transact(transactor)
    for
      installed <- ledgerInstalled
      _ = assume(installed, "Requires the momo-db insight ledger migrations")
      _ <- reset *> seedTitles *> actor
      _ <- body.guarantee(reset *> remove)
    yield ()

  // The repeated pair and the missing second-season west fixture distinguish real scopes
  // from both the number of matches and a Cartesian product of seasons and maps.
  protected def seedSeason: IO[Unit] =
    (sql"""
      INSERT INTO map_masters(id, legacy_id, game_title_id, name, display_order)
      SELECT gen_random_uuid(), v.label, g.id, v.name, v.display_order
      FROM game_titles g CROSS JOIN (VALUES ('east', '東日本', 1), ('west', '西日本', 2)) v(label, name, display_order)
      WHERE g.legacy_id = ${title.value}
    """.update.run *> sql"""
      INSERT INTO season_masters(id, legacy_id, game_title_id, name, display_order)
      SELECT gen_random_uuid(), v.label, g.id, v.name, v.display_order
      FROM game_titles g CROSS JOIN (VALUES ('spring:east', '春', 1), ('summer', '夏', 2)) v(label, name, display_order)
      WHERE g.legacy_id = ${title.value}
    """.update.run *> sql"""
      INSERT INTO held_events(id, legacy_id, held_date_iso, start_at)
      VALUES (gen_random_uuid(), 'insight-event', '2026-10-18', '2026-10-18T09:00:00Z')
    """.update.run *> sql"""
      INSERT INTO matches(
        id, legacy_id, held_event_id, legacy_held_event_id, match_no_in_event, game_title_id,
        layout_family, season_master_id, map_master_id, owner_member_id, created_by_account_id, played_at
      )
      SELECT gen_random_uuid(), 'insight-match-' || v.n, e.id, e.legacy_id, v.n, g.id,
             g.layout_family, s.id, m.id, a.player_member_id, a.id,
             e.start_at + v.n * interval '1 hour'
      FROM (VALUES (1, 'spring:east', 'east'), (2, 'spring:east', 'east'),
                   (3, 'spring:east', 'west'), (4, 'summer', 'east')) v(n, season, map_key)
      JOIN season_masters s ON s.legacy_id = v.season
      JOIN map_masters m ON m.legacy_id = v.map_key
      JOIN game_titles g ON g.id = s.game_title_id AND g.id = m.game_title_id
      CROSS JOIN held_events e CROSS JOIN momo_login_accounts a
      WHERE e.legacy_id = 'insight-event' AND a.legacy_id = ${admin.value}
    """.update.run *>
      sql"""
      INSERT INTO match_players(match_id, member_id, play_order, rank, total_assets_man_yen, revenue_man_yen)
      SELECT m.id, p.id, p.n, p.n, 1000 - p.n * 100, 0
      FROM matches m CROSS JOIN (SELECT id, row_number() OVER (ORDER BY legacy_id)::int AS n FROM members) p
    """.update.run *> publish(publication)).void.transact(transactor)

  protected def republish: IO[Unit] = publish(UUID.randomUUID()).transact(transactor)

  protected def republishAfterRadarCancellation(generation: Long, identical: Boolean): IO[UUID] =
    val id = UUID.randomUUID()
    val root = if identical then digest else "sha256:" + "0" * 64
    (sql"""
      INSERT INTO series_radar_title_states(game_title_id, generation)
      SELECT id, $generation FROM game_titles WHERE legacy_id = ${title.value}
      ON CONFLICT (game_title_id) DO UPDATE SET generation = EXCLUDED.generation
    """.update.run *> overallReview.flatMap((bytes, depth) =>
      publish(id, bytes, depth, generation, root, "overall")
    )).transact(transactor).as(id)

  protected def useConfig(key: String): IO[Unit] =
    sql"UPDATE series_insight_controls SET config_key = $key".update.run.void.transact(transactor)

  // The two seasons and maps stay fixed. A new match can introduce a new pair.
  private val scopes =
    fr"""
    (VALUES ('overall','overall',NULL,NULL),
      ('season:spring:east','season','spring:east',NULL), ('season:summer','season','summer',NULL),
      ('map:east','map',NULL,'east'), ('map:west','map',NULL,'west')
      UNION ALL
      SELECT DISTINCT 'season_map:' || s.legacy_id || ':' || p.legacy_id, 'season_map', s.legacy_id, p.legacy_id
      FROM matches x JOIN season_masters s ON x.season_master_id = s.id
      JOIN map_masters p ON p.id = x.map_master_id
    ) scopes(key,kind,season,map_key)
  """

  protected def overallReview: ConnectionIO[(Array[Byte], Int)] =
    ("{}".getBytes(StandardCharsets.UTF_8), 1).pure[ConnectionIO]

  private val digest = "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"

  private def publish(id: UUID): ConnectionIO[Unit] =
    overallReview.flatMap((bytes, depth) => publish(id, bytes, depth, 0L, digest, "overall"))

  protected def publishReview(scope: String, bytes: Array[Byte], depth: Int): ConnectionIO[UUID] =
    val id = UUID.randomUUID()
    publish(id, bytes, depth, 0L, digest, scope).as(id)

  private def publish(
      id: UUID,
      review: Array[Byte],
      depth: Int,
      generation: Long,
      root: String,
      reviewScope: String
  ): ConnectionIO[Unit] =
    val reviewSize = review.length
    val reviewChecksum = "sha256:" + momo.api.util.Sha256.hex(review)
    val artifact = id.toString
    val payload = "{}".getBytes(StandardCharsets.UTF_8)
    (sql"""
      INSERT INTO series_analysis_artifacts(
        id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
        source_input_checksum, root_checksum, radar_generation, aggregate_chunk_count, review_chunk_count,
        drilldown_chunk_count, match_context_chunk_count, outlook_summary_chunk_count,
        outlook_reference_chunk_count, encoded_bytes, decoded_bytes, scope_keys
      )
      SELECT $artifact, g.legacy_id, s.input_revision, s.algorithm_version, s.artifact_schema_version,
             $digest, $root, $generation, index_data.n, index_data.n, 0, 4 * m.n, 3, 4,
             12 + 4 * index_data.n + $reviewSize + 8 * m.n,
             12 + 4 * index_data.n + $reviewSize + 8 * m.n, index_data.keys
      FROM series_analysis_title_states s JOIN game_titles g ON g.id = s.game_title_id
      CROSS JOIN (SELECT count(*)::int AS n, array_agg(key ORDER BY key) AS keys FROM $scopes) index_data
      CROSS JOIN (SELECT count(*)::int AS n FROM matches) m
      WHERE g.legacy_id = ${title.value}
    """.update.run *>
      sql"""
      INSERT INTO series_analysis_scope_aggregate_artifacts
        (artifact_id, scope_key, scope_kind, season_master_id, map_master_id, payload, encoded_bytes,
         decoded_bytes, item_count, nesting_depth, checksum)
      SELECT $artifact, key, kind, season, map_key, $payload, 2, 2,
          4 * (SELECT count(*)::int FROM matches m
            JOIN season_masters s ON s.id = m.season_master_id
            JOIN map_masters p ON p.id = m.map_master_id
            WHERE (season IS NULL OR season = s.legacy_id) AND (map_key IS NULL OR map_key = p.legacy_id)),
          1, $digest FROM $scopes
    """.update.run *>
      sql"""
      INSERT INTO series_analysis_scope_review_artifacts
        (artifact_id, scope_key, scope_kind, season_master_id, map_master_id, payload, encoded_bytes,
         decoded_bytes, item_count, nesting_depth, checksum)
      SELECT $artifact, key, kind, season, map_key,
        CASE WHEN key = $reviewScope THEN $review ELSE $payload END,
        CASE WHEN key = $reviewScope THEN $reviewSize ELSE 2 END,
        CASE WHEN key = $reviewScope THEN $reviewSize ELSE 2 END,
        4, CASE WHEN key = $reviewScope THEN $depth ELSE 1 END,
        CASE WHEN key = $reviewScope THEN $reviewChecksum ELSE $digest END
      FROM $scopes
    """.update.run *>
      sql"""
      INSERT INTO series_analysis_match_context_artifacts
        (artifact_id, scope_key, scope_kind, season_master_id, map_master_id, match_id,
         source_match_revision, payload, encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum)
      SELECT $artifact, key, kind, season, map_key, m.legacy_id, m.analysis_revision, $payload, 2, 2, 1, 1, $digest
      FROM $scopes CROSS JOIN matches m
      JOIN season_masters s ON s.id = m.season_master_id
      JOIN map_masters p ON p.id = m.map_master_id
      WHERE (season IS NULL OR season = s.legacy_id) AND (map_key IS NULL OR map_key = p.legacy_id)
    """.update.run *>
      sql"""
      INSERT INTO series_analysis_outlook_summary_artifacts
        (artifact_id, scope_key, scope_kind, season_master_id, payload, encoded_bytes,
         decoded_bytes, item_count, nesting_depth, checksum)
      SELECT $artifact, key, kind, season, $payload, 2, 2, 0, 1, $digest
      FROM $scopes WHERE kind IN ('overall','season')
    """.update.run *> sql"""
      INSERT INTO series_analysis_outlook_reference_artifacts
        (artifact_id, scope_key, scope_kind, member_id, payload, encoded_bytes, decoded_bytes,
         item_count, nesting_depth, checksum)
      SELECT $artifact, 'overall', 'overall', legacy_id, $payload, 2, 2, 1, 1, $digest FROM members
    """.update.run *>
      sql"""
      UPDATE series_analysis_artifacts SET validation_contract_id = (
        SELECT validation_contract_id FROM series_analysis_title_states s
        JOIN game_titles g ON g.id = s.game_title_id WHERE g.legacy_id = ${title.value}
      ) WHERE id = $artifact
    """.update.run *>
      sql"""
      UPDATE series_analysis_artifacts SET status = 'published', published_at = now() WHERE id = $artifact
    """.update.run *> sql"""
      INSERT INTO series_analysis_artifact_identities(id, legacy_id, game_title_id, legacy_game_title_id)
      SELECT $id, $artifact, id, legacy_id FROM game_titles WHERE legacy_id = ${title.value}
    """.update.run *> sql"""
      UPDATE series_analysis_title_states SET current_artifact_id = $id,
        previous_artifact_id = current_artifact_id, pending_work = false
      WHERE game_title_id = (SELECT id FROM game_titles WHERE legacy_id = ${title.value})
    """.update.run).void

  protected def setBudget(limit: Long): IO[Unit] =
    sql"""
      INSERT INTO series_insight_budgets(month, limit_micros)
      VALUES (date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo')::date, $limit)
      ON CONFLICT (month) DO UPDATE SET limit_micros = EXCLUDED.limit_micros
    """.update.run.void.transact(transactor)

  protected def startFullBatch(requestId: String): IO[Unit] =
    startBatch(requestId, UUID.randomUUID(), 32, "overall").transact(transactor)

  // Exercise the owner guards and cost postings in a single transaction. No provider is called.
  protected def recordAttempt(
      requestId: String,
      scope: String,
      unknownCause: Option[String],
  ): IO[Unit] = recordAttemptTx(requestId, scope, unknownCause).transact(transactor)

  protected def recordAttemptTx(
      requestId: String,
      scope: String,
      unknownCause: Option[String],
  ): ConnectionIO[Unit] =
    recordAttemptTx(requestId, scope, unknownCause, """{"answer":{},"citations":[]}""", 0)

  protected def recordAttemptTx(
      requestId: String,
      scope: String,
      unknownCause: Option[String],
      reading: String,
      memberOffset: Int,
  ): ConnectionIO[Unit] =
    val batch = UUID.randomUUID()
    val outcome = unknownCause match
      case Some(cause) =>
        sql"""
          UPDATE series_insight_attempts SET status = 'unknown', failure_code = $cause,
            lease_id = NULL, lease_until = NULL
          WHERE batch_id = $batch
        """.update.run *> sql"""
          UPDATE series_insight_batches SET status = 'failed', finished_at = now() WHERE id = $batch
        """.update.run
      case None =>
        sql"""
          UPDATE series_insight_attempts SET status = 'succeeded', charged_micros = 12000,
            lease_id = NULL, lease_until = NULL, finished_at = now()
          WHERE batch_id = $batch
        """.update.run *>
          sql"""
          INSERT INTO series_insight_readings(artifact_id, game_title_id, scope_key, member_id, attempt_id, reading)
          SELECT artifact_id, game_title_id, scope_key, member_id, id, $reading::jsonb
          FROM series_insight_attempts WHERE batch_id = $batch
        """.update.run *>
          sql"""
          UPDATE series_insight_batches SET status = 'succeeded', finished_at = now() WHERE id = $batch
        """.update.run
    (startBatch(requestId, batch, 1, scope, "fixture", memberOffset) *> outcome).void

  // With the complete scope list one attempt is sending, one leased and the rest queued.
  protected def startBatch(
      requestId: String,
      batch: UUID,
      size: Int,
      firstScope: String,
  ): ConnectionIO[Unit] = startBatch(requestId, batch, size, firstScope, "fixture", 0)

  protected def startBatch(
      requestId: String,
      batch: UUID,
      size: Int,
      firstScope: String,
      binding: String,
  ): ConnectionIO[Unit] = startBatch(requestId, batch, size, firstScope, binding, 0)

  private def startBatch(
      requestId: String,
      batch: UUID,
      size: Int,
      firstScope: String,
      binding: String,
      memberOffset: Int,
  ): ConnectionIO[Unit] =
    val request = UUID.fromString(requestId)
    (sql"""
      INSERT INTO series_insight_budgets(month)
      VALUES (date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo')::date) ON CONFLICT DO NOTHING
    """.update.run *>
      sql"""
      INSERT INTO series_insight_batches(id, game_title_id, artifact_id, config_key, mode, target_count, required_micros)
      SELECT $batch, r.game_title_id, r.artifact_id, c.config_key, r.operation, $size, 140000 * $size
      FROM series_insight_requests r JOIN series_insight_controls c USING (game_title_id)
      WHERE r.id = $request AND r.status = 'ready'
    """.update.run *> sql"""
      UPDATE series_insight_requests SET status = 'attached', batch_id = $batch WHERE id = $request
    """.update.run *>
      sql"""
      INSERT INTO series_insight_attempts(id, batch_id, game_title_id, artifact_id, scope_key,
        member_id, binding, month, max_micros)
      SELECT gen_random_uuid(), b.id, b.game_title_id, b.artifact_id, scopes.key, m.id, $binding,
             date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo')::date, 140000
      FROM series_insight_batches b CROSS JOIN members m CROSS JOIN $scopes
      WHERE b.id = $batch ORDER BY (scopes.key = $firstScope) DESC, scopes.key, m.legacy_id LIMIT $size OFFSET $memberOffset
    """.update.run *> sql"""
      UPDATE series_insight_batches SET status = 'running' WHERE id = $batch
    """.update.run *>
      sql"""
      UPDATE series_insight_attempts SET status = 'leased', lease_id = gen_random_uuid(),
        lease_until = now() + interval '1 minute'
      WHERE id IN (SELECT id FROM series_insight_attempts WHERE batch_id = $batch ORDER BY id LIMIT 2)
    """.update.run *>
      sql"""
      UPDATE series_insight_attempts SET status = 'sending'
      WHERE id = (SELECT id FROM series_insight_attempts WHERE batch_id = $batch ORDER BY id LIMIT 1)
    """.update.run).void

  // An older worker recorded the expired send but left the batch running.
  protected def expireSendingAttempt: IO[Unit] =
    sql"""
      UPDATE series_insight_attempts SET status = 'unknown', failure_code = 'dispatch_expired',
        lease_id = NULL, lease_until = NULL WHERE status = 'sending'
    """.update.run.transact(transactor).map(rows => assertEquals(rows, 1))

package momo.api.adapters.postgres

import java.time.Instant

import cats.data.EitherT
import cats.syntax.all.*
import io.circe.Json
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.domain.*
import momo.api.domain.ids.{AccountId, GameTitleId}
import momo.api.domain.{SeriesPlayerRadarCommand as Command, SeriesPlayerRadarOperationKind as Kind}
import momo.api.errors.AppError

/** Title-serialized acceptance only. Calculation and publication belong to the Worker. */
private[postgres] object PostgresSeriesPlayerRadarCommandOps:
  private type Result[A] = EitherT[ConnectionIO, AppError, A]
  private final case class TitleState(
      inputRevision: Long,
      generation: Long,
      currentBasisId: Option[String],
      previousBasisId: Option[String],
      activeOperationId: Option[String],
  )
  private final case class Candidate(id: String, basisId: Option[String], status: String)
  private final case class Preview(
      id: String,
      candidateId: String,
      beforeBasisId: Option[String],
      inputRevision: Long,
      status: String,
      hasMatches: Boolean,
      hasAchievements: Boolean,
  )
  final case class FreshIds(operation: String, candidate: String, preview: String)

  def request(
      command: Command,
      requestedBy: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
  )(using
      identities: PostgresIdentities): ConnectionIO[Either[AppError, SeriesPlayerRadarOperation]] =
    normalize(command).flatMap(requestNormalized(_, requestedBy, keyHash, fingerprint, ids))

  private def normalize(command: Command)(using
      identities: PostgresIdentities): ConnectionIO[Command] =
    identities.normalize(Entity.GameTitles, command.gameTitleId.value).flatMap { raw =>
      val title = GameTitleId.unsafeFromString(raw)
      command match
        case _: Command.Candidate => Command.Candidate(title).pure[ConnectionIO]
        case c: Command.Manual =>
          (
            identities.normalize(Entity.RadarBases, c.sourceBasisId),
            identities.normalize(Entity.RadarCandidates, c.sourceCandidateId),
            identities.normalize(Entity.RadarCandidates, c.expectedCandidateId),
            identities.normalize(Entity.RadarBases, c.expectedCurrentBasisId),
          ).mapN((source, sourceCandidate, expectedCandidate, current) =>
            Command.Manual(
              title,
              source,
              c.manualInput,
              sourceCandidate,
              expectedCandidate,
              current
            )
          )
        case c: Command.Preview =>
          identities.normalize(Entity.RadarCandidates, c.candidateId).map(Command.Preview(title, _))
        case c: Command.Apply => (
            identities.normalize(Entity.RadarCandidates, c.candidateId),
            identities.normalize(Entity.RadarPreviews, c.previewId),
            identities.normalize(Entity.RadarBases, c.expectedCurrentBasisId),
          ).mapN(Command.Apply(title, _, _, _))
        case c: Command.Withdraw => (
            identities.normalize(Entity.RadarCandidates, c.candidateId),
            identities.normalize(Entity.RadarOperations, c.originOperationId),
          ).mapN(Command.Withdraw(title, _, _))
        case c: Command.Restore => identities.normalize(
            Entity.RadarBases,
            c.expectedCurrentBasisId
          ).map(Command.Restore(title, _))
        case c: Command.Acknowledge => Command.Acknowledge(title, c.evidenceKey).pure[ConnectionIO]
        case c: Command.Retry => identities.normalize(
            Entity.RadarOperations,
            c.originOperationId
          ).map(Command.Retry(title, _))
    }

  private def requestNormalized(
      command: Command,
      requestedBy: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds
  )(using
      identities: PostgresIdentities): ConnectionIO[Either[AppError, SeriesPlayerRadarOperation]] =
    // This lock precedes title locks and protects keys reused across different titles as well.
    sql"SELECT pg_advisory_xact_lock(hashtext(${requestedBy.value}), 29)".query[Unit].unique *>
      (fr"SELECT request_fingerprint," ++ PostgresSeriesPlayerRadarReadOps.operationColumns ++ fr"""
        FROM series_radar_operations o
        WHERE requested_by = ${identities.lookup(
          Entity.Accounts,
          requestedBy.value
        )} AND idempotency_key_hash = $keyHash
      """).query[(String, SeriesPlayerRadarOperation)].option.flatMap {
        case Some((saved, operation)) if saved == fingerprint =>
          operation.asRight.pure[ConnectionIO]
        case Some(_) => AppError.IdempotencyPayloadMismatch(
            "Idempotency-Key was reused for a different radar operation."
          ).asLeft[SeriesPlayerRadarOperation].pure[ConnectionIO]
        case None => (for
            state <- lockTitle(command.gameTitleId)
            acceptedAt <- EitherT.liftF(sql"SELECT now()".query[Instant].unique)
            operation <-
              accept(command, state, requestedBy, keyHash, fingerprint, ids, acceptedAt, None)
          yield operation).value
      }

  private def lockTitle(title: GameTitleId)(using
      identities: PostgresIdentities): Result[TitleState] =
    for
      revision <- EitherT.fromOptionF(
        sql"SELECT input_revision FROM series_analysis_title_states WHERE game_title_id = ${identities.lookup(Entity.GameTitles, title.value)} FOR UPDATE"
          .query[Long].option,
        AppError.NotFound("game title", title.value),
      )
      _ <- EitherT.liftF(sql"""
      INSERT INTO series_radar_title_states (game_title_id)
      VALUES (${identities.lookup(
          Entity.GameTitles,
          title.value
        )}) ON CONFLICT (game_title_id) DO NOTHING
    """.update.run)
      state <- EitherT.liftF(sql"""
      SELECT generation, ${identities.wireReference(Entity.RadarBases, fr"r.current_basis_id")},
        ${identities.wireReference(Entity.RadarBases, fr"r.previous_basis_id")},
        ${identities.wireReference(Entity.RadarOperations, fr"r.active_operation_id")}
      FROM series_radar_title_states r WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          title.value
        )} FOR UPDATE
    """.query[(Long, Option[String], Option[String], Option[String])].unique)
    yield TitleState(revision, state._1, state._2, state._3, state._4)

  private def accept(
      command: Command,
      state: TitleState,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
      at: Instant,
      original: Option[SeriesPlayerRadarOperation],
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    command match
      case c: Command.Candidate =>
        createCandidate(c, state, account, keyHash, fingerprint, ids, at, original)
      case c: Command.Manual =>
        createManualCandidate(c, state, account, keyHash, fingerprint, ids, at)
      case c: Command.Preview =>
        createPreview(c, state, account, keyHash, fingerprint, ids, at, original.map(_.operationId))
      case c: Command.Apply => applyCandidate(
          c,
          state,
          account,
          keyHash,
          fingerprint,
          ids,
          at,
          original.map(_.operationId)
        )
      case c: Command.Withdraw => withdraw(c, state, account, keyHash, fingerprint, ids, at)
      case c: Command.Restore => restore(c, state, account, keyHash, fingerprint, ids, at, original)
      case c: Command.Acknowledge => acknowledge(c, account, keyHash, fingerprint, ids, at)
      case c: Command.Retry => retry(c, state, account, keyHash, fingerprint, ids, at)

  private def noActivePreparation(title: GameTitleId)(using
      identities: PostgresIdentities): Result[Unit] =
    for
      active <- EitherT.liftF(sql"""
      SELECT EXISTS(SELECT 1 FROM series_radar_operations o
        WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          title.value
        )} AND status IN ('pending', 'running'))
    """.query[Boolean].unique)
      _ <- require(!active, "Another radar operation is already in progress. Refresh its state.")
    yield ()

  private def createCandidate(
      command: Command.Candidate,
      state: TitleState,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
      at: Instant,
      original: Option[SeriesPlayerRadarOperation],
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    for
      _ <- noActivePreparation(command.gameTitleId)
      unresolved <- EitherT.liftF(sql"""
      SELECT EXISTS(SELECT 1 FROM series_radar_candidates
        WHERE game_title_id = ${identities.lookup(Entity.GameTitles, command.gameTitleId.value)}
          AND status IN ('pending', 'ready', 'unavailable', 'failed')
          AND id IS DISTINCT FROM ${identities.lookup(
          Entity.RadarCandidates,
          original.flatMap(_.candidateId)
        )})
    """.query[Boolean].unique)
      _ <- require(!unresolved, "A radar candidate already exists. Review or withdraw it first.")
      _ <- require(state.activeOperationId.isEmpty, "A radar application is already in progress.")
      candidateId = original.flatMap(_.candidateId).getOrElse(ids.candidate)
      _ <- prepareCandidate(candidateId, command.gameTitleId, None, account, at, original.nonEmpty)
      operation <- insertOperation(
        command,
        account,
        keyHash,
        fingerprint,
        ids.operation,
        at,
        Some(candidateId),
        None,
        None,
        original.map(_.operationId),
        "pending"
      )
    yield operation

  private def createManualCandidate(
      command: Command.Manual,
      state: TitleState,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
      at: Instant,
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    for
      _ <- noActivePreparation(command.gameTitleId)
      _ <- require(state.activeOperationId.isEmpty, "A radar application is already in progress.")
      _ <- require(
        command.expectedCurrentBasisId == state.currentBasisId,
        "The current radar basis changed. Refresh before saving."
      )
      existing <- EitherT.liftF(sql"""
        SELECT ${identities.wireId("c")} FROM series_radar_candidates c
        WHERE game_title_id = ${identities.lookup(Entity.GameTitles, command.gameTitleId.value)}
          AND status IN ('pending', 'ready', 'unavailable', 'failed') FOR UPDATE
      """.query[String].option)
      _ <- require(
        existing == command.expectedCandidateId,
        "The shared radar candidate changed. Refresh before saving."
      )
      source = command.sourceBasisId
      sourceValid <- EitherT.liftF(sql"""
        SELECT EXISTS(SELECT 1 FROM series_radar_bases b
          WHERE b.id = $source AND b.game_title_id = ${command.gameTitleId.value}
            AND b.payload->>'definitionVersion' = 'player-radar-six-axes-v1'
            AND b.payload->>'methodVersion' = 'player-radar-spread-v1'
            AND ((b.id = ${state.currentBasisId} AND ${command.sourceCandidateId}::text IS NULL)
              OR EXISTS(SELECT 1 FROM series_radar_candidates c
                WHERE ${identities.retainedColumn(
          "c",
          "game_title_id"
        )} = b.game_title_id AND c.id = ${identities.lookup(Entity.RadarCandidates, existing)}
                  AND ((c.id = ${identities.lookup(
          Entity.RadarCandidates,
          command.sourceCandidateId
        )} AND ${identities.wireReference(
          Entity.RadarBases,
          fr"c.basis_id"
        )} = b.id AND c.status = 'ready')
                    OR (c.origin_kind = 'manual' AND c.source_basis_id = b.id
                      AND c.source_candidate_id IS NOT DISTINCT FROM ${command.sourceCandidateId}))))
        )
      """.query[Boolean].unique)
      _ <-
        require(sourceValid, "The radar editing source is no longer available. Refresh its state.")
      payload = manualJson(command.manualInput).noSpaces
      defaultAchievementCurve =
        PostgresSeriesPlayerRadarReadOps.LegacyDefaultAchievementCurve.noSpaces
      unchanged <- EitherT.liftF(sql"""
        SELECT EXISTS(SELECT 1 FROM series_radar_bases b
          WHERE b.id = ${state.currentBasisId} AND b.game_title_id = ${command.gameTitleId.value}
            AND (SELECT jsonb_agg(jsonb_build_object('axisId', axis->'axisId', 'thresholds', axis->'thresholds') ORDER BY position)
              FROM jsonb_array_elements(b.payload->'axes') WITH ORDINALITY items(axis, position))
                = $payload::jsonb->'axes'
            AND COALESCE(b.payload->'achievementCurve', $defaultAchievementCurve::jsonb) =
                COALESCE($payload::jsonb->'achievementCurve',
                  (SELECT source.payload->'achievementCurve' FROM series_radar_bases source WHERE source.id=$source),
                  $defaultAchievementCurve::jsonb))
      """.query[Boolean].unique)
      _ <- require(!unchanged, "The manual radar boundaries are unchanged from the current basis.")
      _ <- EitherT.liftF(sql"""
        UPDATE series_radar_candidates SET status = 'withdrawn', updated_at = $at
        WHERE id = ${identities.lookup(
          Entity.RadarCandidates,
          existing
        )} AND game_title_id = ${identities.lookup(Entity.GameTitles, command.gameTitleId.value)}
      """.update.run *> sql"""
        UPDATE series_radar_previews SET status = 'stale', updated_at = $at
        WHERE candidate_id = ${identities.lookup(
          Entity.RadarCandidates,
          existing
        )} AND status IN ('pending','ready')
      """.update.run)
      allocatedCandidate <- EitherT.liftF(identities.newId(ids.candidate))
      _ <- EitherT.liftF(sql"""
        INSERT INTO series_radar_candidates
          (${identities.idColumns}, game_title_id ${identities.legacyColumn(
          "game_title_id"
        )}, origin_kind, manual_input, source_basis_id, source_candidate_id,
           saved_by, saved_by_display_name, status, created_at, updated_at)
        VALUES ($allocatedCandidate, ${identities.lookup(
          Entity.GameTitles,
          command.gameTitleId.value
        )} ${identities.legacyValue(command.gameTitleId.value)}, 'manual', $payload::jsonb, $source,
          ${command.sourceCandidateId}, $account,
          (SELECT display_name FROM momo_login_accounts WHERE id = ${identities.lookup(
          Entity.Accounts,
          account.value
        )}), 'pending', $at, $at)
      """.update.run)
      operation <- insertOperation(
        command,
        account,
        keyHash,
        fingerprint,
        ids.operation,
        at,
        Some(ids.candidate),
        None,
        None,
        None,
        "pending"
      )
    yield operation

  private def manualJson(input: SeriesPlayerRadarManualInput): Json = Json.obj(
    "axes" -> Json.fromValues(input.axes.map(axis =>
      Json.obj(
        "axisId" -> Json.fromString(axis.axisId),
        "thresholds" -> Json.fromValues(axis.thresholds.map(Json.fromDoubleOrNull)),
      )
    ))
  ).deepMerge(input.achievementCurve.fold(Json.obj())(curve =>
    Json.obj(
      "achievementCurve" ->
        Json.obj("pointThresholds" ->
          Json.fromValues(curve.pointThresholds.map(Json.fromDoubleOrNull)))
    )
  ))

  private def createPreview(
      command: Command.Preview,
      state: TitleState,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
      at: Instant,
      origin: Option[String],
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    for
      _ <- noActivePreparation(command.gameTitleId)
      candidate <- previewCandidate(command.gameTitleId, command.candidateId)
      _ <- insertPreview(ids.preview, command.gameTitleId, candidate.id, state, at)
      operation <- insertOperation(
        command,
        account,
        keyHash,
        fingerprint,
        ids.operation,
        at,
        Some(candidate.id),
        Some(ids.preview),
        candidate.basisId,
        origin,
        "pending"
      )
    yield operation

  private def applyCandidate(
      command: Command.Apply,
      state: TitleState,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
      at: Instant,
      origin: Option[String],
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    for
      _ <- noActivePreparation(command.gameTitleId)
      candidate <- readyCandidate(command.gameTitleId, command.candidateId)
      preview <- EitherT.fromOptionF(
        sql"""
      SELECT ${identities.wireId("p")}, ${identities.wireReference(
            Entity.RadarCandidates,
            fr"p.candidate_id"
          )},
        ${identities.wireReference(
            Entity.RadarBases,
            fr"p.before_basis_id"
          )}, input_revision, status,
        COALESCE(jsonb_array_length(evaluation_snapshot->'matches'), 0) > 0,
        evaluation_snapshot->'achievements' IS NOT NULL
      FROM series_radar_previews p
      WHERE id = ${identities.lookup(
            Entity.RadarPreviews,
            command.previewId
          )} AND game_title_id = ${identities.lookup(Entity.GameTitles, command.gameTitleId.value)}
      FOR UPDATE
    """.query[Preview].option,
        AppError.Conflict("The radar comparison is no longer available.")
      )
      _ <- require(
        preview.candidateId == candidate.id && preview.status == "ready" &&
          preview.hasAchievements &&
          preview.beforeBasisId == state.currentBasisId &&
          command.expectedCurrentBasisId == state.currentBasisId,
        "The radar comparison changed. Calculate and review the latest comparison before applying."
      )
      _ <- require(
        preview.hasMatches,
        "The radar comparison has no matches. Add records and compare again."
      )
      _ <- require(state.activeOperationId.isEmpty, "A radar application is already in progress.")
      _ <-
        require(candidate.basisId != state.currentBasisId, "This radar basis is already applied.")
      operation <- insertOperation(
        command,
        account,
        keyHash,
        fingerprint,
        ids.operation,
        at,
        Some(candidate.id),
        Some(preview.id),
        candidate.basisId,
        origin,
        "pending"
      )
      _ <- EitherT.liftF(sql"""
      UPDATE series_radar_title_states
      SET desired_basis_id = ${identities.lookup(
          Entity.RadarBases,
          candidate.basisId
        )}, generation = generation + 1,
          active_operation_id = ${identities.lookup(
          Entity.RadarOperations,
          ids.operation
        )}, updated_at = $at
      WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          command.gameTitleId.value
        )} AND generation = ${state.generation}
    """.update.run)
      _ <- markPending(command.gameTitleId)
    yield operation

  private def withdraw(
      command: Command.Withdraw,
      state: TitleState,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
      at: Instant,
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    for
      candidate <- candidateById(command.gameTitleId, command.candidateId)
      _ <- require(
        candidate.status != "applied",
        "This basis was already published. Compare the previous basis to restore it."
      )
      _ <- command.originOperationId.traverse_ { origin =>
        for
          owned <- EitherT.liftF(sql"""
            SELECT EXISTS(SELECT 1 FROM series_radar_operations o
              WHERE id = ${identities.lookup(
              Entity.RadarOperations,
              origin
            )} AND game_title_id = ${identities.lookup(
              Entity.GameTitles,
              command.gameTitleId.value
            )}
                AND candidate_id = ${identities.lookup(
              Entity.RadarCandidates,
              candidate.id
            )} AND kind = 'manual' AND requested_by = ${identities.lookup(
              Entity.Accounts,
              account.value
            )})
          """.query[Boolean].unique)
          _ <-
            require(owned, "The manual creation operation does not belong to this editing session.")
          applied <- EitherT.liftF(sql"""
            SELECT EXISTS(SELECT 1 FROM series_radar_operations o
              WHERE game_title_id = ${identities.lookup(
              Entity.GameTitles,
              command.gameTitleId.value
            )} AND candidate_id = ${identities.lookup(Entity.RadarCandidates, candidate.id)}
                AND kind = 'apply')
          """.query[Boolean].unique)
          _ <- require(
            !applied,
            "This candidate has an accepted application. Refresh before withdrawing it explicitly."
          )
        yield ()
      }
      _ <- EitherT.liftF(sql"""
      UPDATE series_radar_candidates SET status = 'withdrawn', updated_at = $at
      WHERE id = ${identities.lookup(
          Entity.RadarCandidates,
          candidate.id
        )} AND game_title_id = ${identities.lookup(Entity.GameTitles, command.gameTitleId.value)}
    """.update.run)
      affected <- EitherT.liftF(sql"""
      UPDATE series_radar_operations o SET status = 'withdrawn', finished_at = $at, updated_at = $at
      WHERE candidate_id = ${identities.lookup(
          Entity.RadarCandidates,
          candidate.id
        )} AND game_title_id = ${identities.lookup(Entity.GameTitles, command.gameTitleId.value)}
        AND status IN ('pending', 'running') RETURNING ${identities.wireId("o")}
    """.query[String].to[List])
      _ <- EitherT.liftF(sql"""
      UPDATE series_radar_previews SET status = 'stale', updated_at = $at
      WHERE candidate_id = ${identities.lookup(
          Entity.RadarCandidates,
          candidate.id
        )} AND status IN ('pending', 'ready')
    """.update.run)
      _ <- if state.activeOperationId.exists(affected.contains) then
        EitherT.liftF(sql"""
        UPDATE series_radar_title_states
        SET desired_basis_id = current_basis_id, generation = generation + 1,
            active_operation_id = NULL, updated_at = $at
        WHERE game_title_id = ${identities.lookup(
            Entity.GameTitles,
            command.gameTitleId.value
          )} AND generation = ${state.generation}
      """.update.run) *> reserveRecovery(command.gameTitleId, ids.operation) *>
          markPending(command.gameTitleId)
      else EitherT.rightT[ConnectionIO, AppError](())
      operation <- insertOperation(
        command,
        account,
        keyHash,
        fingerprint,
        ids.operation,
        at,
        Some(candidate.id),
        None,
        candidate.basisId,
        command.originOperationId,
        "succeeded"
      )
    yield operation

  private def restore(
      command: Command.Restore,
      state: TitleState,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
      at: Instant,
      original: Option[SeriesPlayerRadarOperation],
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    for
      _ <- noActivePreparation(command.gameTitleId)
      _ <- require(
        command.expectedCurrentBasisId == state.currentBasisId,
        "The current radar basis changed. Refresh its state before restoring."
      )
      basis <- EitherT.fromOption[ConnectionIO](
        state.previousBasisId,
        AppError.Conflict("There is no previous radar basis to compare.")
      )
      unresolved <- EitherT.liftF(sql"""
      SELECT EXISTS(SELECT 1 FROM series_radar_candidates
        WHERE game_title_id = ${identities.lookup(Entity.GameTitles, command.gameTitleId.value)}
          AND status IN ('pending', 'ready', 'unavailable', 'failed')
          AND id IS DISTINCT FROM ${identities.lookup(
          Entity.RadarCandidates,
          original.flatMap(_.candidateId)
        )})
    """.query[Boolean].unique)
      _ <- require(!unresolved, "Review or withdraw the existing radar candidate first.")
      candidateId = original.flatMap(_.candidateId).getOrElse(ids.candidate)
      _ <- prepareCandidate(
        candidateId,
        command.gameTitleId,
        Some(basis),
        account,
        at,
        original.nonEmpty
      )
      operation <- insertOperation(
        command,
        account,
        keyHash,
        fingerprint,
        ids.operation,
        at,
        Some(candidateId),
        None,
        Some(basis),
        original.map(_.operationId),
        "pending"
      )
    yield operation

  private def acknowledge(
      command: Command.Acknowledge,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
      at: Instant,
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    val evidence = command.evidenceKey
    for
      visible <- EitherT.liftF(sql"""
      SELECT EXISTS(SELECT 1 FROM series_radar_title_states r,
        LATERAL jsonb_array_elements(COALESCE(r.monitor->'reasons', '[]'::jsonb)) e
        WHERE r.game_title_id = ${identities.lookup(
          Entity.GameTitles,
          command.gameTitleId.value
        )} AND e->>'evidenceChecksum' = $evidence)
    """.query[Boolean].unique)
      _ <- require(visible, "The review evidence changed. Refresh the radar state.")
      retainedAccount <- EitherT.liftF(identities.retainedValue(Entity.Accounts, account.value))
      _ <- EitherT.liftF(sql"""
      INSERT INTO series_radar_acknowledgements
        (game_title_id, evidence_key, requested_by ${identities.legacyColumn(
          "requested_by"
        )}, acknowledged_at)
      VALUES (${identities.lookup(
          Entity.GameTitles,
          command.gameTitleId.value
        )}, $evidence, $retainedAccount ${identities.legacyValue(account.value)}, $at)
      ON CONFLICT (game_title_id, evidence_key) DO NOTHING
    """.update.run)
      operation <- insertOperation(
        command,
        account,
        keyHash,
        fingerprint,
        ids.operation,
        at,
        None,
        None,
        None,
        None,
        "succeeded"
      )
    yield operation

  private def retry(
      command: Command.Retry,
      state: TitleState,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      ids: FreshIds,
      at: Instant,
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    for
      original <- EitherT.fromOptionF(
        (fr"SELECT" ++ PostgresSeriesPlayerRadarReadOps.operationColumns ++ fr"""
      FROM series_radar_operations o
      WHERE id = ${identities.lookup(
            Entity.RadarOperations,
            command.originOperationId
          )} AND game_title_id = ${identities.lookup(Entity.GameTitles, command.gameTitleId.value)}
      FOR UPDATE
    """).query[SeriesPlayerRadarOperation].option,
        AppError.Conflict("The original radar operation is no longer available.")
      )
      _ <- require(original.status == "failed", "Only a confirmed failed operation can be retried.")
      retryCommand <- resume(original, state)
      result <- accept(
        retryCommand,
        state,
        account,
        keyHash,
        fingerprint,
        ids,
        at,
        Some(original)
      )
    yield result

  /** Failed manual saves resume the saved candidate's preview, without recreating manual input. */
  private def resume(original: SeriesPlayerRadarOperation, state: TitleState)(using
      identities: PostgresIdentities): Result[Command] =
    val title = original.gameTitleId
    def candidate: Result[String] = EitherT.fromOption[ConnectionIO](
      original.candidateId,
      AppError.Conflict("The radar candidate is no longer available.")
    )
    Kind.fromWire(original.kind) match
      case Some(Kind.Candidate) => EitherT.rightT(Command.Candidate(title))
      case Some(Kind.Manual | Kind.Preview) => candidate.map(Command.Preview(title, _))
      case Some(Kind.Apply) =>
        for
          id <- candidate
          preview <- EitherT.fromOption[ConnectionIO](
            original.previewId,
            AppError.Conflict("The radar comparison is no longer available.")
          )
          before <- EitherT.liftF(sql"""
            SELECT ${identities.wireReference(Entity.RadarBases, fr"p.before_basis_id")}
            FROM series_radar_previews p WHERE id = ${identities.lookup(
              Entity.RadarPreviews,
              preview
            )}
          """.query[Option[String]].option)
        yield Command.Apply(title, id, preview, before.flatten)
      case Some(Kind.Restore) =>
        require(
          original.basisId == state.previousBasisId,
          "The previous radar basis changed. Refresh its comparison before retrying."
        ).as(Command.Restore(title, state.currentBasisId))
      case Some(Kind.Withdraw | Kind.Acknowledge | Kind.Retry) | None =>
        EitherT.leftT(AppError.Conflict("This radar operation cannot be retried."))

  private def candidateById(title: GameTitleId, id: String)(using
      identities: PostgresIdentities): Result[Candidate] =
    EitherT.fromOptionF(
      sql"""
      SELECT ${identities.wireId("c")}, ${identities.wireReference(
          Entity.RadarBases,
          fr"c.basis_id"
        )}, status FROM series_radar_candidates c
      WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          title.value
        )} AND id = ${identities.lookup(Entity.RadarCandidates, id)} FOR UPDATE
    """.query[Candidate].option,
      AppError.Conflict("The radar candidate is no longer available.")
    )

  private def readyCandidate(title: GameTitleId, id: String)(using
      identities: PostgresIdentities): Result[Candidate] =
    for
      candidate <- candidateById(title, id)
      _ <- require(
        candidate.status == "ready" && candidate.basisId.nonEmpty,
        "The radar candidate is not ready. Refresh its state and comparison."
      )
      compatible <- EitherT.liftF(sql"""
      SELECT EXISTS(SELECT 1 FROM series_radar_bases
        WHERE id = ${candidate.basisId} AND game_title_id = ${title.value}
          AND payload->>'definitionVersion' = 'player-radar-six-axes-v1'
          AND payload->>'methodVersion' = 'player-radar-spread-v1')
    """.query[Boolean].unique)
      _ <- require(compatible, "The radar definition changed. Create a new candidate.")
    yield candidate

  private def previewCandidate(title: GameTitleId, id: String)(using
      identities: PostgresIdentities): Result[Candidate] =
    for
      manual <- EitherT.liftF(sql"""
        SELECT EXISTS(SELECT 1 FROM series_radar_candidates WHERE id = ${identities.lookup(
          Entity.RadarCandidates,
          id
        )} AND game_title_id = ${identities.lookup(Entity.GameTitles, title.value)}
          AND origin_kind = 'manual' AND status IN ('ready','unavailable','failed'))
      """.query[Boolean].unique)
      candidate <- if manual then candidateById(title, id) else readyCandidate(title, id)
      _ <- EitherT.liftF(sql"""
        UPDATE series_radar_candidates SET status = CASE WHEN basis_id IS NULL THEN 'pending' ELSE 'ready' END,
          safe_failure_code = NULL, updated_at = now() WHERE id = ${identities.lookup(
          Entity.RadarCandidates,
          id
        )} AND game_title_id = ${identities.lookup(Entity.GameTitles, title.value)}
      """.update.run).void
    yield candidate

  private def insertCandidate(
      id: String,
      title: GameTitleId,
      basis: Option[String],
      account: AccountId,
      at: Instant
  )(using identities: PostgresIdentities)
      : Result[Unit] = EitherT.liftF(for
    allocated <- identities.newId(id)
    titleRef <- identities.requireReference(Entity.GameTitles, title.value)
    basisRef <- identities.requireReference(Entity.RadarBases, basis)
    _ <- sql"""
    INSERT INTO series_radar_candidates
      (${identities.idColumns}, game_title_id ${identities.legacyColumn("game_title_id")}, basis_id,
       origin_kind, saved_by, saved_by_display_name, status, created_at, updated_at)
    VALUES ($allocated, $titleRef ${identities.legacyValue(title.value)}, $basisRef,
      ${if basis.nonEmpty then "restore" else "generated"}, $account,
      (SELECT display_name FROM momo_login_accounts WHERE id = ${identities.lookup(
        Entity.Accounts,
        account.value
      )}), 'pending', $at, $at)
  """.update.run.void
  yield ())

  private def prepareCandidate(
      id: String,
      title: GameTitleId,
      basis: Option[String],
      account: AccountId,
      at: Instant,
      retrying: Boolean
  )(using identities: PostgresIdentities): Result[Unit] =
    if !retrying then insertCandidate(id, title, basis, account, at)
    else
      for
        candidate <- candidateById(title, id)
        _ <- require(candidate.status == "failed", "Only a failed candidate can be retried.")
        _ <- EitherT.liftF(sql"""
        UPDATE series_radar_candidates
        SET status = 'pending', basis_id = ${identities.lookup(
            Entity.RadarBases,
            basis
          )}, result = NULL,
            safe_failure_code = NULL, updated_at = $at
        WHERE id = ${identities.lookup(
            Entity.RadarCandidates,
            id
          )} AND game_title_id = ${identities.lookup(Entity.GameTitles, title.value)}
      """.update.run)
      yield ()

  private def insertPreview(
      id: String,
      title: GameTitleId,
      candidate: String,
      state: TitleState,
      at: Instant
  )(using identities: PostgresIdentities)
      : Result[Unit] = EitherT.liftF(for
    allocated <- identities.newId(id)
    titleRef <- identities.requireReference(Entity.GameTitles, title.value)
    candidateRef <- identities.requireReference(Entity.RadarCandidates, candidate)
    basisRef <- identities.requireReference(Entity.RadarBases, state.currentBasisId)
    _ <- sql"""
    INSERT INTO series_radar_previews
      (${identities.idColumns}, game_title_id, candidate_id, before_basis_id, input_revision, status, created_at, updated_at)
    VALUES ($allocated, $titleRef, $candidateRef, $basisRef, ${state.inputRevision}, 'pending', $at, $at)
  """.update.run.void
  yield ())

  private def insertOperation(
      command: Command,
      account: AccountId,
      keyHash: String,
      fingerprint: String,
      id: String,
      at: Instant,
      candidateId: Option[String],
      previewId: Option[String],
      basisId: Option[String],
      origin: Option[String],
      status: String,
  )(using identities: PostgresIdentities): Result[SeriesPlayerRadarOperation] =
    val finished = Option.when(status == "succeeded")(at)
    EitherT.liftF(for
      allocated <- identities.newId(id)
      titleRef <- identities.requireReference(Entity.GameTitles, command.gameTitleId.value)
      candidateRef <- identities.requireReference(Entity.RadarCandidates, candidateId)
      previewRef <- identities.requireReference(Entity.RadarPreviews, previewId)
      basisRef <- identities.requireReference(Entity.RadarBases, basisId)
      originRef <- identities.retainedValue(Entity.RadarOperations, origin)
      accountRef <- identities.retainedValue(Entity.Accounts, account.value)
      _ <- sql"""
      INSERT INTO series_radar_operations
        (${identities.idColumns}, game_title_id ${identities.legacyColumn(
          "game_title_id"
        )}, kind, status, candidate_id, preview_id, basis_id,
         origin_operation_id ${identities.legacyColumn(
          "origin_operation_id"
        )}, requested_by ${identities.legacyColumn(
          "requested_by"
        )}, requested_by_display_name, idempotency_key_hash, request_fingerprint,
         requested_at, finished_at, updated_at)
      VALUES ($allocated, $titleRef ${identities.legacyValue(
          command.gameTitleId.value
        )}, ${command.kind.wire}, $status,
        $candidateRef, $previewRef, $basisRef, $originRef ${identities.legacyValue(
          origin
        )}, $accountRef ${identities.legacyValue(account.value)},
        (SELECT display_name FROM momo_login_accounts WHERE id = ${identities.lookup(
          Entity.Accounts,
          account.value
        )}), $keyHash, $fingerprint,
        $at, $finished, $at)
    """.update.run
    yield ()).as(SeriesPlayerRadarOperation(
      id,
      command.gameTitleId,
      command.kind.wire,
      status,
      candidateId,
      previewId,
      basisId,
      origin,
      None,
      at,
      finished
    ))

  private def markPending(title: GameTitleId)(using identities: PostgresIdentities): Result[Unit] =
    EitherT.liftF(sql"""
    UPDATE series_analysis_title_states SET pending_work = true, updated_at = now()
    WHERE game_title_id = ${identities.lookup(Entity.GameTitles, title.value)}
  """.update.run *> PostgresSeriesAnalysisJobTransitions.bindQueuedRadar(title))

  /** A cancellation can precede job materialization, so the intent must outlive its radar operation. */
  private def reserveRecovery(title: GameTitleId, operationId: String)(using
      identities: PostgresIdentities): Result[Unit] =
    val requestId = s"radar-recovery:$operationId"
    EitherT.liftF(for
      allocated <- identities.structuredId(Entity.AnalysisRequests, requestId)
      _ <- sql"""
      INSERT INTO series_analysis_job_requests
        (${identities.idColumns}, game_title_id ${identities.legacyColumn(
          "game_title_id"
        )}, input_revision, algorithm_version, artifact_schema_version,
         validation_contract_id, trigger, status)
      SELECT $allocated, game_title_id ${identities.legacyValue(
          title.value
        )}, input_revision, algorithm_version,
        artifact_schema_version, validation_contract_id, 'manual', 'pending'
      FROM series_analysis_title_states WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          title.value
        )}
      ON CONFLICT (id) DO NOTHING
    """.update.run.void
    yield ())

  private def require(condition: Boolean, detail: String): Result[Unit] =
    EitherT.cond[ConnectionIO](condition, (), AppError.Conflict(detail))

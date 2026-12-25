package momo.api.adapters.postgres

import java.time.Instant

import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.domain.ids.{AccountId, GameTitleId}

private[postgres] object PostgresSeriesAnalysisRequestSupport:
  final case class OperationRow(
      id: String,
      acceptedAt: Instant,
      targetCount: Int,
      gameTitleId: Option[GameTitleId],
  )
  final case class DesiredRow(
      inputRevision: Long,
      algorithmVersion: String,
      artifactSchemaVersion: Int,
      validationContractId: Option[String],
  )
  final case class ActiveJobRow(id: String, status: String, workKind: String)

  def lockAndFindOperation(
      requestedBy: AccountId,
      endpoint: String,
      idempotencyKeyHash: String,
  )(using identities: PostgresIdentities): ConnectionIO[Option[OperationRow]] =
    // Serialize an account's manual acceptance before taking any title/job locks. Keep lookup in
    // a separate statement so READ COMMITTED sees an operation committed by the previous owner.
    sql"SELECT pg_advisory_xact_lock(hashtext(${requestedBy.value}), 4)".query[Unit].unique *>
      sql"""
    SELECT ${identities.wireId("op")}, accepted_at, target_count, ${identities.retainedColumn(
          "op",
          "game_title_id"
        )}
    FROM series_analysis_operation_requests op
    WHERE requested_by_account_id = ${identities.lookup(Entity.Accounts, requestedBy.value)}
      AND endpoint = $endpoint
      AND idempotency_key_hash = $idempotencyKeyHash
  """.query[OperationRow].option

  def insertManualJob(
      jobId: String,
      gameTitleId: GameTitleId,
      version: DesiredRow,
      acceptedAt: Instant,
  )(using identities: PostgresIdentities): ConnectionIO[Unit] =
    for
      allocated <- identities.newId(jobId)
      title <- identities.requireReference(Entity.GameTitles, gameTitleId.value)
      _ <- sql"""
    INSERT INTO series_analysis_jobs (
      ${identities.idColumns}, game_title_id, input_revision, algorithm_version,
      artifact_schema_version, validation_contract_id,
      status, trigger, requested_at, available_at
    ) VALUES (
      $allocated, $title, ${version.inputRevision}, ${version.algorithmVersion},
      ${version.artifactSchemaVersion}, ${version.validationContractId},
      'queued', 'manual', $acceptedAt, $acceptedAt
    )
  """.update.run.void
    yield ()

end PostgresSeriesAnalysisRequestSupport

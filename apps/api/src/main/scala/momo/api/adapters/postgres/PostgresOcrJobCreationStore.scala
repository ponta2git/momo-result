package momo.api.adapters.postgres

import cats.MonadThrow
import cats.data.EitherT
import cats.effect.Async
import cats.syntax.all.*
import doobie.*
import doobie.implicits.*
import doobie.postgres.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.domain.ids.MatchDraftId
import momo.api.domain.{
  MatchDraftStatus,
  OcrJobInput,
  OcrJobStatus,
  OcrSubmission,
  OcrSubmissionMember,
  ScreenType
}
import momo.api.errors.{AppError, AppException}
import momo.api.ports.storage.{Sha256Hex, SourceImageObjectKey}
import momo.api.repositories.OcrJobCreationStore.OcrJobCreationRejection
import momo.api.repositories.{
  MatchDraftAttachmentResult,
  OcrJobAcceptance,
  OcrJobCreationPlan,
  OcrJobCreationStore,
  SourceImageStatus,
  StoredOcrJob
}

final class PostgresOcrJobCreationStore[F[_]: Async](
    transactor: Transactor[F],
    identities: PostgresIdentities = PostgresIdentities.Legacy
) extends OcrJobCreationStore[F]:
  private given ids: PostgresIdentities = identities
  private final case class SourceImageGuardRow(
      owner: momo.api.domain.ids.AccountId,
      idempotencyHash: String,
      status: SourceImageStatus,
      objectKey: SourceImageObjectKey,
      sha256: Option[Sha256Hex],
      byteLength: Option[Long],
      mediaType: Option[String],
  )

  override def store(plan: OcrJobCreationPlan): F[OcrJobCreationStore.OcrJobCreationResult] =
    val input = plan.input
    val program =
      for
        draftOwner <-
          sql"SELECT ${ids.wireReference(Entity.Accounts, fr"match_drafts.created_by_account_id")} FROM match_drafts WHERE id = ${ids.lookup(Entity.MatchDrafts, plan.matchDraftId.value)} FOR UPDATE"
            .query[momo.api.domain.ids.AccountId].option
        _ <- PostgresOcrSubmissions.lock(plan.submission.submissionId)
        submission <- PostgresOcrSubmissions.read(plan.submission.submissionId)
        member =
          for
            saved <- submission if saved.ownerAccountId == plan.submission.ownerAccountId &&
              saved.matchDraftId == plan.matchDraftId
            image <- saved.member(input.requestedScreenType)
          yield (saved, image)
        result <- member match
          case Some((_, OcrSubmissionMember(_, OcrSubmissionMember.Outcome.Registered(jobId)))) =>
            PostgresOcrJobs.alg.findAcceptance(jobId).map(_.filter(_.imageId == input.imageId)
              .map(StoredOcrJob(_, false)).toRight(OcrJobCreationRejection.SubmissionRejected))
          case Some((saved, OcrSubmissionMember(image, OcrSubmissionMember.Outcome.Pending)))
              if draftOwner.contains(plan.submission.ownerAccountId) && saved.status == "open" =>
            registerPending(plan, saved, image)
          case _ =>
            OcrJobCreationRejection.SubmissionRejected.asLeft[StoredOcrJob].pure[ConnectionIO]
      yield result
    program.transact(transactor)

  private def registerPending(
      plan: OcrJobCreationPlan,
      submission: OcrSubmission,
      member: OcrSubmissionMember.Input,
  ): ConnectionIO[OcrJobCreationStore.OcrJobCreationResult] =
    val input = plan.input
    (for
      _ <- EitherT(attachmentGuard(plan.matchDraftId, input.requestedScreenType))
      _ <- EitherT(sourceImageGuard(plan, member))
      // Replays never take this gate. Acquire it after all draft, submission and image locks.
      _ <- EitherT.liftF(
        sql"""SELECT pg_advisory_xact_lock(hashtext('momo:ocr_jobs:active_limit')::bigint)"""
          .query[Unit].unique
      )
      // Waiting on the gate can cross the deadline. Check the database clock and active count afterwards.
      currentTime <- EitherT.liftF(sql"SELECT clock_timestamp()".query[java.time.Instant].unique)
      _ <- EitherT.cond[ConnectionIO](
        submission.canAdmit(input.requestedScreenType, currentTime),
        (),
        OcrJobCreationRejection.SubmissionRejected
      )
      _ <- EitherT(activeLimitGuard(plan.activeJobLimit))
      _ <- EitherT.liftF(PostgresOcrDrafts.alg.create(plan.initialDraft))
      job <- EitherT.liftF(PostgresOcrJobs.createQueued(plan))
      _ <- EitherT.liftF(attachMatchDraft(plan))
      _ <- EitherT.liftF(sql"""UPDATE ocr_submission_members
        SET status = 'registered', job_id = ${ids.lookup(Entity.OcrJobs, input.jobId.value)}
        WHERE submission_id = ${ids.lookup(Entity.OcrSubmissions, plan.submission.submissionId)}
          AND screen_type = ${input.requestedScreenType} AND status = 'pending'""".update.run)
    yield StoredOcrJob(OcrJobAcceptance.fromJob(job), true)).value

  private def sourceImageGuard(
      plan: OcrJobCreationPlan,
      member: OcrSubmissionMember.Input,
  ): ConnectionIO[Either[OcrJobCreationRejection, Unit]] =
    sql"""
      SELECT ${ids.wireReference(
        Entity.Accounts,
        fr"source_images.owner_account_id"
      )}, idempotency_key_hash, status, object_key, sha256_hex, byte_length::bigint, media_type
      FROM source_images
      WHERE id = ${ids.lookup(Entity.SourceImages, plan.input.imageId.value)}
      FOR UPDATE
    """.query[SourceImageGuardRow].option.flatMap {
      case Some(row) =>
        val matchesMember = row.owner == plan.submission.ownerAccountId &&
          row.idempotencyHash == member.uploadIdempotencyKeyHash &&
          row.sha256.exists(_.value == member.imageSha256) &&
          row.byteLength.contains(member.imageByteLength.toLong)
        val result: Either[OcrJobCreationRejection, Unit] =
          if !matchesMember then Left(OcrJobCreationRejection.SubmissionRejected)
          else
            row match
              case SourceImageGuardRow(
                    _,
                    _,
                    SourceImageStatus.Available,
                    objectKey,
                    Some(sha256),
                    Some(byteLength),
                    Some(mediaType),
                  )
                  if sourceMetadataMatches(plan.input, objectKey, sha256, byteLength, mediaType) =>
                Right(())
              case SourceImageGuardRow(_, _, SourceImageStatus.Available, _, _, _, _) =>
                Left(OcrJobCreationRejection.InvalidPlan)
              case _ => Left(OcrJobCreationRejection.SourceImageUnavailable(plan.input.imageId))
        result.pure[ConnectionIO]
      case None =>
        Left(OcrJobCreationRejection.SourceImageUnavailable(plan.input.imageId)).pure[ConnectionIO]
    }

  private def sourceMetadataMatches(
      input: OcrJobInput,
      objectKey: SourceImageObjectKey,
      sha256: Sha256Hex,
      byteLength: Long,
      mediaType: String,
  ): Boolean =
    input.imageLocation.value == objectKey.value &&
      input.imageSha256 == sha256.value &&
      input.imageByteLength == byteLength &&
      input.imageMediaType == mediaType

  private def activeLimitGuard(
      activeJobLimit: Int
  ): ConnectionIO[Either[OcrJobCreationRejection, Unit]] =
    // READ COMMITTED takes a snapshot per statement. Count only after acquiring the lock,
    // so a creator that waited sees the preceding creator's committed job.
    sql"""
        SELECT COUNT(*)
        FROM ocr_jobs
        WHERE status = ${OcrJobStatus.Queued}
           OR status = ${OcrJobStatus.Running}
      """.query[Long].unique.flatMap { active =>
      if active >= activeJobLimit.toLong then
        OcrJobCreationRejection.ActiveJobLimitExceeded(activeJobLimit).asLeft.pure[ConnectionIO]
      else ().asRight[OcrJobCreationRejection].pure[ConnectionIO]
    }

  private def attachmentGuard(
      draftId: MatchDraftId,
      screenType: ScreenType,
  ): ConnectionIO[Either[OcrJobCreationRejection, Unit]] = slotDraftColumn(screenType) match
    case None => OcrJobCreationRejection.MatchDraftAttachmentRejected(draftId).asLeft
        .pure[ConnectionIO]
    case Some(slotDraftColumn) =>
      val query =
        fr"""
        SELECT 1
        FROM match_drafts
        WHERE id = ${ids.lookup(Entity.MatchDrafts, draftId.value)}
          AND status <> ${MatchDraftStatus.Confirmed}
          AND status <> ${MatchDraftStatus.Cancelled}
          AND (
      """ ++ slotDraftColumn ++ fr""" IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM ocr_jobs existing
            WHERE existing.draft_id = """ ++ slotDraftColumn ++ fr"""
              AND existing.status IN (${OcrJobStatus.Queued}, ${OcrJobStatus.Running})
          )
        )
        FOR UPDATE
      """
      query.query[Int].option.map {
        case Some(_) => ().asRight
        case None =>
          OcrJobCreationRejection.MatchDraftAttachmentRejected(draftId).asLeft
      }

  private def attachMatchDraft(plan: OcrJobCreationPlan): ConnectionIO[Unit] =
    PostgresMatchDrafts.alg.attachOcrArtifacts(
      draftId = plan.matchDraftId,
      screenType = plan.input.requestedScreenType,
      sourceImageId = plan.input.imageId,
      ocrDraftId = plan.input.draftId,
      updatedAt = plan.createdAt,
    ).flatMap {
      case MatchDraftAttachmentResult.Attached => MonadThrow[ConnectionIO].unit
      case MatchDraftAttachmentResult.NotAttachable =>
        MonadThrow[ConnectionIO].raiseError(AppException(AppError.Internal(
          "match draft OCR attachment was rejected after preflight."
        )))
    }

  private def slotDraftColumn(screenType: ScreenType): Option[Fragment] = screenType match
    case ScreenType.TotalAssets => Some(fr"match_drafts.total_assets_draft_id")
    case ScreenType.Revenue => Some(fr"match_drafts.revenue_draft_id")
    case ScreenType.IncidentLog => Some(fr"match_drafts.incident_log_draft_id")
    case ScreenType.Auto => None

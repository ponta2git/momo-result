package momo.api.integration

import java.time.Instant

import cats.effect.IO
import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.adapters.postgres.{
  PostgresMatchDraftCancellation,
  PostgresMatchDraftCancellationRepository
}
import momo.api.domain.MatchDraftStatus
import momo.api.domain.ids.{AccountId, ImageId, MatchDraftId}
import momo.api.repositories.MatchDraftCancellationResult

final class PostgresMatchDraftCancellationRepositorySpec extends IntegrationSuite:

  private val now = Instant.parse("2026-05-20T10:05:00Z")
  private val draftId = MatchDraftId.unsafeFromString("match-draft-cancel-atomic")
  private val imageId = ImageId.unsafeFromString("image-cancel-atomic")
  private val jobId = "ocr-job-cancel"
  private val ocrDraftId = "ocr-draft-cancel"
  private val owner = AccountId.unsafeFromString("account_ponta")

  private def repo = PostgresMatchDraftCancellationRepository[IO](transactor)

  test("cancelDraftAndQueuedOcrJobs deletes the draft and cancels queued OCR jobs atomically"):
    for
      _ <- seedOcrDraft("ocr_running", "queued")
      _ <- ResultNotificationFixture.seed("match_draft", draftId.value, now).transact(transactor)
      result <- repo.cancelDraftAndQueuedOcrJobs(draftId, now, owner)
      draftExists <- matchDraftExists
      jobStatus <- ocrJobStatus
      sourceStatus <- sourceImageStatus
      notification <- ResultNotificationFixture.state(transactor)
    yield
      assertEquals(result, MatchDraftCancellationResult.Cancelled)
      assertEquals(draftExists, false)
      assertEquals(jobStatus, "cancelled")
      assertEquals(sourceStatus, "DELETE_PENDING")
      assertEquals(notification, ResultNotificationFixture.cancelled("draft_unavailable"))

  test("cancelDraftAndQueuedOcrJobs keeps terminal drafts and their OCR jobs unchanged"):
    for
      _ <- seedOcrDraft("cancelled", "queued")
      result <- repo.cancelDraftAndQueuedOcrJobs(draftId, now, owner)
      draftExists <- matchDraftExists
      jobStatus <- ocrJobStatus
      imageStatus <- sourceImageStatus
    yield
      assertEquals(result, MatchDraftCancellationResult.NotCancellable(MatchDraftStatus.Cancelled))
      assertEquals(draftExists, true)
      assertEquals(jobStatus, "queued")
      assertEquals(imageStatus, "AVAILABLE")

  test("cancelling a draft preserves its running OCR job and source image"):
    for
      _ <- seedOcrDraft("ocr_running", "running")
      result <- repo.cancelDraftAndQueuedOcrJobs(draftId, now, owner)
      draftExists <- matchDraftExists
      jobStatus <- ocrJobStatus
      imageStatus <- sourceImageStatus
    yield
      assertEquals(result, MatchDraftCancellationResult.Cancelled)
      assert(!draftExists)
      assertEquals(jobStatus, "running")
      assertEquals(imageStatus, "AVAILABLE")

  test(
    "another account cannot delete a draft, cancel its job, or retire its image and notification"
  ):
    for
      _ <- seedOcrDraft("ocr_running", "queued")
      _ <- ResultNotificationFixture.seed("match_draft", draftId.value, now).transact(transactor)
      notificationBefore <- ResultNotificationFixture.state(transactor)
      result <-
        repo.cancelDraftAndQueuedOcrJobs(draftId, now, AccountId.unsafeFromString("account_eu"))
      draftExists <- matchDraftExists
      jobStatus <- ocrJobStatus
      imageStatus <- sourceImageStatus
      notificationAfter <- ResultNotificationFixture.state(transactor)
    yield
      assertEquals(result, MatchDraftCancellationResult.Forbidden)
      assert(draftExists)
      assertEquals(jobStatus, "queued")
      assertEquals(imageStatus, "AVAILABLE")
      assertEquals(notificationAfter, notificationBefore)

  test(
    "a failure after cancellation rolls back the draft, image retirement, and notification parts"
  ):
    for
      _ <- insertOcrSourceImage(imageId.value, now)
      _ <- insertMatchDraft("draft_ready", Some(imageId.value), None)
      _ <- ResultNotificationFixture.seed("match_draft", draftId.value, now).transact(transactor)
      before <- ResultNotificationFixture.state(transactor)
      result <-
      (PostgresMatchDraftCancellation.cancelDraftAndQueuedOcrJobs(draftId, now, owner) *>
        new IllegalStateException("abort source command").raiseError[ConnectionIO, Unit])
        .transact(transactor).attempt
      exists <- matchDraftExists
      imageStatus <- sourceImageStatus
      after <- ResultNotificationFixture.state(transactor)
    yield
      assertEquals(result.left.map(_.getMessage), Left("abort source command"))
      assertEquals(exists, true)
      assertEquals(imageStatus, "AVAILABLE")
      assertEquals(after, before)

  test(
    "source deletion remains uncommitted while its notification cancellation waits for the gate"
  ):
    for
      _ <- insertMatchDraft("draft_ready", None, None)
      _ <- ResultNotificationFixture.seed("match_draft", draftId.value, now).transact(transactor)
      (_, result) <- commitWhileBlocked(
        xa => sql"SELECT pg_advisory_xact_lock(19790514, 1)".query[Unit].unique.transact(xa),
        repo.cancelDraftAndQueuedOcrJobs(draftId, now, owner),
        whileBlocked = matchDraftExists.map(exists => assert(exists)),
      )
      after <- matchDraftExists
      notification <- ResultNotificationFixture.state(transactor)
    yield
      assertEquals(after, false)
      assertEquals(result, MatchDraftCancellationResult.Cancelled)
      assertEquals(notification, ResultNotificationFixture.cancelled("draft_unavailable"))

  private def seedOcrDraft(draftStatus: String, jobStatus: String): IO[Unit] =
    for
      _ <- insertOcrSourceImage(imageId.value, now)
      _ <- sql"""
        INSERT INTO ocr_drafts (
          id, job_id, requested_screen_type, payload_json, warnings_json, timings_ms_json,
          created_at, updated_at
        ) VALUES (
          $ocrDraftId, $jobId, 'total_assets', '{}', '[]', '{}', $now, $now
        )
      """.update.run.transact(transactor)
      _ <-
        sql"""
        INSERT INTO ocr_jobs (
          id, draft_id, image_id, image_path, source_image_id, input_snapshot, requested_screen_type, status,
          attempt_count, created_at, updated_at
        ) VALUES (
          $jobId, $ocrDraftId, $imageId, '/tmp/cancel.png', $imageId, '{"schemaVersion":"2"}'::jsonb, 'total_assets',
          $jobStatus, 0, $now, $now
        )
      """.update.run.transact(transactor)
      _ <- insertMatchDraft(draftStatus, Some(imageId.value), Some(ocrDraftId))
    yield ()

  private def insertMatchDraft(
      status: String,
      totalAssetsImageId: Option[String],
      totalAssetsDraftId: Option[String],
  ): IO[Int] = sql"""
    INSERT INTO match_drafts (
      id, created_by_account_id, created_by_member_id, status,
      total_assets_image_id, total_assets_draft_id, created_at, updated_at
    ) VALUES (
      $draftId, $owner, 'member_ponta', $status,
      $totalAssetsImageId, $totalAssetsDraftId, $now, $now
    )
  """.update.run.transact(transactor)

  private def matchDraftExists: IO[Boolean] = sql"""
    SELECT EXISTS(SELECT 1 FROM match_drafts WHERE id = $draftId)
  """.query[Boolean].unique.transact(transactor)

  private def ocrJobStatus: IO[String] = sql"""
    SELECT status FROM ocr_jobs WHERE id = $jobId
  """.query[String].unique.transact(transactor)

  private def sourceImageStatus: IO[String] = sql"""
    SELECT status FROM source_images WHERE id = $imageId
  """.query[String].unique.transact(transactor)
end PostgresMatchDraftCancellationRepositorySpec

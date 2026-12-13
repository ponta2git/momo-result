package momo.api.integration
import java.sql.Connection
import java.time.Instant

import scala.concurrent.duration.*

import cats.effect.{Deferred, IO, Resource}
import cats.syntax.all.*
import io.circe.Json
import org.postgresql.util.PSQLException
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.circe.jsonb.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.log4cats.LoggerFactory
import org.typelevel.log4cats.noop.NoOpFactory

import momo.api.adapters.postgres.{
  PostgresMatchDraftsRepository,
  PostgresOcrDraftsRepository,
  PostgresOcrJobCreationStore,
  PostgresOcrJobsRepository,
  PostgresOcrSubmissionsRepository,
  PostgresSourceImagesRepository
}
import momo.api.adapters.storage.objectstore.ObjectBackedImageStore
import momo.api.codec.OcrHintsCodec
import momo.api.domain.ids.*
import momo.api.domain.{OcrJobInput, *}
import momo.api.ports.storage.{
  ImageUpload,
  Sha256Hex,
  SourceImageIdempotencyHash,
  SourceImageObjectFailure,
  SourceImageObjectKey
}
import momo.api.repositories.OcrJobCreationStore.OcrJobCreationRejection
import momo.api.repositories.contract.OcrJobCreationStoreContract
import momo.api.repositories.contract.OcrJobCreationStoreContract.{CreationFixture, CreationState}
import momo.api.repositories.{
  OcrJobCreationPlan,
  OcrJobCreationStore,
  OcrJobSubmissionBinding,
  SourceImageDeleteResult,
  SourceImageQuota,
  SourceImageReservation,
  SourceImageStatus
}
import momo.api.testing.{JsonSchemaAssertions, RecordingSourceImageObjectStorage, TestImages}
import momo.api.usecases.ocr.{CreateOcrJob, CreateOcrJobCommand, OcrAdmissionGuard}

final class PostgresOcrJobCreationStoreSpec
    extends IntegrationSuite with JsonSchemaAssertions with OcrJobCreationStoreContract:

  private def now = Instant.parse("2026-05-08T10:00:00Z")
  private def jobId = OcrJobId.unsafeFromString("job-snapshot-1")
  private def draftId = OcrDraftId.unsafeFromString("draft-snapshot-1")
  private def imageId = ImageId.unsafeFromString("img-snapshot-1")
  private def imageSha256 = "a" * 64
  private def imageObjectKey = SourceImageObjectKey.forImage(imageId, "png")
    .fold(fail(_), identity)

  private def repo = PostgresOcrJobCreationStore[IO](transactor)
  private def sourceImages = PostgresSourceImagesRepository[IO](transactor)

  override protected def freshCreationFixture(admissionDeadline: Instant): IO[CreationFixture] =
    for
      _ <- prepareMatchDraft
      _ <- prepareSourceImage
      _ <- sql"""UPDATE ocr_submissions SET admission_deadline = $admissionDeadline
        WHERE id = '00000000-0000-4000-8000-000000000001'""".update.run.transact(transactor)
    yield CreationFixture(
      repo,
      plan(activeJobLimit = 12),
      for
        savedJob <- PostgresOcrJobsRepository[IO](transactor).find(jobId)
        savedDraft <- PostgresOcrDraftsRepository[IO](transactor).find(draftId)
        sourceDraft <- PostgresMatchDraftsRepository[IO](transactor).find(matchDraftId)
        submission <- PostgresOcrSubmissionsRepository[IO](transactor).find(
          "00000000-0000-4000-8000-000000000001",
          AccountId.unsafeFromString("account_ponta"),
        )
      yield CreationState(savedJob, savedDraft, sourceDraft, submission),
    )

  private def matchDraftId = MatchDraftId.unsafeFromString("match-draft-ocr-create")
  private def prepareMatchDraft: IO[Unit] = prepareMatchDraft(imageSha256, 128)

  private def prepareMatchDraft(sha256: String, byteLength: Int): IO[Unit] = sql"""
    INSERT INTO match_drafts (id, created_by_account_id, status, created_at, updated_at)
    VALUES (${matchDraftId.value}, 'account_ponta', 'draft_ready', $now, $now)
  """.update.run.transact(transactor).void *> prepareSubmission(sha256, byteLength)

  private def prepareSubmission(sha256: String, byteLength: Int): IO[Unit] = (
    sql"""INSERT INTO ocr_submissions
      (id, owner_account_id, match_draft_id, ocr_hints_json, status, admission_deadline, created_at)
      VALUES ('00000000-0000-4000-8000-000000000001', 'account_ponta', ${matchDraftId.value},
        '{"knownPlayerAliases":[],"computerPlayerAliases":[]}'::jsonb, 'open', clock_timestamp() + interval '10 minutes', $now)""".update.run *>
      sql"""INSERT INTO ocr_submission_members
      (submission_id, screen_type, upload_idempotency_key_hash, image_sha256_hex, image_byte_length, status)
      VALUES ('00000000-0000-4000-8000-000000000001', 'total_assets',
        ${SourceImageIdempotencyHash.uniqueFor(
          imageId
        ).value}, $sha256, $byteLength, 'pending')""".update.run
  ).transact(transactor).void

  test("new OCR jobs wait for image storage; recovery and replay create one job"):
    given LoggerFactory[IO] = NoOpFactory[IO]
    val png = TestImages.png1x1
    val owner = AccountId.unsafeFromString("account_ponta")
    val command =
      CreateOcrJobCommand(imageId, ScreenType.TotalAssets, "00000000-0000-4000-8000-000000000001")
    val jobs = PostgresOcrJobsRepository[IO](transactor)
    val persistedJobCount = sql"SELECT COUNT(*) FROM ocr_jobs".query[Long].unique
      .transact(transactor)
    for
      _ <- prepareMatchDraft(Sha256Hex.digest(png).value, png.length)
      objects <- RecordingSourceImageObjectStorage.create
      images = ObjectBackedImageStore[IO](
        sourceImages,
        objects,
        IO.pure(imageId),
        IO.pure(now),
        SourceImageQuota(10, Long.MaxValue)
      )
      _ <- images.save(owner, ImageUpload.copyOf(png, Some("image/png")), None)
        .flatMap(_.fold(error => fail(s"unexpected upload failure: $error"), IO.pure))
      create = CreateOcrJob[IO](
        images,
        repo,
        PostgresMatchDraftsRepository[IO](transactor),
        PostgresOcrSubmissionsRepository[IO](transactor),
        jobs,
        OcrAdmissionGuard.allowAll[IO],
        IO.pure(now),
        IO.pure(jobId),
        IO.pure(draftId),
        IO.pure(Map.empty),
        12
      )
      _ <- objects.failNextGet(SourceImageObjectFailure.Unavailable)
      offline <- create.run(command, None, owner)
      countBefore <- persistedJobCount
      recovered <- create.run(command, None, owner)
      _ <- objects.failNextGet(SourceImageObjectFailure.Unavailable)
      replayed <- create.run(command, None, owner)
      countAfter <- persistedJobCount
    yield
      assertEquals(offline.left.toOption.map(_.code), Some("SERVICE_UNAVAILABLE"))
      assertEquals(countBefore, 0L)
      assertEquals(recovered.map(_.id), Right(jobId))
      assertEquals(replayed, recovered)
      assertEquals(countAfter, 1L)

  private def enqueueRequest: OcrJobInput = OcrJobInput(
    jobId = jobId,
    draftId = draftId,
    imageId = imageId,
    imageLocation = StoredImageLocation.unsafeFromString(imageObjectKey.value),
    imageSha256 = imageSha256,
    imageByteLength = 128,
    imageMediaType = "image/png",
    requestedScreenType = ScreenType.TotalAssets,
    hints = OcrJobHints(
      gameTitle = Some("桃鉄2"),
      layoutFamily = Some("momotetsu_2"),
      knownPlayerAliases =
        List(PlayerAliasHint(MemberId.unsafeFromString("member-ponta"), List("ぽんた", "ぽんた社長"))),
      computerPlayerAliases = List("さくま"),
    ),
    requestId = Some("req-snapshot-1"),
  )

  test("store inserts OCR records and immutable input snapshot in one transaction"):
    for
      result <- store(plan(activeJobLimit = 12))
      row <- sql"""
        SELECT input_snapshot, num_nonnulls(
          detected_screen_type, worker_id, failure_code, failure_message, failure_retryable,
          failure_user_action, started_at, finished_at, duration_ms
        )
        FROM ocr_jobs WHERE id = ${jobId.value}
      """.query[(Json, Int)].unique.transact(transactor)
    yield
      val (snapshot, executionMetadataFields) = row
      assertEquals(result.map(_.created), Right(true))
      assertEquals(executionMetadataFields, 0)
      assertOcrJobInputSnapshotSchemaValid(snapshot)
      assertEquals(
        snapshot.as[Map[String, String]],
        Right(Map(
          "schemaVersion" -> "2",
          "jobId" -> jobId.value,
          "draftId" -> draftId.value,
          "sourceImageId" -> imageId.value,
          "imageObjectKey" -> imageObjectKey.value,
          "sha256" -> imageSha256,
          "byteLength" -> "128",
          "mediaType" -> "image/png",
          "requestedScreenType" -> "total_assets",
          "ocrHintsJson" -> OcrHintsCodec.encode(enqueueRequest.hints),
          "requestId" -> "req-snapshot-1",
        ))
      )

  test("job creation rechecks the source draft creator while holding its write lock"):
    for
      _ <- prepareMatchDraft
      _ <- prepareSourceImage
      _ <- sql"""UPDATE match_drafts SET created_by_account_id = 'account_eu'
        WHERE id = ${matchDraftId.value}""".update.run.transact(transactor)
      result <- repo.store(plan(activeJobLimit = 12))
      counts <- sql"""
        SELECT (SELECT count(*) FROM ocr_jobs WHERE id = ${jobId.value}),
               (SELECT count(*) FROM ocr_drafts WHERE id = ${draftId.value}),
               (SELECT count(*) FROM ocr_jobs WHERE id = ${jobId.value} AND input_snapshot IS NOT NULL)
      """.query[(Long, Long, Long)].unique.transact(transactor)
    yield
      assertEquals(result, Left(OcrJobCreationRejection.SubmissionRejected))
      assertEquals(counts, (0L, 0L, 0L))

  test("active admission observes a creator that commits while it waits for the limit lock"):
    for
      _ <- prepareMatchDraft
      _ <- prepareSourceImage
      locked <- Deferred[IO, Int]
      release <- Deferred[IO, Unit]
      competing <- holdOcrReferenceTransaction(
        locked,
        release,
        Some(OcrJobId.unsafeFromString("competing-ocr-job")),
      ).start
      backend <- locked.get
      creation <- repo.store(plan(activeJobLimit = 1)).start
      _ <- awaitBackendBlockedBy(backend)
      _ <- release.complete(())
      _ <- competing.joinWithNever
      result <- creation.joinWithNever
      counts <- sql"""
        SELECT (SELECT count(*) FROM ocr_jobs WHERE status IN ('queued', 'running')),
               (SELECT count(*) FROM ocr_drafts WHERE id = ${draftId.value}),
               (SELECT count(*) FROM ocr_jobs WHERE id = ${jobId.value} AND input_snapshot IS NOT NULL)
      """.query[(Long, Long, Long)].unique.transact(transactor)
    yield
      assertActiveLimit(result, 1)
      assertEquals(counts, (1L, 0L, 0L))

  test(
    "a duplicate job ID rolls back the inserted OCR draft and preserves the submission and slot"
  ):
    for
      time <- IO.realTimeInstant
      fixture <- freshCreationFixture(time.plusSeconds(3600))
      _ <- sql"""INSERT INTO ocr_jobs (
        id, draft_id, image_id, image_path, source_image_id, requested_screen_type,
        status, attempt_count, finished_at, created_at, updated_at
      ) VALUES (
        ${jobId.value}, 'previous-draft', ${imageId.value}, ${imageObjectKey.value}, ${imageId.value},
        'total_assets', 'cancelled', 0, $now, $now, $now
      )""".update.run.transact(transactor)
      before <- fixture.readState
      result <- repo.store(fixture.plan).attempt
      after <- fixture.readState
      snapshot <- sql"SELECT input_snapshot FROM ocr_jobs WHERE id = ${jobId.value}"
        .query[Option[Json]].unique.transact(transactor)
    yield
      result match
        case Left(error: PSQLException) =>
          assertEquals(error.getSQLState, "23505")
          assertEquals(error.getServerErrorMessage.getTable, "ocr_jobs")
        case other => fail(s"expected an OCR job uniqueness violation, got $other")
      assertEquals(after, before)
      assertEquals(snapshot, None)

  test("store rejects input metadata that disagrees with the locked source image"):
    val valid = plan(activeJobLimit = 12)
    val invalid = valid.copy(input = valid.input.copy(imageSha256 = "b" * 64))

    for
      result <- store(invalid)
      counts <- sql"""
        SELECT
          (SELECT count(*) FROM ocr_drafts WHERE id = ${draftId.value}),
          (SELECT count(*) FROM ocr_jobs WHERE id = ${jobId.value}),
          (SELECT count(*) FROM ocr_jobs WHERE id = ${jobId.value} AND input_snapshot IS NOT NULL)
      """.query[(Long, Long, Long)].unique.transact(transactor)
    yield
      assertEquals(result, Left(OcrJobCreationRejection.InvalidPlan))
      assertEquals(counts, (0L, 0L, 0L))

  test("store waits for a concurrent deletion transition and rejects its committed state"):
    for
      _ <- prepareMatchDraft
      _ <- prepareSourceImage
      deletionLocked <- Deferred[IO, Int]
      releaseDeletion <- Deferred[IO, Unit]
      deletion <- holdDeletionTransition(deletionLocked, releaseDeletion).start
      deletionBackend <- deletionLocked.get
      resultReady <- Deferred[IO, OcrJobCreationStore.OcrJobCreationResult]
      creation <- repo.store(plan(activeJobLimit = 12))
        .flatTap(resultReady.complete).start
      _ <- awaitBackendBlockedBy(deletionBackend)
      beforeCommit <- resultReady.tryGet
      _ <- releaseDeletion.complete(())
      result <- creation.joinWithNever
      _ <- deletion.joinWithNever
      counts <- sql"""
        SELECT
          (SELECT count(*) FROM ocr_drafts WHERE id = ${draftId.value}),
          (SELECT count(*) FROM ocr_jobs WHERE id = ${jobId.value}),
          (SELECT count(*) FROM ocr_jobs WHERE id = ${jobId.value} AND input_snapshot IS NOT NULL)
      """.query[(Long, Long, Long)].unique.transact(transactor)
    yield
      assertEquals(beforeCommit, None)
      assertSourceImageUnavailable(result, imageId)
      assertEquals(counts, (0L, 0L, 0L))

  test("orphan deletion waits for the source lock and observes the committed OCR reference"):
    for
      _ <- prepareSourceImage
      sourceLocked <- Deferred[IO, Int]
      releaseJob <- Deferred[IO, Unit]
      jobTransaction <- holdOcrReferenceTransaction(sourceLocked, releaseJob, None).start
      jobBackend <- sourceLocked.get
      deletionReady <- Deferred[IO, SourceImageDeleteResult]
      deletionFiber <- sourceImages.beginDeleteUnreferenced(imageId, now.plusSeconds(1))
        .flatTap(deletionReady.complete).start
      _ <- awaitBackendBlockedBy(jobBackend)
      beforeCommit <- deletionReady.tryGet
      _ <- releaseJob.complete(())
      deletion <- deletionFiber.joinWithNever
      _ <- jobTransaction.joinWithNever
    yield
      assertEquals(beforeCommit, None)
      assertEquals(deletion, SourceImageDeleteResult.NotReady(SourceImageStatus.Available))

  test("after expiry and settlement only the originally registered image replays without quota"):
    for
      first <- store(plan(activeJobLimit = 12))
      originalInput <- sql"SELECT input_snapshot FROM ocr_jobs WHERE id = ${jobId.value}"
        .query[Json].unique.transact(transactor)
      _ <-
        sql"""UPDATE ocr_submissions SET status = 'settled', finished_at = clock_timestamp(),
        created_at = clock_timestamp() - interval '20 minutes', admission_deadline = clock_timestamp() - interval '10 minutes'
        WHERE id = '00000000-0000-4000-8000-000000000001'""".update.run.transact(
          transactor
        )
      _ <- sql"""UPDATE ocr_drafts
        SET payload_json = jsonb_build_object('text', repeat('x', 1048577))
        WHERE id = ${draftId.value}""".update.run.transact(transactor)
      replay <- withDatabaseLock(
        "SELECT pg_advisory_xact_lock(hashtext('momo:ocr_jobs:active_limit')::bigint)"
      ) { (_, _) =>
        repo.store(plan(activeJobLimit = 0).copy(
          input = enqueueRequest.copy(hints = OcrJobHints.empty, requestId = Some("later-request"))
        )).timeout(2.seconds)
      }
      wrongImage <- repo.store(plan(activeJobLimit = 0).copy(
        input = enqueueRequest.copy(imageId = ImageId.unsafeFromString("different-image"))
      ))
      receipt <- PostgresOcrJobsRepository[IO](transactor).findAcceptance(jobId)
      input <- sql"SELECT input_snapshot FROM ocr_jobs WHERE id = ${jobId.value}"
        .query[Json].unique.transact(transactor)
      counts <-
        sql"SELECT (SELECT count(*) FROM ocr_jobs), (SELECT count(*) FROM ocr_jobs WHERE input_snapshot IS NOT NULL)"
          .query[(Long, Long)].unique.transact(transactor)
    yield
      assertEquals(first.map(_.created), Right(true))
      assertEquals(replay.map(_.created), Right(false))
      assertEquals(replay.map(_.job.id), first.map(_.job.id))
      assertEquals(wrongImage, Left(OcrJobCreationRejection.SubmissionRejected))
      assertEquals(receipt, first.toOption.map(_.job))
      assertEquals(counts, (1L, 1L))
      assertEquals(input, originalInput)

  test("a creator waiting for its source draft does not hold the global admission gate"):
    for
      _ <- prepareMatchDraft
      _ <- prepareSourceImage
      result <- withDatabaseLock(
        s"SELECT id FROM match_drafts WHERE id = '${matchDraftId.value}' FOR UPDATE"
      ) { (connection, blocker) =>
        repo.store(plan(activeJobLimit = 12)).background.use { creation =>
          (for
            _ <- awaitBackendBlockedBy(blocker)
            gateAvailable <- sql"""SELECT pg_try_advisory_xact_lock(
              hashtext('momo:ocr_jobs:active_limit')::bigint)"""
              .query[Boolean].unique.transact(transactor)
            _ = assert(gateAvailable, "a busy draft must not block unrelated OCR admission")
            _ <- IO.blocking(connection.commit())
            accepted <- creation.flatMap(_.embedNever)
          yield accepted).guarantee(IO.blocking(connection.rollback()))
        }
      }
    yield assertEquals(result.map(_.created), Right(true))

  test("admission expires while waiting for the global gate without inserting a late job"):
    for
      _ <- prepareMatchDraft
      _ <- prepareSourceImage
      result <- withDatabaseLock(
        "SELECT pg_advisory_xact_lock(hashtext('momo:ocr_jobs:active_limit')::bigint)"
      ) { (connection, blocker) =>
        for
          deadline <- sql"""UPDATE ocr_submissions
            SET admission_deadline = clock_timestamp() + interval '3 seconds'
            WHERE id = '00000000-0000-4000-8000-000000000001'
            RETURNING admission_deadline""".query[Instant].unique.transact(transactor)
          rejected <- repo.store(plan(activeJobLimit = 12))
            .background.use { creation =>
              (for
                _ <- awaitBackendBlockedBy(blocker)
                stillOpen <- sql"SELECT clock_timestamp() < $deadline".query[Boolean].unique
                  .transact(transactor)
                _ = assert(stillOpen, "the creator must reach the gate before admission expires")
                _ <- awaitDatabaseDeadline(deadline)
                _ <- IO.blocking(connection.commit())
                result <- creation.flatMap(_.embedNever)
              yield result).guarantee(IO.blocking(connection.rollback()))
            }
        yield rejected
      }
      counts <- sql"""SELECT (SELECT count(*) FROM ocr_jobs), (SELECT count(*) FROM ocr_drafts),
        (SELECT count(*) FROM ocr_submission_members WHERE status = 'pending')"""
        .query[(Long, Long, Long)].unique.transact(transactor)
    yield
      assertEquals(result, Left(OcrJobCreationRejection.SubmissionRejected))
      assertEquals(counts, (0L, 0L, 1L))

  test("an expired pending member cannot register a late image job"):
    for
      _ <- prepareMatchDraft
      _ <- prepareSourceImage
      _ <- sql"""UPDATE ocr_submissions SET admission_deadline = created_at + interval '1 second'
        WHERE id = '00000000-0000-4000-8000-000000000001'""".update.run.transact(transactor)
      result <- repo.store(plan(activeJobLimit = 12))
      count <- sql"SELECT count(*) FROM ocr_jobs".query[Long].unique.transact(transactor)
    yield
      assertEquals(result, Left(OcrJobCreationRejection.SubmissionRejected))
      assertEquals(count, 0L)

  private def store(
      creationPlan: OcrJobCreationPlan
  ): IO[OcrJobCreationStore.OcrJobCreationResult] = prepareMatchDraft *> prepareSourceImage *>
    repo.store(creationPlan)

  private def prepareSourceImage: IO[Unit] =
    val reservation = SourceImageReservation(
      id = imageId,
      ownerAccountId = AccountId.unsafeFromString("account_ponta"),
      objectKey = imageObjectKey,
      idempotencyKeyHash = SourceImageIdempotencyHash.uniqueFor(imageId),
      mediaType = "image/png",
      sizeBytes = 128,
      sha256 = Sha256Hex.fromString(imageSha256).fold(fail(_), identity),
      width = 1920,
      height = 1080,
      now = now,
    )
    sourceImages.reserveWithinQuota(reservation, SourceImageQuota(1000, Long.MaxValue)) *>
      sourceImages.markAvailable(imageId, None, now).void

  private def holdDeletionTransition(
      locked: Deferred[IO, Int],
      release: Deferred[IO, Unit],
  ): IO[Unit] = Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection)).use {
    connection =>
      val transition = IO.blocking {
        connection.setAutoCommit(false)
        val statement = connection.prepareStatement(
          """UPDATE source_images
            |SET status = 'DELETE_PENDING', delete_pending_at = ?, updated_at = ?
            |WHERE id = ? AND status = 'AVAILABLE'""".stripMargin
        )
        try
          statement.setTimestamp(1, java.sql.Timestamp.from(now.plusSeconds(1)))
          statement.setTimestamp(2, java.sql.Timestamp.from(now.plusSeconds(1)))
          statement.setString(3, imageId.value)
          if statement.executeUpdate() != 1 then
            fail("test deletion transition did not lock one image")
        finally statement.close()
      }
      (transition *> backendPid(connection).flatMap(locked.complete) *> release.get *>
        IO.blocking(connection.commit()))
        .onError(_ => IO.blocking(connection.rollback()))
  }

  private def holdOcrReferenceTransaction(
      locked: Deferred[IO, Int],
      release: Deferred[IO, Unit],
      competingJobId: Option[OcrJobId],
  ): IO[Unit] = Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection)).use {
    connection =>
      val insertReference = IO.blocking {
        connection.setAutoCommit(false)
        competingJobId.foreach { _ =>
          val admission = connection.createStatement()
          try admission.execute(
              "SELECT pg_advisory_xact_lock(hashtext('momo:ocr_jobs:active_limit')::bigint)"
            )
          finally admission.close()
        }
        val lock = connection.prepareStatement(
          "SELECT status FROM source_images WHERE id = ? FOR UPDATE"
        )
        try
          lock.setString(1, imageId.value)
          val rows = lock.executeQuery()
          try
            if !rows.next() || rows.getString(1) != SourceImageStatus.Available.wire then
              fail("test source image was not AVAILABLE")
          finally rows.close()
        finally lock.close()

        val insert = connection.prepareStatement(
          """INSERT INTO ocr_jobs (
            |  id, draft_id, image_id, source_image_id, input_snapshot,
            |  requested_screen_type, status, attempt_count, created_at, updated_at
            |) VALUES (?, ?, ?, ?, '{"schemaVersion":"2"}'::jsonb, 'total_assets', 'queued', 0, ?, ?)""".stripMargin
        )
        try
          insert.setString(1, competingJobId.getOrElse(jobId).value)
          insert.setString(2, competingJobId.fold(draftId.value)(id => s"${id.value}-draft"))
          insert.setString(3, imageId.value)
          insert.setString(4, imageId.value)
          insert.setTimestamp(5, java.sql.Timestamp.from(now))
          insert.setTimestamp(6, java.sql.Timestamp.from(now))
          if insert.executeUpdate() != 1 then
            fail("test OCR reference was not inserted")
        finally insert.close()
      }
      (insertReference *> backendPid(connection).flatMap(locked.complete) *> release.get *>
        IO.blocking(connection.commit()))
        .onError(_ => IO.blocking(connection.rollback()))
  }

  private def backendPid(connection: Connection): IO[Int] = IO.blocking {
    val statement = connection.createStatement()
    try
      val rows = statement.executeQuery("SELECT pg_backend_pid()")
      try
        if !rows.next() then fail("test backend PID was unavailable")
        rows.getInt(1)
      finally rows.close()
    finally statement.close()
  }

  private def assertActiveLimit(
      result: OcrJobCreationStore.OcrJobCreationResult,
      limit: Int,
  ): Unit = result match
    case Left(OcrJobCreationRejection.ActiveJobLimitExceeded(actualLimit)) =>
      assertEquals(actualLimit, limit)
    case other => fail(s"expected active limit rejection, got $other")

  private def assertSourceImageUnavailable(
      result: OcrJobCreationStore.OcrJobCreationResult,
      expectedImageId: ImageId,
  ): Unit = result match
    case Left(OcrJobCreationRejection.SourceImageUnavailable(actualImageId)) =>
      assertEquals(actualImageId, expectedImageId)
    case other => fail(s"expected source image rejection, got $other")

  private def plan(activeJobLimit: Int): OcrJobCreationPlan = OcrJobCreationPlan(
    submission = OcrJobSubmissionBinding(
      "00000000-0000-4000-8000-000000000001",
      AccountId.unsafeFromString("account_ponta")
    ),
    matchDraftId = matchDraftId,
    input = enqueueRequest,
    createdAt = now,
    activeJobLimit = activeJobLimit,
  )

  private def withDatabaseLock[A](query: String)(run: (Connection, Int) => IO[A]): IO[A] =
    Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection)).use { connection =>
      (IO.blocking {
        connection.setAutoCommit(false)
        val statement = connection.createStatement()
        try statement.executeQuery(query).close()
        finally statement.close()
      } *> backendPid(connection).flatMap(pid => run(connection, pid)))
        .guarantee(IO.blocking(connection.rollback()))
    }

  private def awaitDatabaseDeadline(deadline: Instant): IO[Unit] =
    def poll: IO[Unit] = sql"SELECT clock_timestamp() >= $deadline".query[Boolean].unique
      .transact(transactor).flatMap {
        case true => IO.unit
        case false => IO.cede *> IO.defer(poll)
      }
    poll.timeout(5.seconds)

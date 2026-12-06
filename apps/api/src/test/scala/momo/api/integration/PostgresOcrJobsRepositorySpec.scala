package momo.api.integration

import java.sql.Connection
import java.time.Instant

import cats.effect.{Deferred, IO, Resource}
import cats.syntax.all.*
import doobie.ConnectionIO
import doobie.free.KleisliInterpreter
import doobie.implicits.*
import doobie.postgres.implicits.*
import doobie.util.log.LogHandler

import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.adapters.postgres.{PostgresMatchDraftStatusSync, PostgresOcrJobsRepository}
import momo.api.domain.ids.{AccountId, OcrDraftId, OcrJobId}
import momo.api.repositories.OcrJobCancellationResult

final class PostgresOcrJobsRepositorySpec extends IntegrationSuite:

  private val now = Instant.parse("2026-05-14T10:00:00Z")

  private def repo = PostgresOcrJobsRepository[IO](transactor)

  test("countActive counts queued and running jobs only"):
    for
      _ <- insertOcrDraft("draft-count-queued", "job-count-queued")
      _ <- insertOcrDraft("draft-count-running", "job-count-running")
      _ <- insertOcrDraft("draft-count-succeeded", "job-count-succeeded")
      _ <- insertOcrJob("job-count-queued", "draft-count-queued", "image-count-queued", "queued")
      _ <-
        insertOcrJob("job-count-running", "draft-count-running", "image-count-running", "running")
      _ <- insertOcrJob(
        "job-count-succeeded",
        "draft-count-succeeded",
        "image-count-succeeded",
        "succeeded",
      )
      active <- repo.countActive
    yield assertEquals(active, 2L)

  test("backlog counts delayed jobs but ages only ready queued work"):
    for
      _ <- insertOcrJob("job-ready", "draft-ready", "image-ready", "queued")
      _ <- insertOcrJob("job-delayed", "draft-delayed", "image-delayed", "queued")
      _ <- insertOcrJob("job-running", "draft-running", "image-running", "running")
      _ <- sql"""
        UPDATE ocr_jobs SET available_at = CASE
          WHEN id = 'job-ready' THEN $now - interval '5 minutes'
          ELSE $now + interval '10 minutes' END
      """.update.run.transact(transactor)
      backlog <- repo.backlogSnapshot(now)
    yield
      assertEquals(backlog.queuedCount, 2L)
      assertEquals(backlog.runningCount, 1L)
      assertEquals(backlog.oldestReadyAt, Some(now.minusSeconds(300)))

  test("cancelQueued marks the queued job cancelled and syncs the attached draft to OCR failed"):
    for
      _ <- insertOcrDraft("draft-cancel-one", "job-cancel-one")
      _ <- insertMatchDraft(
        id = "match-draft-cancel-one",
        status = "ocr_running",
        totalAssetsDraftId = Some("draft-cancel-one"),
        revenueDraftId = None,
      )
      _ <- insertOcrJob(
        id = "job-cancel-one",
        draftId = "draft-cancel-one",
        imageId = "image-cancel-one",
        status = "queued",
      )
      cancelled <- repo.cancelQueued(OcrJobId.unsafeFromString("job-cancel-one"), now)
      row <- sql"""
        SELECT j.status, j.finished_at, md.status
        FROM ocr_jobs j
        JOIN match_drafts md ON md.id = 'match-draft-cancel-one'
        WHERE j.id = 'job-cancel-one'
      """.query[(String, Instant, String)].unique.transact(transactor)
    yield
      assertEquals(cancelled, true)
      assertEquals(row, ("cancelled", now, "ocr_failed"))

  test("owned cancellation fails closed for unrelated accounts and ownerless jobs"):
    val jobId = OcrJobId.unsafeFromString("job-cancel-owned")
    val owner = AccountId.unsafeFromString("account_ponta")
    for
      missing <- repo.cancelQueuedOwned(jobId, owner, now)
      _ <- insertOcrDraft("draft-cancel-owned", jobId.value)
      _ <- insertOcrJob(jobId.value, "draft-cancel-owned", "image-cancel-owned", "queued")
      orphan <- repo.cancelQueuedOwned(jobId, owner, now)
      _ <- insertMatchDraft(
        "match-draft-cancel-owned",
        "ocr_running",
        Some("draft-cancel-owned"),
        None
      )
      foreign <- repo.cancelQueuedOwned(jobId, AccountId.unsafeFromString("account_eu"), now)
      before <- repo.find(jobId)
      owned <- repo.cancelQueuedOwned(jobId, owner, now)
      repeated <- repo.cancelQueuedOwned(jobId, owner, now)
      row <- sql"""SELECT j.status, d.status FROM ocr_jobs j, match_drafts d
        WHERE j.id = $jobId AND d.id = 'match-draft-cancel-owned'"""
        .query[(String, String)].unique.transact(transactor)
    yield
      assertEquals(missing, OcrJobCancellationResult.NotFound)
      assertEquals(orphan, OcrJobCancellationResult.Forbidden)
      assertEquals(foreign, OcrJobCancellationResult.Forbidden)
      assertEquals(before.map(_.status.wire), Some("queued"))
      assertEquals(owned, OcrJobCancellationResult.Cancelled)
      assertEquals(repeated, OcrJobCancellationResult.NotQueued)
      assertEquals(row, ("cancelled", "ocr_failed"))

  test("cancelQueued keeps the draft running while another attached slot is still queued"):
    assertDraftAfterCancellation("ocr_running", Some("queued"), "[]", expected = "ocr_running")

  test("cancelQueued keeps the draft running when a retained slot has no job row"):
    assertDraftAfterCancellation("ocr_running", None, "[]", expected = "ocr_running")

  test("cancelQueued marks the draft failed even when a successful sibling has warnings"):
    assertDraftAfterCancellation(
      initial = "ocr_running",
      siblingJob = Some("succeeded"),
      siblingWarnings = """[{
        "code": "MISSING_AMOUNT", "message": "Amount is missing.", "severity": "warning",
        "field_path": "players[0].total_assets_man_yen"
      }]""",
      expected = "ocr_failed",
    )

  test("cancelQueued preserves a draft that has already reached review"):
    assertDraftAfterCancellation("needs_review", Some("succeeded"), "[]", expected = "needs_review")

  test("cancelQueuedByDraftIds cancels queued jobs for discarded draft slots"):
    for
      _ <- insertOcrDraft("draft-cancel-bulk-a", "job-cancel-bulk-a")
      _ <- insertOcrDraft("draft-cancel-bulk-b", "job-cancel-bulk-b")
      _ <- insertOcrDraft("draft-cancel-bulk-running", "job-cancel-bulk-running")
      _ <- insertOcrJob(
        id = "job-cancel-bulk-a",
        draftId = "draft-cancel-bulk-a",
        imageId = "image-cancel-bulk-a",
        status = "queued",
      )
      _ <- insertOcrJob(
        id = "job-cancel-bulk-b",
        draftId = "draft-cancel-bulk-b",
        imageId = "image-cancel-bulk-b",
        status = "queued",
      )
      _ <- insertOcrJob(
        id = "job-cancel-bulk-running",
        draftId = "draft-cancel-bulk-running",
        imageId = "image-cancel-bulk-running",
        status = "running",
      )
      cancelled <- repo.cancelQueuedByDraftIds(
        List(
          OcrDraftId.unsafeFromString("draft-cancel-bulk-a"),
          OcrDraftId.unsafeFromString("draft-cancel-bulk-b"),
          OcrDraftId.unsafeFromString("draft-cancel-bulk-running"),
        ),
        now,
      )
      statuses <- sql"""
        SELECT id, status
        FROM ocr_jobs
        WHERE id IN (
          'job-cancel-bulk-a',
          'job-cancel-bulk-b',
          'job-cancel-bulk-running'
        )
        ORDER BY id
      """.query[(String, String)].to[List].transact(transactor)
    yield
      assertEquals(cancelled, 2)
      assertEquals(
        statuses,
        List(
          "job-cancel-bulk-a" -> "cancelled",
          "job-cancel-bulk-b" -> "cancelled",
          "job-cancel-bulk-running" -> "running",
        ),
      )

  test("concurrent terminal slots serialize before recomputing the persisted draft status"):
    val jobA = OcrJobId.unsafeFromString("job-concurrent-terminal-a")
    val jobB = OcrJobId.unsafeFromString("job-concurrent-terminal-b")
    for
      _ <- insertOcrDraft("draft-concurrent-terminal-a", jobA.value)
      _ <- insertOcrDraft("draft-concurrent-terminal-b", jobB.value)
      _ <- insertMatchDraft(
        id = "match-draft-concurrent-terminal",
        status = "ocr_running",
        totalAssetsDraftId = Some("draft-concurrent-terminal-a"),
        revenueDraftId = Some("draft-concurrent-terminal-b"),
      )
      _ <- insertOcrJob(
        id = jobA.value,
        draftId = "draft-concurrent-terminal-a",
        imageId = "image-concurrent-terminal-a",
        status = "queued",
      )
      _ <- insertOcrJob(
        id = jobB.value,
        draftId = "draft-concurrent-terminal-b",
        imageId = "image-concurrent-terminal-b",
        status = "queued",
      )
      lockedA <- Deferred[IO, Unit]
      attemptingB <- Deferred[IO, Unit]
      lockedB <- Deferred[IO, Unit]
      releaseA <- Deferred[IO, Unit]
      _ <- (rawConnection, rawConnection).tupled.use { case (connectionA, connectionB) =>
        val terminalA = terminalTransaction(
          connectionA,
          jobA,
          beforeLock = IO.unit,
          locked = lockedA,
          proceed = releaseA.get,
        )
        val terminalB = terminalTransaction(
          connectionB,
          jobB,
          beforeLock = attemptingB.complete(()).void,
          locked = lockedB,
          proceed = IO.unit,
        )
        for
          blockerBackend <- runOn(connectionA, sql"SELECT pg_backend_pid()".query[Int].unique)
          fiberA <- terminalA.start
          _ <- lockedA.get
          fiberB <- terminalB.start
          _ <- attemptingB.get
          _ <- awaitBackendBlockedBy(blockerBackend)
          blocked <- lockedB.tryGet
          _ = assertEquals(blocked, None)
          _ <- releaseA.complete(())
          _ <- fiberA.joinWithNever
          _ <- fiberB.joinWithNever
        yield ()
      }
      result <- sql"""
        SELECT
          (SELECT status FROM match_drafts WHERE id = 'match-draft-concurrent-terminal'),
          ARRAY(
            SELECT status FROM ocr_jobs
            WHERE id IN (${jobA.value}, ${jobB.value})
            ORDER BY id
          )
      """.query[(String, Array[String])].unique.transact(transactor)
    yield
      assertEquals(result._1, "ocr_failed")
      assertEquals(result._2.toList, List("cancelled", "cancelled"))

  private def assertDraftAfterCancellation(
      initial: String,
      siblingJob: Option[String],
      siblingWarnings: String,
      expected: String,
  ): IO[Unit] =
    val job = OcrJobId.unsafeFromString("job-to-cancel")
    val cancelledAt = now.plusSeconds(1)
    for
      _ <- insertOcrDraft("draft-to-cancel", job.value)
      _ <- insertOcrDraft("draft-sibling", "job-sibling", siblingWarnings)
      _ <- insertMatchDraft("match-draft", initial, Some("draft-to-cancel"), Some("draft-sibling"))
      _ <- insertOcrJob(job.value, "draft-to-cancel", "image-to-cancel", "queued")
      _ <- siblingJob.traverse_(insertOcrJob("job-sibling", "draft-sibling", "image-sibling", _))
      cancelled <- repo.cancelQueued(job, cancelledAt)
      row <- sql"SELECT status, updated_at FROM match_drafts WHERE id = 'match-draft'"
        .query[(String, Instant)].unique.transact(transactor)
    yield
      assert(cancelled)
      assertEquals(row, (expected, if expected == initial then now else cancelledAt))

  private def insertOcrDraft(id: String, jobId: String): IO[Int] = insertOcrDraft(id, jobId, "[]")

  private def insertOcrDraft(id: String, jobId: String, warnings: String): IO[Int] = sql"""
    INSERT INTO ocr_drafts (
      id, job_id, requested_screen_type, payload_json, warnings_json, timings_ms_json,
      created_at, updated_at
    ) VALUES (
      $id, $jobId, 'total_assets', '{}', $warnings::jsonb, '{}', $now, $now
    )
  """.update.run.transact(transactor)

  private def insertOcrJob(id: String, draftId: String, imageId: String, status: String): IO[Int] =
    insertOcrSourceImage(imageId, now) *> sql"""
    INSERT INTO ocr_jobs (
      id, draft_id, image_id, image_path, source_image_id, input_snapshot, requested_screen_type, status, attempt_count,
      created_at, updated_at
    ) VALUES (
      $id, $draftId, $imageId, ${s"/tmp/$imageId.png"}, $imageId, '{"schemaVersion":"2"}'::jsonb, 'total_assets', $status, 0, $now, $now
    )
  """.update.run.transact(transactor)

  private def insertMatchDraft(
      id: String,
      status: String,
      totalAssetsDraftId: Option[String],
      revenueDraftId: Option[String],
  ): IO[Int] = sql"""
    INSERT INTO match_drafts (
      id, created_by_account_id, created_by_member_id, status,
      total_assets_draft_id, revenue_draft_id, created_at, updated_at
    ) VALUES (
      $id, 'account_ponta', 'member_ponta', $status,
      $totalAssetsDraftId, $revenueDraftId, $now, $now
    )
  """.update.run.transact(transactor)

  private def rawConnection: Resource[IO, Connection] = Resource.fromAutoCloseable(
    IO.blocking(dbFixture().transactor.kernel.getConnection)
  )

  private def runOn[A](connection: Connection, program: ConnectionIO[A]): IO[A] = program
    .foldMap(KleisliInterpreter[IO](LogHandler.noop).ConnectionInterpreter).run(connection)

  private def terminalTransaction(
      connection: Connection,
      jobId: OcrJobId,
      beforeLock: IO[Unit],
      locked: Deferred[IO, Unit],
      proceed: IO[Unit],
  ): IO[Unit] = manualTransaction(connection) {
    for
      _ <- beforeLock
      _ <- runOn(connection, PostgresMatchDraftStatusSync.lockForJob(jobId))
      _ <- locked.complete(())
      _ <- proceed
      updated <- runOn(
        connection,
        sql"""
        UPDATE ocr_jobs SET
          status = 'cancelled',
          finished_at = $now,
          updated_at = $now
        WHERE id = $jobId
          AND status = 'queued'
      """.update.run
      )
      _ <- IO(assertEquals(updated, 1))
      _ <- runOn(connection, PostgresMatchDraftStatusSync.recomputeForJob(jobId, now))
    yield ()
  }

  private def manualTransaction[A](connection: Connection)(action: IO[A]): IO[A] =
    (IO.blocking(connection.setAutoCommit(false)) >> action.attempt.flatMap {
      case Right(value) => IO.blocking(connection.commit()).as(value)
      case Left(error) => IO.blocking(connection.rollback()).attempt >> IO.raiseError(error)
    }).guarantee(IO.blocking(connection.setAutoCommit(true)))
end PostgresOcrJobsRepositorySpec

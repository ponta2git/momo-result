package momo.api.integration

import java.time.Instant

import cats.effect.{IO, Ref, Resource}
import org.typelevel.doobie.Transactor
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.doobie.util.log.{LogEvent, LogHandler}

import momo.api.adapters.postgres.PostgresOcrDraftsRepository
import momo.api.domain.ids.OcrDraftId

final class PostgresOcrDraftsRepositorySpec extends IntegrationSuite:

  private val now = Instant.parse("2026-08-14T10:00:00Z")

  test("findMany skips SQL for empty input and loads distinct existing drafts in one query"):
    val a = OcrDraftId.unsafeFromString("draft-bulk-a")
    val b = OcrDraftId.unsafeFromString("draft-bulk-b")
    Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection)).use { connection =>
      for
        _ <- insertDraft(a.value, "job-bulk-a")
        _ <- insertDraft(b.value, "job-bulk-b")
        statements <- Ref.of[IO, Int](0)
        logger = new LogHandler[IO]:
          def run(_event: LogEvent): IO[Unit] = statements.update(_ + 1)
        xa = Transactor.fromConnection[IO](connection, Some(logger))
        repo = PostgresOcrDraftsRepository[IO](xa)
        empty <- repo.findMany(Nil)
        afterEmpty <- statements.get
        result <- repo.findMany(List(b, OcrDraftId.unsafeFromString("missing"), a, b))
        afterBulk <- statements.get
      yield
        assertEquals(empty, Map.empty)
        assertEquals(afterEmpty, 0)
        assertEquals(
          result.view.mapValues(_.jobId.value).toMap,
          Map(a -> "job-bulk-a", b -> "job-bulk-b"),
        )
        assertEquals(afterBulk, 1)
    }

  private def insertDraft(id: String, jobId: String): IO[Int] = sql"""
    INSERT INTO ocr_drafts (
      id, job_id, requested_screen_type, payload_json, warnings_json, timings_ms_json,
      created_at, updated_at
    ) VALUES (
      $id, $jobId, 'total_assets', '{}', '[]', '{}', $now, $now
    )
  """.update.run.transact(transactor)
end PostgresOcrDraftsRepositorySpec

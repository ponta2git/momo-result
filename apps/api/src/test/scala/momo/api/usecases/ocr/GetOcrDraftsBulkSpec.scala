package momo.api.usecases.ocr

import java.time.Instant

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.*
import momo.api.domain.{OcrDraft, ScreenType}
import momo.api.errors.AppError
import momo.api.repositories.OcrDraftsRepository
import momo.api.testing.AppErrorAssertions.assertValidationFailed

final class GetOcrDraftsBulkSpec extends MomoCatsEffectSuite:
  private val timestamp = Instant.parse("2026-04-29T11:40:16Z")

  private def draft(id: String, jobId: String): OcrDraft = OcrDraft(
    id = OcrDraftId.unsafeFromString(id),
    jobId = OcrJobId.unsafeFromString(jobId),
    requestedScreenType = ScreenType.TotalAssets,
    detectedScreenType = None,
    profileId = None,
    payloadJson = """{"players":[]}""",
    warningsJson = "[]",
    timingsMsJson = "{}",
    createdAt = timestamp,
    updatedAt = timestamp,
  )

  private def service(rows: List[OcrDraft]) = GetOcrDraftsBulk[IO](new OcrDraftsRepository[IO]:
    def find(id: OcrDraftId): IO[Option[OcrDraft]] =
      IO.raiseError(new AssertionError("bulk reads must not issue per-draft lookups"))
    def findMany(ids: List[OcrDraftId]): IO[Map[OcrDraftId, OcrDraft]] =
      IO {
        assert(rows.nonEmpty, "an oversized request reached storage")
        rows.filter(row => ids.contains(row.id)).map(row => row.id -> row).toMap
      })

  test("returns the full allowed batch in request order") {
    val rows = List.tabulate(OcrDraft.MaxBulkIds)(i => draft(s"draft-$i", s"job-$i"))
    service(rows).run(rows.reverse.map(_.id)).map(result =>
      assertEquals(result, Right(rows.reverse))
    )
  }

  test("rejects the first excess ID before querying storage") {
    val ids = List.tabulate(OcrDraft.MaxBulkIds + 1)(i => OcrDraftId.unsafeFromString(s"draft-$i"))
    service(Nil).run(ids).map(result => assertValidationFailed(result, "at most 20"))
  }

  test("fails the whole batch with only the missing IDs in request order") {
    val found = draft("found", "job")
    val ids = List("missing-z", "found", "missing-a").map(OcrDraftId.unsafeFromString)
    service(List(found)).run(ids).map(result =>
      assertEquals(result, Left(AppError.NotFound("ocr draft", "missing-z,missing-a")))
    )
  }

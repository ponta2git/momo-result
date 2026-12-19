package momo.api.usecases.ocr

import java.time.Instant

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.domain.*
import momo.api.domain.ids.*
import momo.api.errors.AppError
import momo.api.repositories.OcrSubmissionsRepository
import momo.api.testing.AppErrorAssertions.{assertAppError, assertValidationFailed}

final class OcrSubmissionsSpec extends MomoCatsEffectSuite:
  private val owner = AccountId.unsafeFromString("account-1")
  private val command = PutOcrSubmissionCommand(
    "00000000-0000-0000-0000-000000000001",
    MatchDraftId.unsafeFromString("draft-1"),
    OcrJobHints.empty,
    List(OcrSubmissionMember.Input(ScreenType.TotalAssets, "a" * 64, "b" * 64, 1)),
  )
  private val revenue = OcrSubmissionMember.Input(ScreenType.Revenue, "c" * 64, "d" * 64, 2)
  private val freshCommand = command.copy(id = "00000000-0000-0000-0000-000000000002")
  private val createdAt = Instant.parse("2024-01-01T00:00:00Z")
  private val saved = OcrSubmission(
    command.id,
    owner,
    command.matchDraftId,
    command.hints,
    "settled",
    createdAt.plusSeconds(OcrSubmissions.AdmissionSeconds),
    createdAt,
    Some(createdAt.plusSeconds(30)),
    command.members.map(OcrSubmissionMember(
      _,
      OcrSubmissionMember.Outcome.Failed(OcrSubmissionMember.Failure.AdmissionFailed)
    ))
  )

  private def repositoryWith(retained: OcrSubmission): OcrSubmissionsRepository[IO] =
    new OcrSubmissionsRepository[IO]:
      def find(id: String, account: AccountId): IO[Option[OcrSubmission]] =
        IO.pure(Option.when(id == retained.id && account == owner)(retained))
      def put(submission: OcrSubmission): IO[Either[AppError, OcrSubmission]] =
        IO.raiseError(new IllegalStateException("a replay must not write"))
      def failAdmission(account: AccountId, key: String, sha: String, length: Int): IO[Unit] =
        IO.raiseError(new IllegalStateException("validation and replay must not change admission"))

  private val service =
    OcrSubmissions(repositoryWith(saved), IO.pure(saved.admissionDeadline.plusSeconds(1)))
  private val mustNotAdmit: IO[Either[AppError, Unit]] =
    IO.raiseError(new IllegalStateException("existing requests must not consume admission quota"))

  test(
    "replaying an expired settled submission preserves its deadline and outcomes without admission"
  ) {
    service.put(command, owner, mustNotAdmit).map(result => assertEquals(result, Right(saved)))
  }

  test("an existing ID with another fingerprint conflicts without admission") {
    val changed = command.copy(members = command.members.map(_.copy(imageSha256 = "c" * 64)))
    service.put(changed, owner, mustNotAdmit).map(result =>
      assertAppError(result, "CONFLICT", "another request")
    )
  }

  List(" MoMoTeTsU2 ", "retained-unknown").foreach { layout =>
    test(s"exact replay preserves retained layout '$layout' before fresh validation") {
      val hints = OcrJobHints.empty.copy(layoutFamily = Some(layout))
      val retained = saved.copy(ocrHints = hints)
      val replayService = OcrSubmissions(repositoryWith(retained), IO.pure(createdAt))
      replayService.put(command.copy(hints = hints), owner, mustNotAdmit)
        .map(result => assertEquals(result, Right(retained)))
    }
  }

  test("unknown layout on a new submission fails before consuming admission quota") {
    val fresh = freshCommand.copy(
      hints = OcrJobHints.empty.copy(layoutFamily = Some("retained-unknown")),
    )
    service.put(fresh, owner, mustNotAdmit).map(result =>
      assertValidationFailed(result, "ocrHints.layoutFamily")
    )
  }

  test("excess player aliases are rejected before consuming admission quota") {
    val invalid = freshCommand.copy(
      hints = OcrJobHints.empty.copy(
        knownPlayerAliases =
          List(PlayerAliasHint(MemberId.unsafeFromString("member-1"), List.fill(9)("alias")))
      )
    )
    service.put(invalid, owner, mustNotAdmit).map(result =>
      assertAppError(result, "VALIDATION_FAILED", "ocrHints.knownPlayerAliases[0].aliases")
    )
  }

  test("a canonical equivalent cannot change the hints of an existing submission") {
    val retained = saved.copy(ocrHints = OcrJobHints.empty.copy(layoutFamily = Some("default")))
    val replayService = OcrSubmissions(repositoryWith(retained), IO.pure(createdAt))
    replayService.put(
      command.copy(hints = OcrJobHints.empty.copy(layoutFamily = Some("world"))),
      owner,
      mustNotAdmit,
    ).map(result => assertAppError(result, "CONFLICT", "another request"))
  }

  test("another account cannot reuse the owner's replay exemption") {
    val denied = AppError.TooManyRequests("new submission quota")
    service.put(command, AccountId.unsafeFromString("account-2"), IO.pure(Left(denied)))
      .map(result => assertEquals(result, Left(denied)))
  }

  List(
    "screen type" -> revenue.copy(screenType = ScreenType.TotalAssets),
    "upload key" ->
      revenue.copy(uploadIdempotencyKeyHash = command.members.head.uploadIdempotencyKeyHash),
  ).foreach { (duplicate, member) =>
    test(s"duplicate $duplicate alone is rejected before consuming admission quota") {
      val invalid = freshCommand.copy(members = freshCommand.members :+ member)
      service.put(invalid, owner, mustNotAdmit).map(result =>
        assertValidationFailed(result, "distinct OCR screen types")
      )
    }
  }

  test("request identity ignores member order and outcomes but preserves hint order") {
    val original = saved.copy(
      members = (command.members :+ revenue).map(_.pending),
      ocrHints = OcrJobHints.empty.copy(computerPlayerAliases = List("first", "second"))
    )
    val reordered = original.copy(
      members =
        original.members.reverse.map(_.copy(outcome =
          OcrSubmissionMember.Outcome.Failed(OcrSubmissionMember.Failure.AdmissionTimeout)
        )),
      status = "aborted",
      admissionDeadline = createdAt,
    )
    assert(original.sameRequest(reordered))
    assert(!original.sameRequest(reordered.copy(
      ocrHints = original.ocrHints.copy(computerPlayerAliases = List("second", "first"))
    )))
  }

  test("fresh admission excludes the exact deadline and closed members") {
    val open = saved.copy(status = "open", members = command.members.map(_.pending))
    assert(open.canAdmit(ScreenType.TotalAssets, open.admissionDeadline.minusNanos(1)))
    assert(!open.canAdmit(ScreenType.TotalAssets, open.admissionDeadline))
    assert(!open.copy(members = saved.members).canAdmit(ScreenType.TotalAssets, createdAt))
    assert(!open.copy(status = "settled").canAdmit(ScreenType.TotalAssets, createdAt))
  }

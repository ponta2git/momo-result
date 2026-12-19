package momo.api.usecases.ocr

import java.time.Instant

import cats.effect.IO
import cats.syntax.all.*
import org.typelevel.log4cats.LoggerFactory
import org.typelevel.log4cats.noop.NoOpFactory

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.{
  InMemoryMatchDraftsRepository,
  InMemoryMemberAliasesRepository,
  InMemoryOcrDraftsRepository,
  InMemoryOcrJobCreationStore,
  InMemoryOcrJobsRepository,
  InMemoryOcrSubmissionsRepository
}
import momo.api.domain.ids.{
  AccountId,
  ImageId,
  MatchDraftId,
  MatchId,
  MemberAliasId,
  MemberId,
  OcrDraftId,
  OcrJobId
}
import momo.api.domain.{
  MatchDraft,
  MatchDraftStatus,
  MemberAlias,
  OcrJob,
  OcrJobHints,
  OcrJobInput,
  OcrSubmissionMember,
  PlayerAliasHint,
  ScreenType,
  StoredImage,
  StoredImageLocation
}
import momo.api.errors.AppError
import momo.api.ports.storage.{ImageStorage, ImageUpload, Sha256Hex, SourceImageIdempotencyHash}
import momo.api.testing.AppErrorAssertions.{assertAppError, assertRight}
import momo.api.testing.{TestImageStorage, TestImages}
import momo.api.usecases.testing.MatchFixtures

final class CreateOcrJobSpec extends MomoCatsEffectSuite:
  private given LoggerFactory[IO] = NoOpFactory[IO]

  private val now = Instant.parse("2026-04-29T11:40:16Z")

  private val owner = AccountId.unsafeFromString("account-1")
  private val jobId = OcrJobId.unsafeFromString("job-1")
  private val draftId = OcrDraftId.unsafeFromString("draft-1")
  private val defaultMatchDraftId = MatchDraftId.unsafeFromString("match-draft-create")

  private val slotId = MatchDraftId.unsafeFromString("match-draft-slot")
  private val oldDraftId = OcrDraftId.unsafeFromString("draft-slot")
  private val oldJobId = OcrJobId.unsafeFromString("job-slot")
  private val oldImageId = ImageId.unsafeFromString("image-slot")

  private val pngBytes: Array[Byte] = TestImages.png1x1
  private val uploadKey = SourceImageIdempotencyHash.fromRawKey("ocr-source-upload")

  private val ponta = MemberId.unsafeFromString("member_ponta")
  private val common = MatchFixtures.draftCommon(defaultMatchDraftId, owner, now)
    .copy(createdByMemberId = Some(ponta))
  private val admissionClosed = AppError.ServiceUnavailable("admission closed")
  private val rejectingAdmission = new OcrAdmissionGuard[IO]:
    override def ensureAvailable: IO[Either[AppError, Unit]] = IO.pure(Left(admissionClosed))
    override def healthStatus: IO[String] = IO.pure("degraded:test")

  test("attaches OCR to a match draft without a held event and persists the image input"):
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      command <-
        fixture.admit(image.imageId, ScreenType.Revenue, OcrJobHints.empty, defaultMatchDraftId)
      created <- fixture.usecase.run(command, Some("test-req-id"), owner).map(assertRight)
      input <- fixture.onlyInput
      matchDraft <- fixture.matchDrafts.find(defaultMatchDraftId)
    yield
      assertEquals(matchDraft.flatMap(_.heldEventId), None)
      assertEquals(matchDraft.flatMap(_.revenueDraftId), Some(created.draftId))
      assertEquals(matchDraft.flatMap(_.revenueImageId), Some(image.imageId))
      assertEquals(matchDraft.flatMap(_.totalAssetsDraftId), None)
      assertEquals(input.jobId, created.id)
      assertEquals(input.draftId, created.draftId)
      assertEquals(input.imageId, image.imageId)
      assertEquals(input.imageLocation, image.location)
      assertEquals(input.imageSha256, image.sha256)
      assertEquals(input.imageByteLength, image.sizeBytes)
      assertEquals(input.imageMediaType, image.mediaType)
      assertEquals(input.requestedScreenType, ScreenType.Revenue)
      assertEquals(input.requestId, Some("test-req-id"))
      assertEquals(
        input.hints.knownPlayerAliases.map(hint => hint.memberId.value -> hint.aliases),
        List(
          "member_ponta" -> List("ぽんた"),
          "member_akane_mami" -> List("あかねまみ", "NO11"),
          "member_otaka" -> List("おーたか", "オータカ"),
          "member_eu" -> List("いーゆー"),
        ),
      )
      assertEquals(input.hints.computerPlayerAliases, Nil)

  List(
    "missing" -> None,
    "different owner's" -> Some(MatchDraft.DraftReady(
      common.copy(createdByAccountId = AccountId.unsafeFromString("different-owner"))
    )),
    "cancelled" -> Some(MatchDraft.Cancelled(common)),
    "confirmed" -> Some(MatchDraft.Confirmed(common, MatchId.unsafeFromString("confirmed-match"))),
  ).foreach { case (state, current) =>
    test(s"rejects a $state match draft when creating OCR after submission admission"):
      for
        fixture <- inMemoryFixture
        image <- fixture.savePng
        command <- fixture.admitTotalAssets(image.imageId, OcrJobHints.empty)
        // The submission was admitted while the draft was editable. The job sees a later snapshot.
        currentDrafts <- InMemoryMatchDraftsRepository.create[IO]
        _ <- current.traverse_(draft => currentDrafts.create(draft).map(assertRight))
        result <- fixture.copy(matchDrafts = currentDrafts).usecase.run(command, None, owner)
        _ <- fixture.assertNoOcrCreated
      yield current match
        case None =>
          assertEquals(result, Left(AppError.NotFound("match draft", defaultMatchDraftId.value)))
        case Some(draft) if draft.createdByAccountId != owner =>
          assertAppError(result, "FORBIDDEN", "Only the creator")
        case Some(draft) => assertAppError(result, "CONFLICT", s"status=${draft.status.wire}")
  }

  test("replay returns the registered job during overload but never for a different image"):
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      command <- fixture.admitTotalAssets(image.imageId, OcrJobHints.empty)
      first <- fixture.usecase.run(command, None, owner).map(assertRight)
      overloaded = fixture.copy(admissionGuard = rejectingAdmission).usecase
      replay <- overloaded.run(command, None, owner)
      replaced <- overloaded.run(command.copy(imageId = oldImageId), None, owner)
      input <- fixture.onlyInput
    yield
      assertEquals(replay, Right(first))
      assertAppError(replaced, "CONFLICT", "another image")
      assertEquals(input.imageId, image.imageId)

  test("explicit hints keep their aliases and computer players when adding a persisted alias"):
    val hints = OcrJobHints(
      gameTitle = None,
      layoutFamily = Some("reiwa"),
      knownPlayerAliases = List(PlayerAliasHint(ponta, List("ぽんた"))),
      computerPlayerAliases = List("えんま"),
    )
    for
      fixture <- inMemoryFixture
      _ <- fixture.addAlias("alias-1", ponta, "ポン太社長")
      stored <- fixture.storedHints(hints)
    yield assertEquals(
      stored,
      hints.copy(
        knownPlayerAliases = List(PlayerAliasHint(ponta, List("ぽんた", "ポン太社長")))
      )
    )

  List("reiwa", "world", "momotetsu_2", " MOMOTETSU_REIWA ").foreach { layout =>
    test(s"preserves '$layout' and leaves computer-player defaults to the worker"):
      val hints = OcrJobHints.empty.copy(gameTitle = Some("桃太郎電鉄"), layoutFamily = Some(layout))
      for
        fixture <- inMemoryFixture
        stored <- fixture.storedHints(hints)
      yield
        assertEquals(stored.gameTitle, hints.gameTitle)
        assertEquals(stored.layoutFamily, hints.layoutFamily)
        assertEquals(stored.computerPlayerAliases, Nil)
  }

  test("normalizes persisted aliases after defaults and bounds the stored player hints"):
    val aliases = List(" ぽんた社長 ", "社長", " ", " ポン太社長 ", "ポン太") ++
      (1 to 10).map(index => s"別名$index")
    for
      fixture <- inMemoryFixture
      _ <- aliases.zipWithIndex.traverse_ { case (alias, index) =>
        fixture.addAlias(s"alias-$index", ponta, alias)
      }
      _ <- fixture.addAlias("alias-other", MemberId.unsafeFromString("member_other"), "別のメンバー")
      hints <- fixture.storedHints(OcrJobHints.empty)
    yield
      assertEquals(
        hints.knownPlayerAliases.map(_.memberId.value),
        List("member_ponta", "member_akane_mami", "member_otaka", "member_eu"),
      )
      assertEquals(
        hints.knownPlayerAliases.head.aliases,
        List("ぽんた", "ポン太", "別名1", "別名2", "別名3", "別名4", "別名5", "別名6"),
      )

  test("rejects invalid enriched aliases before storing OCR records or publishing"):
    for
      fixture <- inMemoryFixture
      _ <- fixture.addAlias("alias-too-long", ponta, "桃" * (OcrJobHints.MaxAliasLength + 1))
      command <-
        fixture.admitTotalAssets(ImageId.unsafeFromString("missing-image"), OcrJobHints.empty)
      result <- fixture.usecase.run(command, None, owner)
      _ <- fixture.assertNoOcrCreated
    yield assertAppError(result, "VALIDATION_FAILED", "ocrHints.knownPlayerAliases[0].aliases[1]")

  test("rejects hints that exceed the encoded byte limit only after persisted aliases are merged"):
    val wide = "桃" * OcrJobHints.MaxAliasLength
    val requested = List.tabulate(4) { index =>
      PlayerAliasHint(MemberId.unsafeFromString(s"member-$index-" + "x" * 119), List(wide))
    }
    val hints = OcrJobHints(Some(wide), Some("world"), requested, List.fill(8)(wide))
    for
      fixture <- inMemoryFixture
      _ <- requested.zipWithIndex.traverse_ { case (player, memberIndex) =>
        (1 to 7).toList.traverse_ { aliasIndex =>
          fixture.addAlias(
            s"alias-$memberIndex-$aliasIndex",
            player.memberId,
            s"$memberIndex$aliasIndex" + "桃" * 62,
          )
        }
      }
      command <- fixture.admitTotalAssets(ImageId.unsafeFromString("missing-image"), hints)
      result <- fixture.usecase.run(command, None, owner)
      _ <- fixture.assertNoOcrCreated
    yield assertAppError(result, "VALIDATION_FAILED", "UTF-8 bytes")

  test("rejects before creating OCR records when admission guard is closed"):
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      command <- fixture.admitTotalAssets(image.imageId, OcrJobHints.empty)
      result <- fixture.copy(admissionGuard = rejectingAdmission).usecase.run(command, None, owner)
      _ <- fixture.assertNoOcrCreated
    yield assertEquals(result, Left(admissionClosed))

  test("rejects re-running a draft OCR slot while its previous job is active"):
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      _ <- fixture.seedExistingJob(MatchDraftStatus.OcrRunning)
      command <- fixture.admit(image.imageId, ScreenType.TotalAssets, OcrJobHints.empty, slotId)
      before <- fixture.matchDrafts.find(slotId)
      result <- fixture.usecase.run(command, None, owner)
      found <- fixture.matchDrafts.find(slotId)
      _ <- fixture.assertNoOcrCreated
    yield
      assertAppError(result, "CONFLICT", "match draft could not be attached")
      assertEquals(found, before)
      assertEquals(found.flatMap(_.totalAssetsDraftId), Some(oldDraftId))

  test("allows re-running a draft OCR slot after its previous job is terminal"):
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      _ <- fixture.seedExistingJob(MatchDraftStatus.OcrFailed)
      cancelled <- fixture.jobs.cancelQueued(oldJobId, now)
      command <- fixture.admit(image.imageId, ScreenType.TotalAssets, OcrJobHints.empty, slotId)
      created <- fixture.usecase.run(command, None, owner).map(assertRight)
      found <- fixture.matchDrafts.find(slotId)
      input <- fixture.onlyInput
    yield
      assert(cancelled)
      assertEquals(created.draftId, draftId)
      assertEquals(found.flatMap(_.totalAssetsDraftId), Some(draftId))
      assertEquals(found.flatMap(_.totalAssetsImageId), Some(image.imageId))
      assertEquals(found.map(_.status), Some(MatchDraftStatus.OcrRunning))
      assertEquals(input.jobId, created.id)

  private def inMemoryFixture: IO[Fixture] =
    for
      jobs <- InMemoryOcrJobsRepository.create[IO]
      drafts <- InMemoryOcrDraftsRepository.create[IO]
      matchDrafts <- InMemoryMatchDraftsRepository.create[IO]
      _ <- matchDrafts.create(MatchDraft.DraftReady(common)).map(assertRight)
      submissions <- InMemoryOcrSubmissionsRepository.create[IO](matchDrafts)
      memberAliases <- InMemoryMemberAliasesRepository.create[IO]
      imageStore <- TestImageStorage.create[IO]
    yield Fixture(
      imageStore,
      jobs,
      drafts,
      matchDrafts,
      submissions,
      memberAliases,
      OcrAdmissionGuard.allowAll[IO]
    )

  private final case class Fixture(
      imageStore: ImageStorage[IO],
      jobs: InMemoryOcrJobsRepository[IO],
      drafts: InMemoryOcrDraftsRepository[IO],
      matchDrafts: InMemoryMatchDraftsRepository[IO],
      submissions: InMemoryOcrSubmissionsRepository[IO],
      memberAliases: InMemoryMemberAliasesRepository[IO],
      admissionGuard: OcrAdmissionGuard[IO],
  ):
    def savePng: IO[StoredImage] = imageStore.save(
      owner,
      ImageUpload.copyOf(pngBytes, Some("image/png")),
      Some(uploadKey)
    ).map(assertRight)

    def seedExistingJob(status: MatchDraftStatus): IO[Unit] =
      val occupied = common.copy(
        id = slotId,
        totalAssetsImageId = Some(oldImageId),
        totalAssetsDraftId = Some(oldDraftId),
      )
      val draft = MatchDraft.editable(occupied, status).fold(error => fail(error.message), identity)
      val job = OcrJob.Queued(
        oldJobId,
        oldDraftId,
        oldImageId,
        StoredImageLocation(oldImageId.value),
        ScreenType.TotalAssets,
        0,
        now,
        now,
      )
      matchDrafts.create(draft).map(assertRight) *> jobs.create(job)

    def addAlias(id: String, member: MemberId, alias: String): IO[Unit] =
      memberAliases.create(MemberAlias(MemberAliasId.unsafeFromString(id), member, alias, now))
        .map(assertRight)

    def storedHints(hints: OcrJobHints): IO[OcrJobHints] =
      for
        image <- savePng
        command <- admitTotalAssets(image.imageId, hints)
        _ <- usecase.run(command, None, owner).map(assertRight)
        input <- onlyInput
      yield input.hints

    def onlyInput: IO[OcrJobInput] = jobs.inputs.map {
      case Vector(input) => input
      case inputs => fail(s"expected one OCR job input, got ${inputs.size}")
    }

    def assertNoOcrCreated: IO[Unit] =
      for
        job <- jobs.find(jobId)
        draft <- drafts.find(draftId)
        inputs <- jobs.inputs
      yield
        assertEquals(job, None)
        assertEquals(draft, None)
        assertEquals(inputs, Vector.empty)

    def usecase: CreateOcrJob[IO] = CreateOcrJob[IO](
      imageStore = imageStore,
      creationStore = InMemoryOcrJobCreationStore[IO](
        drafts,
        drafts.create,
        jobs,
        jobs.createWithInput,
        matchDrafts,
        jobs.existsActiveByDraft,
        submissions,
        IO.pure(now),
      ),
      matchDrafts = matchDrafts,
      submissions = submissions,
      jobs = jobs,
      admissionGuard = admissionGuard,
      now = IO.pure(now),
      nextJobId = IO.pure(jobId),
      nextDraftId = IO.pure(draftId),
      aliasSnapshot = memberAliases.list(None).map(_.groupMap(_.memberId)(_.alias)),
      activeJobLimit = 12,
    )

    def admitTotalAssets(imageId: ImageId, hints: OcrJobHints): IO[CreateOcrJobCommand] =
      admit(imageId, ScreenType.TotalAssets, hints, defaultMatchDraftId)

    def admit(
        imageId: ImageId,
        screen: ScreenType,
        hints: OcrJobHints,
        matchDraftId: MatchDraftId,
    ): IO[CreateOcrJobCommand] =
      val command = PutOcrSubmissionCommand(
        "00000000-0000-0000-0000-000000000001",
        matchDraftId,
        hints,
        List(OcrSubmissionMember.Input(
          screen,
          uploadKey.value,
          Sha256Hex.digest(pngBytes).value,
          pngBytes.length
        ))
      )
      OcrSubmissions[IO](submissions, IO.pure(now))
        .put(command, owner, IO.pure(Right(())))
        .map(assertRight)
        .map(saved => CreateOcrJobCommand(imageId, screen, saved.id))

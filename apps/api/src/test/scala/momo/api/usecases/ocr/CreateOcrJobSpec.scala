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

  private val common = editableDraft(defaultMatchDraftId).common

  test("attaches OCR to a match draft without a held event and persists the image input"):
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      command <-
        fixture.admit(image.imageId, ScreenType.Revenue, OcrJobHints.empty, defaultMatchDraftId)
      created <- fixture.usecase.run(command, Some("test-req-id"), owner).map(assertRight)
      foundJob <- fixture.jobs.find(created.id)
      foundDraft <- fixture.drafts.find(created.draftId)
      input <- fixture.onlyInput
      matchDraft <- fixture.matchDrafts.find(defaultMatchDraftId)
    yield
      assertEquals(matchDraft.flatMap(_.heldEventId), None)
      assertEquals(matchDraft.flatMap(_.revenueDraftId), Some(created.draftId))
      assertEquals(matchDraft.flatMap(_.revenueImageId), Some(image.imageId))
      assertEquals(matchDraft.flatMap(_.totalAssetsDraftId), None)
      assertEquals(foundJob.map(_.status.wire), Some("queued"))
      assertEquals(foundDraft.map(_.requestedScreenType), Some(ScreenType.Revenue))
      assertEquals(input.jobId, created.id)
      assertEquals(input.draftId, created.draftId)
      assertEquals(input.imageId, image.imageId)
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
        case Some(draft) => assertAppError(result, "CONFLICT", s"status=${draft.status.wire}")
  }

  test("merges member aliases from DB into OCR input hints"):
    val memberId = MemberId.unsafeFromString("member_ponta")
    val hints = OcrJobHints(
      gameTitle = None,
      layoutFamily = Some("reiwa"),
      knownPlayerAliases = List(PlayerAliasHint(memberId, List("ぽんた"))),
      computerPlayerAliases = List("えんま"),
    )
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      _ <- fixture.memberAliases.create(MemberAlias(
        id = MemberAliasId.unsafeFromString("alias-1"),
        memberId = memberId,
        alias = "ポン太社長",
        createdAt = now,
      )).map(assertRight)
      command <- fixture.admitTotalAssets(image.imageId, hints)
      _ <- fixture.usecase.run(command, None, owner).map(assertRight)
      input <- fixture.onlyInput
    yield
      assertEquals(
        input.hints.knownPlayerAliases,
        List(PlayerAliasHint(memberId, List("ぽんた", "ポン太社長")))
      )
      assertEquals(input.hints.computerPlayerAliases, List("えんま"))

  List("reiwa", "world", "momotetsu_2", " MOMOTETSU_REIWA ").foreach { layout =>
    test(s"preserves $layout hints without applying worker computer-player defaults"):
      val hints = OcrJobHints.empty.copy(gameTitle = Some("桃太郎電鉄"), layoutFamily = Some(layout))
      for
        fixture <- inMemoryFixture
        image <- fixture.savePng
        command <- fixture.admitTotalAssets(image.imageId, hints)
        _ <- fixture.usecase.run(command, None, owner).map(assertRight)
        input <- fixture.onlyInput
      yield
        assertEquals(input.hints.gameTitle, Some("桃太郎電鉄"))
        assertEquals(input.hints.layoutFamily, Some(layout))
        assertEquals(input.hints.computerPlayerAliases, Nil)
  }

  test("normalizes persisted aliases after defaults and bounds the stored player hints"):
    val aliases = List(" ぽんた社長 ", "社長", " ", " ポン太社長 ", "ポン太") ++
      (1 to 10).map(index => s"別名$index")
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      _ <- aliases.zipWithIndex.traverse_ { case (alias, index) =>
        fixture.memberAliases.create(MemberAlias(
          MemberAliasId.unsafeFromString(s"alias-$index"),
          MemberId.unsafeFromString("member_ponta"),
          alias,
          now,
        )).map(assertRight)
      }
      _ <- fixture.memberAliases.create(MemberAlias(
        MemberAliasId.unsafeFromString("alias-other"),
        MemberId.unsafeFromString("member_other"),
        "別のメンバー",
        now,
      )).map(assertRight)
      command <- fixture.admitTotalAssets(image.imageId, OcrJobHints.empty)
      _ <- fixture.usecase.run(command, None, owner).map(assertRight)
      input <- fixture.onlyInput
    yield
      val hints = input.hints
      assertEquals(hints.knownPlayerAliases.length, 4)
      assertEquals(
        hints.knownPlayerAliases.head.aliases,
        List("ぽんた", "ポン太", "別名1", "別名2", "別名3", "別名4", "別名5", "別名6"),
      )
      assertEquals(OcrJobHints.validationErrors(hints), Nil)

  test("rejects invalid enriched aliases before storing OCR records or publishing"):
    for
      fixture <- inMemoryFixture
      _ <- fixture.memberAliases.create(MemberAlias(
        MemberAliasId.unsafeFromString("alias-too-long"),
        MemberId.unsafeFromString("member_ponta"),
        "桃" * (OcrJobHints.MaxAliasLength + 1),
        now,
      )).map(assertRight)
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
          fixture.memberAliases.create(MemberAlias(
            MemberAliasId.unsafeFromString(s"alias-$memberIndex-$aliasIndex"),
            player.memberId,
            s"$memberIndex$aliasIndex" + "桃" * 62,
            now,
          )).map(assertRight)
        }
      }
      command <- fixture.admitTotalAssets(ImageId.unsafeFromString("missing-image"), hints)
      result <- fixture.usecase.run(command, None, owner)
      _ <- fixture.assertNoOcrCreated
    yield assertAppError(result, "VALIDATION_FAILED", "UTF-8 bytes")

  test("rejects before creating OCR records when admission guard is closed"):
    val unavailable = AppError.ServiceUnavailable("admission closed")
    val rejectingAdmission = new OcrAdmissionGuard[IO]:
      override def ensureAvailable: IO[Either[AppError, Unit]] = IO.pure(Left(unavailable))
      override def healthStatus: IO[String] = IO.pure("degraded:test")

    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      command <- fixture.admitTotalAssets(image.imageId, OcrJobHints.empty)
      result <- fixture.copy(admissionGuard = rejectingAdmission).usecase.run(command, None, owner)
      _ <- fixture.assertNoOcrCreated
    yield assertEquals(result, Left(unavailable))

  test("rejects re-running a draft OCR slot while its previous job is active"):
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      _ <- fixture.seedExistingJob(image.location, MatchDraftStatus.OcrRunning)
      command <- fixture.admit(image.imageId, ScreenType.TotalAssets, OcrJobHints.empty, slotId)
      result <- fixture.usecase.run(command, None, owner)
      found <- fixture.matchDrafts.find(slotId)
      _ <- fixture.assertNoOcrCreated
    yield
      assertAppError(result, "CONFLICT", "match draft could not be attached")
      assertEquals(found.flatMap(_.totalAssetsDraftId), Some(oldDraftId))

  test("allows re-running a draft OCR slot after its previous job is terminal"):
    for
      fixture <- inMemoryFixture
      image <- fixture.savePng
      _ <- fixture.seedExistingJob(image.location, MatchDraftStatus.OcrFailed)
      cancelled <- fixture.jobs.cancelQueued(oldJobId, now)
      command <- fixture.admit(image.imageId, ScreenType.TotalAssets, OcrJobHints.empty, slotId)
      created <- fixture.usecase.run(command, None, owner).map(assertRight)
      found <- fixture.matchDrafts.find(slotId)
      input <- fixture.onlyInput
    yield
      assert(cancelled)
      assertEquals(created.draftId, draftId)
      assertEquals(found.flatMap(_.totalAssetsDraftId), Some(draftId))
      assertEquals(found.map(_.status), Some(MatchDraftStatus.OcrRunning))
      assertEquals(input.jobId, created.id)

  private def inMemoryFixture: IO[Fixture] =
    for
      jobs <- InMemoryOcrJobsRepository.create[IO]
      drafts <- InMemoryOcrDraftsRepository.create[IO]
      matchDrafts <- InMemoryMatchDraftsRepository.create[IO]
      _ <- matchDrafts.create(editableDraft(defaultMatchDraftId)).map(assertRight)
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

  private def editableDraft(id: MatchDraftId): MatchDraft = MatchDraft.fromInputs(
    id = id,
    createdByAccountId = owner,
    createdByMemberId = Some(MemberId.unsafeFromString("member_ponta")),
    status = MatchDraftStatus.DraftReady,
    heldEventId = None,
    matchNoInEvent = None,
    gameTitleId = None,
    layoutFamily = None,
    seasonMasterId = None,
    ownerMemberId = None,
    mapMasterId = None,
    playedAt = None,
    totalAssetsImageId = None,
    revenueImageId = None,
    incidentLogImageId = None,
    totalAssetsDraftId = None,
    revenueDraftId = None,
    incidentLogDraftId = None,
    sourceImagesRetainedUntil = None,
    sourceImagesDeletedAt = None,
    confirmedMatchId = None,
    createdAt = now,
    updatedAt = now,
  ).getOrElse(fail("test fixture draft should be valid"))

  private def draftWithTotalAssetsSlot(
      id: MatchDraftId,
      ocrDraftId: OcrDraftId,
      imageId: ImageId,
      status: MatchDraftStatus,
  ): MatchDraft = MatchDraft.editable(
    editableDraft(id).common
      .copy(totalAssetsImageId = Some(imageId), totalAssetsDraftId = Some(ocrDraftId)),
    status,
  ).getOrElse(fail("test fixture draft should be editable"))

  private def queuedJob(
      id: OcrJobId,
      draftId: OcrDraftId,
      imageId: ImageId,
      imageLocation: StoredImageLocation,
  ): OcrJob = OcrJob.Queued(
    id = id,
    draftId = draftId,
    imageId = imageId,
    imageLocation = imageLocation,
    requestedScreenType = ScreenType.TotalAssets,
    attemptCount = 0,
    createdAt = now,
    updatedAt = now,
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

    def seedExistingJob(location: StoredImageLocation, status: MatchDraftStatus): IO[Unit] =
      val draft = draftWithTotalAssetsSlot(slotId, oldDraftId, oldImageId, status)
      matchDrafts.create(draft).map(assertRight) *>
        jobs.create(queuedJob(oldJobId, oldDraftId, oldImageId, location))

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

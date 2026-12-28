package momo.api.bootstrap

import java.time.Instant

import cats.effect.{Deferred, IO, Ref}
import org.typelevel.log4cats.LoggerFactory
import org.typelevel.log4cats.noop.NoOpFactory

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.*
import momo.api.domain.{OcrJobInput, *}
import momo.api.errors.AppError
import momo.api.repositories.*
import momo.api.repositories.OcrJobCreationStore.OcrJobCreationRejection
import momo.api.testing.MatchFixtures
import momo.api.usecases.queue.WorkerWakeSink

final class WorkerWakingRepositoriesSpec extends MomoCatsEffectSuite:
  private given LoggerFactory[IO] = NoOpFactory[IO]

  private val now = Instant.parse("2026-08-15T00:00:00Z")
  private val titleId = GameTitleId.unsafeFromString("title-worker-wake")
  private val accountId = AccountId.unsafeFromString("account-worker-wake")

  test("OCR creation wakes only after an accepted durable result"):
    for
      result <- Ref.of[IO, OcrJobCreationStore.OcrJobCreationResult](Right(StoredOcrJob(
        OcrJobAcceptance.fromJob(ocrPlan.queuedJob),
        true
      )))
      sink <- RecordingSink.create
      closed <- Ref.of[IO, Int](0)
      store = WorkerWakingRepositories.ocrJobCreation(
        ocrCreationStore(result),
        sink,
        closed.update(_ + 1),
      )
      accepted <- store.store(ocrPlan)
      _ <- result.set(Right(StoredOcrJob(OcrJobAcceptance.fromJob(ocrPlan.queuedJob), false)))
      replayed <- store.store(ocrPlan)
      _ <- result.set(Left(OcrJobCreationRejection.InvalidPlan))
      rejected <- store.store(ocrPlan)
      effects <- sink.effects
    yield
      assertEquals(accepted.map(_.created), Right(true))
      assertEquals(replayed.map(_.created), Right(false))
      assertEquals(rejected, Left(OcrJobCreationRejection.InvalidPlan))
      assertEquals(
        effects,
        List("signal")
      )

  test("match update and actual deletion wake analysis while false deletion does not"):
    for
      updateResult <- Ref.of[IO, Either[AppError, MatchRecord]](Right(matchRecord))
      deleteResult <- Ref.of[IO, Boolean](true)
      sink <- RecordingSink.create
      closed <- Ref.of[IO, Int](0)
      repository = WorkerWakingRepositories.matches(
        matchesRepository(updateResult, deleteResult),
        sink,
        closed.update(_ + 1),
      )
      _ <- repository.update(matchRecord.id, MatchFixtures.update(matchRecord), now)
      _ <- updateResult.set(Left(AppError.Conflict("rejected")))
      rejected <- repository.update(matchRecord.id, MatchFixtures.update(matchRecord), now)
      deleted <- repository.delete(matchRecord.id)
      _ <- deleteResult.set(false)
      missing <- repository.delete(matchRecord.id)
      effects <- sink.effects
    yield
      assert(deleted)
      assert(!missing)
      assertEquals(rejected, Left(AppError.Conflict("rejected")))
      assertEquals(
        effects,
        List.fill(2)("signal"),
      )

  test("confirmation and recalculation wake only on accepted state transitions"):
    for
      confirmationResult <- Ref.of[IO, Either[AppError, MatchConfirmationResult]](
        Right(MatchConfirmationResult.Confirmed)
      )
      recalculationResult <- Ref.of[IO, Either[AppError, SeriesAnalysisRecalculationAccepted]](
        Right(acceptedRecalculation)
      )
      sink <- RecordingSink.create
      closed <- Ref.of[IO, Int](0)
      confirmations = WorkerWakingRepositories.matchConfirmation(
        confirmationRepository(confirmationResult),
        sink,
        closed.update(_ + 1),
      )
      analysis = WorkerWakingRepositories.seriesAnalysis(
        seriesAnalysisRepository(recalculationResult, UnsupportedAnalysisRepositories.insights[IO]),
        sink,
        closed.update(_ + 1),
      )
      _ <- confirmations.confirm(matchRecord, None, now)
      _ <- confirmationResult.set(Right(MatchConfirmationResult.DraftSnapshotMismatch))
      _ <- confirmations.confirm(matchRecord, None, now)
      _ <- confirmationResult.set(Left(AppError.Conflict("rejected")))
      rejectedConfirmation <- confirmations.confirm(matchRecord, None, now)
      _ <- analysis.requestTitleRecalculation(titleId, accountId, "title-key")
      _ <- recalculationResult.set(Left(AppError.Conflict("rejected")))
      _ <- analysis.requestAllRecalculation(accountId, "all-key")
      effects <- sink.effects
    yield
      assertEquals(rejectedConfirmation, Left(AppError.Conflict("rejected")))
      assertEquals(
        effects,
        List.fill(2)("signal"),
      )

  test(
    "accepted insight requests and enabled dispatch wake the worker, reads and rejections do not"
  ):
    import SeriesInsight.*
    val fill = Request(titleId, "fill", "estimate", 4, 560000L, false)
    val resume = Configure(titleId, None, false, false, true, false)
    val rejected = AppError.Conflict("stale")
    for
      sink <- RecordingSink.create
      recalculation <- Ref.of[IO, Either[AppError, SeriesAnalysisRecalculationAccepted]](
        Right(acceptedRecalculation)
      )
      submit <- Ref.of[IO, Either[AppError, Accepted]](Left(rejected))
      settings <- Ref.of[IO, Either[AppError, Controls]](Left(rejected))
      delegate = new SeriesInsightRepository[IO]:
        private val unused = UnsupportedAnalysisRepositories.insights[IO]
        export unused.{overview, settlements}
        def preview(title: GameTitleId, scope: SeriesAnalysisScope) =
          IO.pure(Right(ReservationEstimate(true, 4, 560000L, false, false)))
        def settle(command: SeriesInsightSettlement.Command, actor: AccountId, keyHash: String) =
          IO.pure(Right(SeriesInsightSettlement.Receipt(
            command.attemptRef,
            "2026-08",
            command.action,
            command.basis,
            command.amountMicros,
            command.reasonCode,
            now
          )))
        def request(command: Request, actor: AccountId, keyHash: String) = submit.get
        def configure(command: Configure, actor: AccountId) = settings.get
      api = WorkerWakingRepositories.seriesAnalysis(
        seriesAnalysisRepository(recalculation, delegate),
        sink,
        IO.unit
      ).insights
      _ <- api.preview(titleId, SeriesAnalysisScope.Overall)
      _ <- api.settle(
        SeriesInsightSettlement.Command(
          "a" * 64,
          "resolve",
          "no_delivery",
          0L,
          "provider_not_received"
        ),
        accountId,
        "settle"
      )
      _ <- api.request(fill, accountId, "denied")
      _ <- api.configure(resume, accountId)
      _ <- settings.set(Right(disabled))
      _ <- api.configure(resume.copy(dispatchEnabled = false), accountId)
      quiet <- sink.effects
      _ <- submit.set(Right(Accepted("first", "ready")))
      receipt <- api.request(fill, accountId, "first")
      _ <- submit.set(Right(Accepted("second", "waiting")))
      _ <- api.request(fill, accountId, "second")
      intake <- sink.effects
      _ <- settings.set(Right(disabled.copy(dispatchEnabled = true)))
      _ <- api.configure(resume, accountId)
      enabled <- sink.effects
    yield
      assertEquals(quiet, Nil)
      assertEquals(receipt, Right(Accepted("first", "ready")))
      assertEquals(intake, List.fill(2)("signal"))
      assertEquals(enabled, List.fill(3)("signal"))

  test("a failed local analysis hint preserves the committed mutation result"):
    for
      updateResult <- Ref.of[IO, Either[AppError, MatchRecord]](Right(matchRecord))
      deleteResult <- Ref.of[IO, Boolean](false)
      escalations <- Ref.of[IO, Int](0)
      repository = WorkerWakingRepositories.matches(
        matchesRepository(updateResult, deleteResult),
        FailingSink,
        escalations.update(_ + 1),
      )
      actual <- repository.update(matchRecord.id, MatchFixtures.update(matchRecord), now)
      escalationCount <- escalations.get
    yield
      assertEquals(actual, Right(matchRecord))
      assertEquals(escalationCount, 1)

  test("an ambiguous durable operation invalidates the cursor and returns the original failure"):
    for
      sink <- RecordingSink.create
      failure = new IllegalStateException("transaction rolled back")
      delegate = new StubMatchesRepository:
        override def update(id: MatchId, change: MatchUpdate, updatedAt: Instant) =
          IO.raiseError[Either[AppError, MatchRecord]](failure)
      repository = WorkerWakingRepositories.matches(delegate, sink, IO.unit)
      result <- repository.update(matchRecord.id, MatchFixtures.update(matchRecord), now).attempt
      effects <- sink.effects
    yield
      assertEquals(result, Left(failure))
      assertEquals(effects, List("uncertain"))

  test("cancellation of an in-flight transaction requests recovery"):
    for
      sink <- RecordingSink.create
      started <- Deferred[IO, Unit]
      delegate = new StubMatchesRepository:
        override def update(id: MatchId, change: MatchUpdate, updatedAt: Instant) =
          started.complete(()).void *> IO.never[Either[AppError, MatchRecord]]
      repository = WorkerWakingRepositories.matches(delegate, sink, IO.unit)
      _ <- repository.update(matchRecord.id, MatchFixtures.update(matchRecord), now)
        .background.use(_ => started.get)
      effects <- sink.effects
    yield assertEquals(effects, List("uncertain"))

  test("a rejected OCR submission emits no notification while a completed admission failure does"):
    for
      sink <- RecordingSink.create
      delegate = new OcrSubmissionsRepository[IO]:
        def find(id: String, owner: AccountId) = IO.pure(None)
        def put(submission: OcrSubmission) = IO.pure(Left(AppError.Forbidden("another creator")))
        def failAdmission(owner: AccountId, keyHash: String, sha256: String, byteLength: Int) =
          IO.unit
      repository = WorkerWakingRepositories.ocrSubmissions(delegate, sink, IO.unit)
      rejected <- repository.put(ocrSubmission)
      before <- sink.effects
      _ <- repository.failAdmission(accountId, "key", "digest", 1)
      after <- sink.effects
    yield
      assertEquals(rejected.left.map(_.code), Left("FORBIDDEN"))
      assertEquals(before, Nil)
      assertEquals(after, List("signal"))

  private def ocrCreationStore(
      result: Ref[IO, OcrJobCreationStore.OcrJobCreationResult]
  ): OcrJobCreationStore[IO] = new OcrJobCreationStore[IO]:
    override def store(plan: OcrJobCreationPlan): IO[OcrJobCreationStore.OcrJobCreationResult] =
      result.get

  private def matchesRepository(
      updateResult: Ref[IO, Either[AppError, MatchRecord]],
      deleteResult: Ref[IO, Boolean],
  ): MatchesRepository[IO] =
    new StubMatchesRepository:
      override def update(
          id: MatchId,
          change: MatchUpdate,
          updatedAt: Instant,
      ): IO[Either[AppError, MatchRecord]] = updateResult.get
      override def delete(id: MatchId, actor: Option[AccountId]): IO[Boolean] =
        deleteResult.get

  private abstract class StubMatchesRepository extends MatchesRepository[IO]:
    override def update(
        id: MatchId,
        change: MatchUpdate,
        updatedAt: Instant,
    ): IO[Either[AppError, MatchRecord]] = IO.pure(Right(matchRecord))
    override def delete(id: MatchId, actor: Option[AccountId]): IO[Boolean] = IO.pure(false)
    override def find(id: MatchId): IO[Option[MatchRecord]] = IO.pure(None)
    override def existsMatchNo(
        heldEventId: HeldEventId,
        matchNoInEvent: MatchNoInEvent,
    ): IO[Boolean] = IO.pure(false)
    override def existsMatchNoExcept(
        heldEventId: HeldEventId,
        matchNoInEvent: MatchNoInEvent,
        excludeMatchId: MatchId,
    ): IO[Boolean] = IO.pure(false)

  private def confirmationRepository(
      result: Ref[IO, Either[AppError, MatchConfirmationResult]]
  ): MatchConfirmationRepository[IO] = new MatchConfirmationRepository[IO]:
    override def confirm(
        record: MatchRecord,
        draft: Option[MatchDraftConfirmation],
        updatedAt: Instant,
        achievements: List[AddMatchAchievement],
    ): IO[Either[AppError, MatchConfirmationResult]] = result.get

  private def seriesAnalysisRepository(
      result: Ref[IO, Either[AppError, SeriesAnalysisRecalculationAccepted]],
      administration: SeriesInsightRepository[IO],
  ): SeriesAnalysisRepository[IO] = new SeriesAnalysisRepository[IO]:
    override val insights: SeriesInsightRepository[IO] = administration
    override def options: IO[Either[AppError, SeriesAnalysisOptions]] =
      IO.raiseError(new AssertionError("unused"))
    override def status(gameTitleId: GameTitleId): IO[Either[AppError, SeriesAnalysisStatus]] =
      IO.raiseError(new AssertionError("unused"))
    override def scopeStatus(request: SeriesAnalysisScopeStatusRequest)
        : IO[Either[AppError, SeriesAnalysisScopeStatus]] =
      IO.raiseError(new AssertionError("unused"))
    override def chunk(
        request: SeriesAnalysisChunkRequest
    ): IO[Either[AppError, SeriesAnalysisChunk]] = IO.raiseError(new AssertionError("unused"))
    override def adminOverview(
        gameTitleId: Option[GameTitleId]
    ): IO[Either[AppError, SeriesAnalysisAdminOverview]] =
      IO.raiseError(new AssertionError("unused"))
    override def requestTitleRecalculation(
        gameTitleId: GameTitleId,
        requestedBy: AccountId,
        idempotencyKeyHash: String,
    ): IO[Either[AppError, SeriesAnalysisRecalculationAccepted]] = result.get
    override def requestAllRecalculation(
        requestedBy: AccountId,
        idempotencyKeyHash: String,
    ): IO[Either[AppError, SeriesAnalysisRecalculationAccepted]] = result.get

  private def acceptedRecalculation = SeriesAnalysisRecalculationAccepted(
    requestId = "request-worker-wake",
    acceptedAt = now,
    targetCount = 1,
    campaign = None,
    target = Some(SeriesAnalysisAcceptedTarget(titleId, Some("job-worker-wake"), "queued")),
  )

  private def matchRecord = MatchFixtures.matchRecord(
    id = MatchId.unsafeFromString("match-worker-wake"),
    heldEventId = HeldEventId.unsafeFromString("event-worker-wake"),
    matchNoInEvent = 1,
    titleId = titleId,
    seasonId = SeasonMasterId.unsafeFromString("season-worker-wake"),
    mapId = MapMasterId.unsafeFromString("map-worker-wake"),
    playedAt = now,
    createdAt = now,
    memberValues = List("member-1", "member-2", "member-3", "member-4"),
  )

  private def ocrPlan =
    val jobId = OcrJobId.unsafeFromString("job-worker-wake")
    val draftId = OcrDraftId.unsafeFromString("draft-worker-wake")
    val imageId = ImageId.unsafeFromString("image-worker-wake")
    val imageLocation = StoredImageLocation.unsafeFromString("source-images/worker-wake.png")
    OcrJobCreationPlan(
      submission = OcrJobSubmissionBinding("00000000-0000-4000-8000-000000000001", accountId),
      matchDraftId = MatchDraftId.unsafeFromString("match-draft-wake"),
      input = OcrJobInput(
        jobId,
        draftId,
        imageId,
        imageLocation,
        "a" * 64,
        1L,
        "image/png",
        ScreenType.TotalAssets,
        OcrJobHints.empty,
        None
      ),
      createdAt = now,
      activeJobLimit = 12,
    )

  private def ocrSubmission = OcrSubmission(
    ocrPlan.submission.submissionId,
    accountId,
    ocrPlan.matchDraftId,
    OcrJobHints.empty,
    "open",
    now.plusSeconds(600),
    now,
    None,
    List(OcrSubmissionMember.Input(ScreenType.TotalAssets, "b" * 64, "a" * 64, 1).pending),
  )

  private final class RecordingSink private (ref: Ref[IO, List[String]]) extends WorkerWakeSink[IO]:
    def signal: IO[Unit] = ref.update(_ :+ "signal")
    def uncertain: IO[Unit] = ref.update(_ :+ "uncertain")
    def effects: IO[List[String]] = ref.get

  private object RecordingSink:
    def create: IO[RecordingSink] = Ref.of[IO, List[String]](Nil).map(new RecordingSink(_))

  private object FailingSink extends WorkerWakeSink[IO]:
    def signal: IO[Unit] = IO.raiseError(new IllegalStateException("wake state unavailable"))
    def uncertain: IO[Unit] = signal

end WorkerWakingRepositoriesSpec

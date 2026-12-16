package momo.api.http

import java.time.Instant

import scala.concurrent.duration.*

import cats.effect.IO
import cats.effect.testkit.TestControl
import io.circe.{Decoder, Encoder, Json}
import sttp.model.StatusCode

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.InMemoryIdempotencyRepository
import momo.api.auth.AuthenticatedAccount
import momo.api.domain.AccountRole
import momo.api.domain.ids.AccountId
import momo.api.endpoints.ProblemDetails
import momo.api.repositories.{IdempotencyRecord, IdempotencyRepository, IdempotencyResponse}

final class IdempotencyReplaySpec extends MomoCatsEffectSuite:
  private val account = AuthenticatedAccount(
    AccountId.unsafeFromString("account_ponta"),
    "ponta",
    AccountRole.Admin,
    None,
  )
  private val endpoint = "POST /api/testing/idempotency"
  private val now = IO.pure(Instant.parse("2026-05-14T00:00:00Z"))
  private val request = Json.obj("value" -> Json.fromString("same"))
  private val result = Json.obj("saved" -> Json.True)

  private def guard(repository: IdempotencyRepository[IO]): IdempotencyReplay.Guard[IO] =
    IdempotencyReplay.Guard[IO](repository, _ => IO.pure(true), 100)

  private def submit[A: Encoder: Decoder](
      guard: IdempotencyReplay.Guard[IO],
      key: String,
      payload: Json,
  )(mutation: IO[A]): IO[Either[ProblemDetails.ProblemResponse, A]] =
    IdempotencyReplay.wrap[IO, Json, A](
      guard,
      Some(key),
      account,
      endpoint,
      payload,
      now,
      mutation.map(Right(_))
    )

  test("an in-flight retry returns a specific 409 code") {
    for
      repository <- InMemoryIdempotencyRepository.create[IO]
      started <- IO.deferred[Unit]
      first =
        submit(guard(repository), "in-flight", request)(started.complete(()) *> IO.never[Json])
      second <- first.background.use { _ =>
        started.get *> submit(guard(repository), "in-flight", request)(IO.pure(result))
      }
    yield second match
      case Left(problem) =>
        assertEquals(problem.status, StatusCode.Conflict)
        assertEquals(problem.body.code, "IDEMPOTENCY_IN_PROGRESS")
      case Right(value) => fail(s"expected in-progress problem, got replay: $value")
  }

  test("saved raw keys replay before fresh validation and preserve legacy body IDs") {
    val legacy = Json.obj("memberId" -> Json.fromString("member_ponta"))
    val canonical = Json.obj("memberId" -> Json.fromString("00112233-4455-6677-8899-aabbccddeeff"))
    val rawKey = "saved legacy key with spaces"
    for
      underlying <- InMemoryIdempotencyRepository.create[IO]
      _ <- submit(guard(underlying), "seed-key", legacy)(IO.pure(result))
      saved <- underlying.lookup("seed-key", account.accountId, endpoint)
        .map(_.getOrElse(fail("missing saved response")).copy(key = rawKey))
      repository = new IdempotencyRepository[IO]:
        export underlying.{reserveWithinAccountLimit, complete, abandon, cleanup}
        def lookup(key: String, accountId: AccountId, path: String): IO[Option[IdempotencyRecord]] =
          IO.pure(
            Option.when(key == rawKey && accountId == account.accountId && path == endpoint)(saved)
          )
      blocked = IdempotencyReplay.Guard[IO](repository, _ => IO.pure(false), 0)
      attempts <- IO.ref(0)
      mutate = attempts.update(_ + 1).as(result)
      replay <- submit(blocked, rawKey, legacy)(mutate)
      changed <- submit(blocked, rawKey, canonical)(mutate)
      invalid <- submit(guard(repository), "fresh key with spaces", legacy)(mutate)
      count <- attempts.get
    yield
      assertEquals(replay, Right(result))
      assertEquals(changed.left.toOption.map(_.body.code), Some("IDEMPOTENCY_PAYLOAD_MISMATCH"))
      assertEquals(invalid.left.toOption.map(_.status), Some(StatusCode.UnprocessableEntity))
      assertEquals(count, 0)
  }

  test("raised mutation errors keep the reservation when commit status is unknown") {
    val error = new RuntimeException("boom")
    for
      repository <- InMemoryIdempotencyRepository.create[IO]
      attempts <- IO.ref(0)
      first <- submit(guard(repository), "failed-mutation", request)(
        attempts.update(_ + 1) *> IO.raiseError[Json](error)
      ).attempt
      second <-
        submit(guard(repository), "failed-mutation", request)(attempts.update(_ + 1).as(result))
      count <- attempts.get
    yield
      assertEquals(first, Left(error))
      assertEquals(second.left.toOption.map(_.body.code), Some("IDEMPOTENCY_IN_PROGRESS"))
      assertEquals(count, 1)
  }

  test("cancellation after a successful mutation still records its replay") {
    TestControl.executeEmbed {
      for
        underlying <- InMemoryIdempotencyRepository.create[IO]
        recordingStarted <- IO.deferred[Unit]
        repository = new IdempotencyRepository[IO]:
          export underlying.{lookup, reserveWithinAccountLimit, abandon, cleanup}
          def complete(
              key: String,
              accountId: AccountId,
              endpoint: String,
              requestHash: Vector[Byte],
              response: IdempotencyResponse,
          ): IO[Unit] = recordingStarted.complete(()).void *> IO.sleep(100.millis) *>
            underlying.complete(key, accountId, endpoint, requestHash, response)
        attempts <- IO.ref(0)
        run =
          submit(guard(repository), "cancel-after-save", request)(attempts.update(_ + 1).as(result))
        first <- run.start
        _ <- recordingStarted.get
        _ <- first.cancel
        outcome <- first.join
        replay <- run
        count <- attempts.get
      yield
        assert(outcome.isCanceled)
        assertEquals(replay, Right(result))
        assertEquals(count, 1)
    }
  }

  test("an undecodable stored replay returns an internal problem") {
    for
      repository <- InMemoryIdempotencyRepository.create[IO]
      first <- submit(guard(repository), "undecodable-replay", request)(IO.pure(result))
      second <- submit(guard(repository), "undecodable-replay", request)(
        IO.raiseError[Int](new IllegalStateException("replay should not run the mutation"))
      )
    yield
      assertEquals(first, Right(result))
      second match
        case Left(problem) =>
          assertEquals(problem.status, StatusCode.InternalServerError)
          assertEquals(problem.body.code, "INTERNAL_ERROR")
        case Right(value) => fail(s"expected stored response decode failure, got replay: $value")
  }

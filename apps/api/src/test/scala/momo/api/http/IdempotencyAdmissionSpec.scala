package momo.api.http

import java.time.Instant

import scala.concurrent.duration.*

import cats.effect.IO
import cats.effect.testkit.TestControl
import cats.syntax.all.*
import io.circe.Json

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.InMemoryIdempotencyRepository
import momo.api.auth.{AuthenticatedAccount, LoginRateLimiter}
import momo.api.domain.AccountRole
import momo.api.domain.ids.AccountId
import momo.api.endpoints.ProblemDetails
import momo.api.repositories.{IdempotencyRecord, IdempotencyRepository, IdempotencyReservation}

final class IdempotencyAdmissionSpec extends MomoCatsEffectSuite:
  private val account = AuthenticatedAccount(
    AccountId.unsafeFromString("account_ponta"),
    "ponta",
    AccountRole.Admin,
    None
  )
  private val endpoint = "POST /api/testing/admission"
  private val now = Instant.parse("2026-05-14T00:00:00Z")

  private def submit(guard: IdempotencyReplay.Guard[IO], key: String)(mutation: IO[Json])
      : IO[Either[ProblemDetails.ProblemResponse, Json]] = IdempotencyReplay.wrap[IO, Json, Json](
    guard,
    Some(key),
    account,
    endpoint,
    Json.obj(),
    IO.pure(now),
    mutation.map(Right(_))
  )

  for completed <- List(false, true) do
    test(s"overlapping retries consume one slot when the first mutation is completed=$completed") {
      TestControl.executeEmbed {
        for
          underlying <- InMemoryIdempotencyRepository.create[IO]
          lookupRead <- IO.deferred[Unit]
          resumeLookup <- IO.deferred[Unit]
          delayed = new IdempotencyRepository[IO]:
            export underlying.{reserveWithinAccountLimit, complete, abandon, cleanup}
            def lookup(
                key: String,
                accountId: AccountId,
                path: String
            ): IO[Option[IdempotencyRecord]] =
              underlying.lookup(key, accountId, path)
                .flatTap(_ => lookupRead.complete(()) *> resumeLookup.get)
          limiter <- LoginRateLimiter.create[IO](1, IO.pure(now))
          guard = IdempotencyReplay.Guard(underlying, limiter, 10)
          attempts <- IO.ref(0)
          ownerStarted <- IO.deferred[Unit]
          finishOwner <- IO.deferred[Unit]
          mutate = attempts.updateAndGet(_ + 1).map(Json.fromInt)
          retry <- submit(guard.copy(repository = delayed), "same-key")(mutate).start
          _ <- lookupRead.get
          owner <-
            submit(guard, "same-key")(ownerStarted.complete(()) *> finishOwner.get *> mutate).start
          _ <- ownerStarted.get
          _ <- (finishOwner.complete(()) *> owner.joinWithNever).whenA(completed)
          _ <- resumeLookup.complete(())
          overlap <- retry.joinWithNever
          _ <- finishOwner.complete(())
          first <- owner.joinWithNever
          replay <- submit(guard, "same-key")(mutate)
          count <- attempts.get
        yield
          assertEquals(first, Right(Json.fromInt(1)))
          if completed then assertEquals(overlap, first)
          else assertEquals(overlap.left.toOption.map(_.body.code), Some("IDEMPOTENCY_IN_PROGRESS"))
          assertEquals(replay, first)
          assertEquals(count, 1)
      }
    }

  test("rate denial releases an unstarted reservation for a retry in the next window") {
    for
      repository <- InMemoryIdempotencyRepository.create[IO]
      time <- IO.ref(now)
      limiter <- LoginRateLimiter.create[IO](1, time.get)
      guard = IdempotencyReplay.Guard(repository, limiter, 2)
      attempts <- IO.ref(0)
      mutate = attempts.updateAndGet(_ + 1).map(Json.fromInt)
      first <- submit(guard, "accepted")(mutate)
      denied <- submit(guard, "retry-later")(mutate)
      _ <- time.set(now.plusSeconds(60))
      retried <- submit(guard, "retry-later")(mutate)
    yield
      assertEquals(first, Right(Json.fromInt(1)))
      assertEquals(denied.left.toOption.map(_.status), Some(sttp.model.StatusCode.TooManyRequests))
      assertEquals(retried, Right(Json.fromInt(2)))
  }

  for anotherOwner <- List(false, true) do
    test(
      s"cancellation while the reservation result is in transit respects ownership, other owner=$anotherOwner"
    ) {
      TestControl.executeEmbed {
        for
          underlying <- InMemoryIdempotencyRepository.create[IO]
          entrySeen <- IO.deferred[IdempotencyRecord]
          reserve <- IO.deferred[Unit]
          resultReady <- IO.deferred[Unit]
          delayed = new IdempotencyRepository[IO]:
            export underlying.{lookup, complete, abandon, cleanup}
            def reserveWithinAccountLimit(entry: IdempotencyRecord, at: Instant, limit: Int)
                : IO[IdempotencyReservation] =
              entrySeen.complete(entry) *> reserve.get *>
                underlying.reserveWithinAccountLimit(entry, at, limit)
                  .flatTap(_ => resultReady.complete(()) *> IO.sleep(1.second))
          limiter <- LoginRateLimiter.create[IO](1, IO.pure(now))
          guard = IdempotencyReplay.Guard(underlying, limiter, 1)
          attempts <- IO.ref(0)
          mutate = attempts.updateAndGet(_ + 1).map(Json.fromInt)
          request <- submit(guard.copy(repository = delayed), "in-transit")(mutate).start
          entry <- entrySeen.get
          _ <- underlying.reserveWithinAccountLimit(entry, now, 1).whenA(anotherOwner)
          _ <- reserve.complete(())
          _ <- resultReady.get
          _ <- request.cancel
          outcome <- request.join
          retried <- submit(guard, "in-transit")(mutate)
          count <- attempts.get
        yield
          assert(outcome.isCanceled)
          if anotherOwner then
            assertEquals(retried.left.toOption.map(_.body.code), Some("IDEMPOTENCY_IN_PROGRESS"))
            assertEquals(count, 0)
          else
            assertEquals(retried, Right(Json.fromInt(1)))
            assertEquals(count, 1)
      }
    }

  for cancelled <- List(false, true) do
    test(s"interrupted rate admission releases its reservation, cancellation=$cancelled") {
      TestControl.executeEmbed {
        for
          repository <- InMemoryIdempotencyRepository.create[IO]
          limiter <- LoginRateLimiter.create[IO](1, IO.pure(now))
          guard = IdempotencyReplay.Guard(repository, limiter, 1)
          checking <- IO.deferred[Unit]
          interrupted = checking.complete(()) *> (
            if cancelled then IO.never[Boolean]
            else IO.raiseError[Boolean](new IllegalStateException)
          )
          attempts <- IO.ref(0)
          mutate = attempts.updateAndGet(_ + 1).map(Json.fromInt)
          request <-
            submit(guard.copy(mutationRateLimiter = _ => interrupted), "unstarted")(mutate).start
          _ <- checking.get
          _ <- request.cancel.whenA(cancelled)
          outcome <- request.join
          retried <- submit(guard, "unstarted")(mutate)
        yield
          assert(if cancelled then outcome.isCanceled else outcome.isError)
          assertEquals(retried, Right(Json.fromInt(1)))
      }
    }

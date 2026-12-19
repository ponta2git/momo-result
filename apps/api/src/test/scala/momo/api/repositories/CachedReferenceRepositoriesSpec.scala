package momo.api.repositories

import java.time.Instant

import scala.concurrent.duration.DurationInt

import cats.effect.testkit.TestControl
import cats.effect.{Deferred, IO, Ref}
import cats.syntax.all.*

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.{InMemoryGameTitlesRepository, InMemoryMemberAliasesRepository}
import momo.api.domain.ids.*
import momo.api.domain.{GameTitle, MemberAlias}
import momo.api.errors.AppError
import momo.api.testing.AppErrorAssertions.{assertAppError, assertRight}

final class CachedReferenceRepositoriesSpec extends MomoCatsEffectSuite:
  private val now = Instant.parse("2026-01-01T00:00:00Z")
  private val memberId = MemberId.unsafeFromString("ponta")
  private val titleId = GameTitleId.unsafeFromString("momotetsu2")
  private val title = GameTitle(titleId, "桃鉄2", "momotetsu2", 1, now)
  private val renamed = title.copy(name = "桃鉄2改")
  private val aliasId = MemberAliasId.unsafeFromString("alias-1")
  private val alias = MemberAlias(aliasId, memberId, "ぽんた", now)

  private def titleStore: IO[InMemoryGameTitlesRepository[IO]] =
    InMemoryGameTitlesRepository.create[IO].flatTap(
      _.createWithNextDisplayOrder(title).map(assertRight)
    )

  private def afterWrite(
      store: GameTitlesRepository[IO],
      afterCommit: IO[Unit]
  ): GameTitlesRepository[IO] =
    new GameTitlesRepository[IO]:
      export store.{list, find, createWithNextDisplayOrder, delete}
      def update(value: GameTitle): IO[Either[AppError, Unit]] =
        store.update(value).flatTap(_.traverse_(_ => afterCommit))

  test("member ID lookup remains available when the complete catalog cannot be loaded"):
    val unavailable = new IllegalStateException("catalog unavailable")
    val delegate = new MembersRepository[IO]:
      def list = IO.raiseError(unavailable)
      def find(id: MemberId) = IO.pure(Option.when(id == memberId)(memberId))
    for
      cached <- CachedReferenceRepositories.members[IO](delegate, 1.hour)
      foundById <- cached.find(memberId)
      listed <- cached.list.attempt
    yield
      assertEquals(foundById, Some(memberId))
      assertEquals(listed, Left(unavailable))

  test("concurrent cache misses share one successful delegate load"):
    TestControl.executeEmbed {
      for
        calls <- Ref.of[IO, Int](0)
        delegate = new MembersRepository[IO]:
          def list = calls.update(_ + 1) *> IO.sleep(1.second).as(List(memberId))
          def find(id: MemberId) = list.map(_.find(_ == id))
        cached <- CachedReferenceRepositories.members[IO](delegate, 1.hour)
        results <- List.fill(12)(cached.list).parSequence
        count <- calls.get
      yield
        assertEquals(results, List.fill(12)(List(memberId)))
        assertEquals(count, 1)
    }

  test("a cached title refreshes after its lifetime even without a local write"):
    TestControl.executeEmbed {
      for
        delegate <- titleStore
        cached <- CachedReferenceRepositories.gameTitles[IO](delegate, 1.hour)
        first <- cached.list
        _ <- delegate.update(renamed).map(assertRight)
        before <- IO.sleep(59.minutes) *> cached.list
        after <- IO.sleep(2.minutes) *> cached.list
      yield
        assertEquals(first, List(title))
        assertEquals(before, first)
        assertEquals(after, List(renamed))
    }

  test("cancelling the reload owner lets another reader populate the cache"):
    for
      calls <- Ref.of[IO, Int](0)
      started <- Deferred[IO, Unit]
      delegate = new MembersRepository[IO]:
        def list = calls.getAndUpdate(_ + 1).flatMap {
          case 0 => started.complete(()).void *> IO.never[List[MemberId]]
          case _ => IO.pure(List(memberId))
        }
        def find(id: MemberId) = list.map(_.find(_ == id))
      cached <- CachedReferenceRepositories.members[IO](delegate, 1.hour)
      (_, result) <- (
        cached.list.background.use(_ => started.get),
        started.get *> cached.list,
      ).parTupled
      cachedResult <- cached.list
      count <- calls.get
    yield
      assertEquals(result, List(memberId))
      assertEquals(cachedResult, result)
      assertEquals(count, 2)

  test("game title writes invalidate cached rows"):
    for
      store <- titleStore
      cached <- CachedReferenceRepositories.gameTitles[IO](store, 1.hour)
      first <- cached.list
      _ <- cached.update(renamed).map(assertRight)
      second <- cached.list
    yield
      assertEquals(first, List(title))
      assertEquals(second, List(renamed))

  test("a reload racing with a successful write cannot restore stale rows"):
    for
      store <- titleStore
      snapshotTaken <- Deferred[IO, Unit]
      releaseSnapshot <- Deferred[IO, Unit]
      delegate = new GameTitlesRepository[IO]:
        export store.{find, createWithNextDisplayOrder, update, delete}
        def list = store.list.flatTap(_ => snapshotTaken.complete(()) *> releaseSnapshot.get)
      cached <- CachedReferenceRepositories.gameTitles[IO](delegate, 1.hour)
      (found, _) <- (
        cached.list,
        snapshotTaken.get *> cached.update(renamed).map(assertRight) *>
          releaseSnapshot.complete(()),
      ).parTupled
      again <- cached.list
    yield
      assertEquals(found, List(renamed))
      assertEquals(again, found)

  test("a rejected write keeps the current cache entry"):
    for
      store <- titleStore
      cached <- CachedReferenceRepositories.gameTitles[IO](store, 1.hour)
      before <- cached.list
      // Simulate an external writer. A spurious local invalidation would expose this change.
      _ <- store.update(renamed).map(assertRight)
      rejected <- cached.update(title.copy(id = GameTitleId.unsafeFromString("missing")))
      after <- cached.list
    yield
      assertAppError(rejected, "NOT_FOUND", "game title")
      assertEquals(before, List(title))
      assertEquals(after, before)

  test("cancellation after a delegate write cannot preserve stale cached rows"):
    for
      store <- titleStore
      committed <- Deferred[IO, Unit]
      interrupted = afterWrite(store, committed.complete(()) *> IO.never[Unit])
      cached <- CachedReferenceRepositories.gameTitles[IO](interrupted, 1.hour)
      before <- cached.list
      _ <- cached.update(renamed).background.use(_ => committed.get)
      after <- cached.list
    yield
      assertEquals(before, List(title))
      assertEquals(after, List(renamed))

  test("a lost write response cannot preserve cached rows from before the commit"):
    val lost = new java.io.IOException("commit response lost")
    for
      store <- titleStore
      cached <-
        CachedReferenceRepositories.gameTitles[IO](afterWrite(store, IO.raiseError(lost)), 1.hour)
      before <- cached.list
      result <- cached.update(renamed).attempt
      after <- cached.list
    yield
      assertEquals(before, List(title))
      assertEquals(result, Left(lost))
      assertEquals(after, List(renamed))

  test("member alias catalog invalidates after create"):
    val secondAlias = MemberAlias(MemberAliasId.unsafeFromString("alias-2"), memberId, "ponta", now)
    for
      delegate <- InMemoryMemberAliasesRepository.create[IO]
      _ <- delegate.create(alias).map(assertRight)
      cached <- CachedReferenceRepositories.memberAliases[IO](delegate, 1.hour)
      first <- cached.list(None)
      created <- cached.create(secondAlias)
      second <- cached.list(None)
    yield
      assertEquals(first, List(alias))
      assertEquals(created, Right(()))
      assertEquals(second, List(alias, secondAlias))

  test("filtered aliases and single records do not depend on the full catalog budget"):
    val exceedsBudget = new IllegalStateException("catalog exceeds budget")
    for
      store <- InMemoryMemberAliasesRepository.create[IO]
      _ <- store.create(alias).map(assertRight)
      delegate = new MemberAliasesRepository[IO]:
        export store.{create, update, delete, find}
        def list(id: Option[MemberId]) = id match
          case None => IO.raiseError(exceedsBudget)
          case Some(_) => store.list(id)
      cached <- CachedReferenceRepositories.memberAliases[IO](delegate, 1.hour)
      all <- cached.list(None).attempt
      filtered <- cached.list(Some(memberId))
      found <- cached.find(aliasId)
      deleted <- cached.delete(aliasId)
      after <- cached.find(aliasId)
    yield
      assertEquals(all, Left(exceedsBudget))
      assertEquals(filtered, List(alias))
      assertEquals(found, Some(alias))
      assertEquals(deleted, Right(()))
      assertEquals(after, None)

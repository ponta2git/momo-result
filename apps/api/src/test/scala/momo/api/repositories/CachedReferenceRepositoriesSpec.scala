package momo.api.repositories

import java.time.Instant

import scala.concurrent.duration.DurationInt

import cats.effect.testkit.TestControl
import cats.effect.{Deferred, IO, Ref}
import cats.syntax.all.*

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.InMemoryMemberAliasesRepository
import momo.api.domain.ids.*
import momo.api.domain.{GameTitle, MemberAlias}
import momo.api.errors.AppError

final class CachedReferenceRepositoriesSpec extends MomoCatsEffectSuite:
  private val now = Instant.parse("2026-01-01T00:00:00Z")
  private val memberId = MemberId.unsafeFromString("ponta")
  private val titleId = GameTitleId.unsafeFromString("momotetsu2")
  private val title = GameTitle(titleId, "桃鉄2", "momotetsu2", 1, now)
  private val aliasId = MemberAliasId.unsafeFromString("alias-1")
  private val alias = MemberAlias(aliasId, memberId, "ぽんた", now)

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
      val renamed = title.copy(name = "桃鉄2改")
      for
        rows <- Ref.of[IO, List[GameTitle]](List(title))
        calls <- Ref.of[IO, Int](0)
        delegate = CountingGameTitlesRepository(rows, calls)
        cached <- CachedReferenceRepositories.gameTitles[IO](delegate, 1.hour)
        first <- cached.list
        _ <- rows.set(List(renamed))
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
    val renamed = title.copy(name = "桃鉄2改")
    for
      rows <- Ref.of[IO, List[GameTitle]](List(title))
      listCalls <- Ref.of[IO, Int](0)
      delegate = CountingGameTitlesRepository(rows, listCalls)
      cached <- CachedReferenceRepositories.gameTitles[IO](delegate, 1.hour)
      first <- cached.list.map(_.headOption)
      _ <- cached.list.map(_.headOption)
      beforeWriteCalls <- listCalls.get
      _ <- cached.update(renamed)
      second <- cached.list.map(_.headOption)
      afterWriteCalls <- listCalls.get
    yield
      assertEquals(first.map(_.name), Some("桃鉄2"))
      assertEquals(beforeWriteCalls, 1)
      assertEquals(second.map(_.name), Some("桃鉄2改"))
      assertEquals(afterWriteCalls, 2)

  test("a reload racing with a successful write cannot restore stale rows"):
    val renamed = title.copy(name = "桃鉄2改")
    for
      rows <- Ref.of[IO, List[GameTitle]](List(title))
      listCalls <- Ref.of[IO, Int](0)
      snapshotTaken <- Deferred[IO, Unit]
      releaseSnapshot <- Deferred[IO, Unit]
      delegate = RacingGameTitlesRepository(rows, listCalls, snapshotTaken, releaseSnapshot)
      cached <- CachedReferenceRepositories.gameTitles[IO](delegate, 1.hour)
      (found, updated) <- (
        cached.list.map(_.headOption),
        (snapshotTaken.get *> cached.update(renamed)).flatTap(_ => releaseSnapshot.complete(())),
      ).parTupled
      calls <- listCalls.get
    yield
      assertEquals(updated, Right(()))
      assertEquals(found.map(_.name), Some("桃鉄2改"))
      assertEquals(calls, 2)

  test("a rejected write keeps the current cache entry"):
    val rejection = AppError.Conflict("duplicate title")
    for
      rows <- Ref.of[IO, List[GameTitle]](List(title))
      listCalls <- Ref.of[IO, Int](0)
      delegate = new CountingGameTitlesRepository(rows, listCalls):
        override def update(title: GameTitle): IO[Either[AppError, Unit]] = IO.pure(Left(rejection))
      cached <- CachedReferenceRepositories.gameTitles[IO](delegate, 1.hour)
      _ <- cached.list.map(_.headOption)
      result <- cached.update(title.copy(name = "ignored"))
      second <- cached.list.map(_.headOption)
      calls <- listCalls.get
    yield
      assertEquals(result, Left(rejection))
      assertEquals(second, Some(title))
      assertEquals(calls, 1)

  test("cancellation after a delegate write cannot preserve stale cached rows"):
    val renamed = title.copy(name = "桃鉄2改")
    for
      rows <- Ref.of[IO, List[GameTitle]](List(title))
      listCalls <- Ref.of[IO, Int](0)
      writeCommitted <- Deferred[IO, Unit]
      delegate = new CountingGameTitlesRepository(rows, listCalls):
        override def update(title: GameTitle): IO[Either[AppError, Unit]] = super.update(title) *>
          writeCommitted.complete(()) *> IO.never
      cached <- CachedReferenceRepositories.gameTitles[IO](delegate, 1.hour)
      _ <- cached.list.map(_.headOption)
      _ <- cached.update(renamed).background.use(_ => writeCommitted.get)
      found <- cached.list.map(_.headOption)
      calls <- listCalls.get
    yield
      assertEquals(found.map(_.name), Some("桃鉄2改"))
      assertEquals(calls, 2)

  test("member alias catalog invalidates after create"):
    val secondAlias = MemberAlias(MemberAliasId.unsafeFromString("alias-2"), memberId, "ponta", now)
    for
      delegate <- InMemoryMemberAliasesRepository.create[IO]
      _ <- delegate.create(alias)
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
      _ <- store.create(alias)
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

  test("a lost write response cannot preserve cached rows from before the commit"):
    val renamed = title.copy(name = "桃鉄2改")
    val connectionLost = new java.io.IOException("commit response lost")
    for
      rows <- Ref.of[IO, List[GameTitle]](List(title))
      listCalls <- Ref.of[IO, Int](0)
      delegate = new CountingGameTitlesRepository(rows, listCalls):
        override def update(value: GameTitle): IO[Either[AppError, Unit]] =
          rows.set(List(value)) *> IO.raiseError(connectionLost)
      cached <- CachedReferenceRepositories.gameTitles[IO](delegate, 1.hour)
      before <- cached.list.map(_.headOption)
      result <- cached.update(renamed).attempt
      after <- cached.list.map(_.headOption)
    yield
      assertEquals(before, Some(title))
      assertEquals(result, Left(connectionLost))
      assertEquals(after, Some(renamed))

  private class CountingGameTitlesRepository(
      rows: Ref[IO, List[GameTitle]],
      listCalls: Ref[IO, Int],
  ) extends GameTitlesRepository[IO]:
    def list: IO[List[GameTitle]] = listCalls.update(_ + 1) *> rows.get
    def find(id: GameTitleId): IO[Option[GameTitle]] = rows.get.map(_.find(_.id == id))
    def createWithNextDisplayOrder(title: GameTitle): IO[Either[AppError, GameTitle]] =
      rows.update(existing => existing :+ title).as(Right(title))
    def update(title: GameTitle): IO[Either[AppError, Unit]] = rows.update(_.map(row =>
      if row.id == title.id then title else row
    )).as(Right(()))
    def delete(id: GameTitleId): IO[Either[AppError, Unit]] = rows
      .update(_.filterNot(_.id == id)).as(Right(()))

  private final class RacingGameTitlesRepository(
      rows: Ref[IO, List[GameTitle]],
      listCalls: Ref[IO, Int],
      snapshotTaken: Deferred[IO, Unit],
      releaseSnapshot: Deferred[IO, Unit],
  ) extends CountingGameTitlesRepository(rows, listCalls):
    override def list: IO[List[GameTitle]] =
      super.list.flatTap(_ => snapshotTaken.complete(()) *> releaseSnapshot.get)

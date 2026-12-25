package momo.api.integration

import java.time.Instant

import cats.effect.IO
import cats.syntax.all.*
import org.typelevel.doobie
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.PostgresOAuthStateReplayGuard
import momo.api.auth.SessionTokenHash

final class PostgresOAuthStateReplayGuardSpec extends IntegrationSuite:
  private def guard = new PostgresOAuthStateReplayGuard[IO](transactor)
  private def databaseNow = sql"SELECT clock_timestamp()".query[Instant].unique.transact(transactor)

  test("parallel callbacks consume once and a recreated guard preserves the committed hash") {
    for
      now <- databaseNow
      hash <- SessionTokenHash.sha256[IO]("raw-oauth-state")
      results <- List.fill(12)(guard.consume(hash, now.plusSeconds(300))).parSequence
      replay <- guard.consume(hash, now.plusSeconds(300))
      stored <- sql"SELECT state_hash FROM oauth_state_consumptions".query[String]
        .to[List].transact(transactor)
    yield
      assertEquals(results.count(identity), 1)
      assert(!replay)
      assertEquals(stored, List(hash))
  }

  test("cleanup preserves live consumptions and expired states cannot be consumed again") {
    for
      now <- databaseNow
      accepted <- guard.consume("live", now.plusSeconds(300))
      _ <- sql"INSERT INTO oauth_state_consumptions VALUES ('expired', ${now.minusSeconds(1)})"
        .update.run.transact(transactor)
      deleted <- guard.deleteExpired
      replay <- guard.consume("live", now.plusSeconds(300))
      expired <- guard.consume("expired", now.minusSeconds(1))
      boundary <- guard.consume("boundary", now)
      rows <- sql"SELECT state_hash FROM oauth_state_consumptions".query[String]
        .to[List].transact(transactor)
    yield
      assert(accepted)
      assertEquals(deleted, 1)
      assert(!replay)
      assert(!expired)
      assert(!boundary)
      assertEquals(rows, List("live"))
  }

  for committed <- List(false, true) do
    test(s"a commit error fails closed even when commit already succeeded: $committed") {
      val failure = new RuntimeException("simulated commit failure")
      val commit = if committed then doobie.free.connection.commit else ().pure[ConnectionIO]
      val failing = Transactor.after.set(
        transactor,
        commit *> failure.raiseError[ConnectionIO, Unit]
      )
      for
        now <- databaseNow
        result <- new PostgresOAuthStateReplayGuard[IO](failing)
          .consume("commit-failure", now.plusSeconds(300)).attempt
        retried <- guard.consume("commit-failure", now.plusSeconds(300))
      yield
        assertEquals(result, Left(failure))
        assertEquals(retried, !committed)
    }

  test("a callback waiting on deletion rejects state that expires before the insert resumes") {
    for
      now <- databaseNow
      expiresAt = now.plusSeconds(2)
      consumed <- guard.consume("cleanup-race", expiresAt)
      (deleted, result) <- commitWhileBlocked(
        xa =>
          sql"DELETE FROM oauth_state_consumptions WHERE state_hash = 'cleanup-race'"
            .update.run.transact(xa),
        guard.consume("cleanup-race", expiresAt),
        whileBlocked = awaitDatabaseDeadline(expiresAt),
      )
    yield
      assert(consumed)
      assertEquals(deleted, 1)
      assert(!result)
  }

package momo.api.integration

import java.time.{Duration, Instant}
import java.util.concurrent.atomic.AtomicInteger

import scala.concurrent.duration.{DurationInt, DurationLong}

import cats.effect.{IO, Resource}
import cats.syntax.applicative.*
import munit.AnyFixture
import org.typelevel.doobie
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.doobie.{ConnectionIO, Transactor}

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.postgres.PostgresIdentities
import momo.api.testing.TestTags

/**
 * Base for tests that hit an isolated Postgres Testcontainer migrated with momo-db SQL.
 *
 * The Testcontainer and migrated schema are shared by all DB integration suites in the forked test
 * JVM. Each DB test configuration owns one forked JVM, container and migration sequence.
 * The test-local fixture resets application data before exposing the shared transactor.
 */
abstract class IntegrationSuite extends MomoCatsEffectSuite:
  protected def databaseTag: munit.Tag = TestTags.DbIntegration
  protected def identitySchema: PostgresIdentities = PostgresIdentities.Legacy
  protected given identityMode: PostgresIdentities = identitySchema

  override def munitTests(): Seq[munit.Test] = super.munitTests()
    .map(_.tag(databaseTag))

  protected val dbFixture = ResourceTestLocalFixture(
    "momo-it-db",
    Resource.eval(IntegrationDb.acquire).evalTap(_.cleanup()),
  )

  override def munitFixtures: Seq[AnyFixture[?]] = List(dbFixture)

  protected def transactor: doobie.Transactor[IO] = dbFixture().transactor
  protected def dataSource: javax.sql.DataSource = dbFixture().transactor.kernel

  protected def insertOcrSourceImage(id: String, now: java.time.Instant): IO[Int] = sql"""
    INSERT INTO source_images (
      id, owner_account_id, object_key, idempotency_key_hash, status,
      media_type, byte_length, sha256_hex, width, height, available_at, created_at, updated_at
    ) VALUES (
      $id, 'account_ponta', ${s"source-images/$id.png"}, md5($id) || md5($id), 'AVAILABLE',
      'image/png', 128, repeat('b', 64), 1, 1, $now, $now, $now
    ) ON CONFLICT (id) DO NOTHING
  """.update.run.transact(transactor)

  /** Check that the entire public read came from a single read-only, repeatable-read snapshot. */
  protected def assertReadSnapshot[A](read: Transactor[IO] => IO[A]): IO[A] = IO.defer {
    val transactions = new AtomicInteger(0)
    val after =
      for
        settings <- sql"""
          SELECT current_setting('transaction_isolation'), current_setting('transaction_read_only')
        """.query[(String, String)].unique
        _ <- doobie.free.connection.delay {
          assertEquals(settings, ("repeatable read", "on"))
          val _ = transactions.incrementAndGet()
        }
        _ <- doobie.free.connection.commit
      yield ()
    read(Transactor.after.set(transactor, after)).map { result =>
      assertEquals(transactions.get(), 1, "the result must come from one database transaction")
      result
    }
  }

  /** The second operation must finish while the first transaction still holds its lock. */
  protected def runBeforeCommit[A](first: ConnectionIO[Unit], second: IO[A]): IO[A] =
    Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection)).use { connection =>
      val xa = Transactor.fromConnection[IO](connection, None)
      IO.blocking(connection.setAutoCommit(false)) *> xa.rawTrans.apply(first) *>
        second.background.use { completion =>
          (for
            value <- completion.flatMap(_.embedNever).timeout(2.seconds)
            _ <- IO.blocking(connection.commit())
          yield value).guarantee(IO.blocking(connection.rollback()))
        }
    }

  /** Keep the first write uncommitted until PostgreSQL observes a blocked waiter. */
  protected def commitWhileBlocked[A, B](
      first: Transactor[IO] => IO[A],
      second: IO[B],
  ): IO[(A, B)] = commitWhileBlocked(first, second, IO.unit)

  protected def commitWhileBlocked[A, B](
      first: Transactor[IO] => IO[A],
      second: IO[B],
      whileBlocked: IO[Unit],
  ): IO[(A, B)] = commitWhileBlocked(first, second, _ => whileBlocked)

  /** Finish a staged change on the locked connection before releasing the waiter. */
  protected def commitWhileBlocked[A, B](
      first: Transactor[IO] => IO[A],
      second: IO[B],
      finishFirst: Transactor[IO] => IO[Unit],
  ): IO[(A, B)] =
    Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection)).use { connection =>
      val xa = Transactor.fromConnection[IO](connection, None)
      val beforeCommit = Transactor.after.set(xa, ().pure[ConnectionIO])
      for
        written <- first(beforeCommit)
        pid <- xa.rawTrans.apply(sql"SELECT pg_backend_pid()".query[Int].unique)
        waited <- second.background.use { completion =>
          val result = completion.flatMap(_.embedNever)
          val observe = IO.race(awaitBackendBlockedBy(pid), result).flatMap {
            case Left(_) => finishFirst(xa)
            case Right(_) => IO.raiseError[Unit](
                new AssertionError(s"second operation finished without waiting for backend $pid")
              )
          }
          // Release the lock before joining the waiter, including on timeout or cancellation.
          (observe *> IO.blocking(connection.commit()))
            .guarantee(IO.blocking(connection.rollback())) *> result
        }
      yield written -> waited
    }

  /** Verify the waiter reached its lock in time, then let the database clock cross the deadline. */
  protected def awaitDatabaseDeadline(deadline: Instant): IO[Unit] =
    val databaseNow = sql"SELECT clock_timestamp()".query[Instant].unique.transact(transactor)
    def waitUntil(now: Instant): IO[Unit] =
      if now.isBefore(deadline) then
        IO.sleep(Duration.between(now, deadline).toMillis.max(1L).millis) *>
          databaseNow.flatMap(waitUntil)
      else IO.unit
    databaseNow.flatMap { now =>
      assert(now.isBefore(deadline), "the operation must reach its lock before expiry")
      waitUntil(now)
    }.timeout(5.seconds)

  /** Wait until PostgreSQL, rather than elapsed wall time, confirms a backend is lock-blocked. */
  protected def awaitBackendBlockedBy(blockerPid: Int): IO[Int] =
    awaitBackendBlockedBy(blockerPid, transactor)

  protected def awaitBackendBlockedBy(blockerPid: Int, observer: Transactor[IO]): IO[Int] =
    // The observer may itself hold the lock. Do not commit its transaction when polling.
    val observe = observer.rawTrans.apply(sql"""
      SELECT pid FROM pg_stat_activity
      WHERE $blockerPid = ANY(pg_blocking_pids(pid))
      LIMIT 1
    """.query[Int].option)

    def poll: IO[Int] = observe.flatMap {
      case Some(pid) => IO.pure(pid)
      case None => IO.cede *> IO.defer(poll)
    }

    poll.timeoutTo(
      5.seconds,
      IO.raiseError(
        new AssertionError(s"no backend became blocked by PostgreSQL backend $blockerPid")
      ),
    )
end IntegrationSuite

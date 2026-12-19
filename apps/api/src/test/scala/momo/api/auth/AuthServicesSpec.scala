package momo.api.auth

import java.time.Instant

import scala.concurrent.duration.*

import cats.effect.{Deferred, IO}
import cats.syntax.all.*

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.{
  InMemoryAppSessionsRepository,
  InMemoryLoginAccountAdministrationRepository,
  InMemoryLoginAccountsRepository
}
import momo.api.config.{AppEnv, AuthConfig}
import momo.api.domain.ids.{AccountId, MemberId, UserId}
import momo.api.domain.{AccountRole, LoginAccount}
import momo.api.errors.AppError
import momo.api.repositories.{
  AppSession,
  AppSessionsRepository,
  LoginSessionCreationRepository,
  SessionAccountLookup,
  UpdateLoginAccountData
}
import momo.api.testing.{
  RecordingAppSessionsRepository,
  RecordingDiscordOAuthClient,
  SuccessfulDiscordOAuthClient
}

final class AuthServicesSpec extends MomoCatsEffectSuite:
  private val config = AuthConfig.defaults(AppEnv.Test).copy(
    stateSigningKey = Some("test-signing-key"),
    stateTtl = 5.minutes,
    sessionTtl = 10.minutes,
    rateLimitPerMinute = 2,
  )

  private val instant = Instant.parse("2026-01-01T00:00:00Z")
  private val account = LoginAccount(
    id = AccountId.unsafeFromString("account_ponta"),
    discordUserId = UserId.unsafeFromString("123456789012345678"),
    displayName = "ぽんた",
    playerMemberId = Some(MemberId.unsafeFromString("member_ponta")),
    loginEnabled = true,
    role = AccountRole.Admin,
    createdAt = instant,
    updatedAt = instant,
  )

  test("CompleteOAuthLogin creates a session for an enabled allow-listed Discord account") {
    for
      repo <- RecordingAppSessionsRepository.create
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      sessions = sessionService(repo, accounts, IO.pure(instant))
      service = CompleteOAuthLogin[IO](
        SuccessfulDiscordOAuthClient(account.discordUserId.value),
        sessions,
        accounts,
      )
      result <- service.run("code")
      completion <- result match
        case Right(value) => IO.pure(value)
        case Left(failure) =>
          IO.raiseError(new AssertionError(s"expected completed login, got ${failure.reason}"))
      authenticated <- sessions.authenticate(Some(completion.session.cookieValue))
    yield
      assertEquals(completion.accountId, account.id)
      assertEquals(authenticated.map(_.account.accountId), Right(account.id))
  }

  test("CompleteOAuthLogin rejects Discord users without enabled login accounts") {
    for
      repo <- RecordingAppSessionsRepository.create
      accounts <- InMemoryLoginAccountsRepository.create[IO](Nil)
      sessions = sessionService(repo, accounts, IO.pure(instant))
      service = CompleteOAuthLogin[IO](
        SuccessfulDiscordOAuthClient("223456789012345678"),
        sessions,
        accounts,
      )
      result <- service.run("code")
    yield result match
      case Left(failure) if failure.reason == OAuthLoginFailure.DiscordUserNotAllowed.reason => ()
      case other => fail(s"expected DiscordUserNotAllowed, got $other")
  }

  test("CompleteOAuthLogin returns provider failures without blocking later login attempts") {
    for
      repo <- RecordingAppSessionsRepository.create
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      oauth <- RecordingDiscordOAuthClient
        .create(Left(AppError.DependencyFailed("Discord OAuth provider request failed.")))
      sessions = sessionService(repo, accounts, IO.pure(instant))
      service = CompleteOAuthLogin[IO](oauth, sessions, accounts)
      first <- service.run("first")
      second <- service.run("second")
      fetchCalls <- oauth.fetchCalls
    yield
      assertProviderFailure(first, "Discord OAuth provider request failed")
      assertProviderFailure(second, "Discord OAuth provider request failed")
      assertEquals(fetchCalls, 2)
  }

  test("CompleteOAuthCallback validates signatures before consuming state") {
    for
      repo <- RecordingAppSessionsRepository.create
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      reservations <- IO.ref(0)
      guard = new OAuthStateReplayGuard[IO]:
        def consume(stateHash: String, expiresAt: Instant): IO[Boolean] =
          val _ = (stateHash, expiresAt)
          reservations.update(_ + 1).as(true)
      sessions = sessionService(repo, accounts, IO.pure(instant))
      codec = stateCodec(IO.pure(instant))
      service = CompleteOAuthCallback[IO](
        codec,
        CompleteOAuthLogin[IO](
          SuccessfulDiscordOAuthClient(account.discordUserId.value),
          sessions,
          accounts,
        ),
        guard,
        "/",
      )
      invalid <- service.run(OAuthCallbackInput(None, Some("forged"), Some("forged"), None))
      countAfterInvalid <- reservations.get
      state <- codec.create(silent = false, redirectPath = None)
      valid <- service.run(OAuthCallbackInput(None, Some(state), Some(state), None))
      countAfterValid <- reservations.get
    yield
      List(invalid, valid).foreach {
        case OAuthCallbackDecision.Rejected(_, _) => ()
        case other => fail(s"expected rejected OAuth callback, got $other")
      }
      assertEquals(countAfterInvalid, 0)
      assertEquals(countAfterValid, 1)
  }

  test("CompleteOAuthCallback fails closed when shared state consumption is unavailable") {
    for
      repo <- RecordingAppSessionsRepository.create
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      oauth <- RecordingDiscordOAuthClient.create(Right(DiscordUser(account.discordUserId.value)))
      guard = new OAuthStateReplayGuard[IO]:
        def consume(stateHash: String, expiresAt: Instant): IO[Boolean] =
          val _ = (stateHash, expiresAt)
          IO.raiseError(new IllegalStateException("state store unavailable"))
      sessions = sessionService(repo, accounts, IO.pure(instant))
      codec = stateCodec(IO.pure(instant))
      service = CompleteOAuthCallback[IO](
        codec,
        CompleteOAuthLogin[IO](oauth, sessions, accounts),
        guard,
        "/",
      )
      state <- codec.create(silent = false, redirectPath = None)
      _ <- interceptMessageIO[IllegalStateException]("state store unavailable")(
        service.run(OAuthCallbackInput(Some("code"), Some(state), Some(state), None))
      )
      providerCalls <- oauth.fetchCalls
    yield assertEquals(providerCalls, 0)
  }

  test("CsrfTokenService verifies the hashed session csrf secret"):
    for csrfHash <- SessionTokenHash.sha256[IO]("secret") yield
      val session = AppSession(
        idHash = "session-hash",
        accountId = AccountId.unsafeFromString("account_ponta"),
        playerMemberId = Some(MemberId.unsafeFromString("member_ponta")),
        csrfSecretHash = csrfHash,
        createdAt = Instant.EPOCH,
        lastSeenAt = Instant.EPOCH,
        expiresAt = Instant.EPOCH.plusSeconds(60),
      )
      val csrf = CsrfTokenService()

      assertEquals(csrf.verify(session, Some("secret")), Right(()))
      assertEquals(
        csrf.verify(session, Some("bad")),
        Left(momo.api.errors.AppError.Forbidden("A valid CSRF token is required.")),
      )

  test("SessionService stores only token hashes and authenticates the v1 cookie"):
    for
      repo <- RecordingAppSessionsRepository.create
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      service = sessionService(repo, accounts, IO.pure(instant))
      created <- createdSession(service, account)
      tokens = SessionCookieCodec.decode(created.cookieValue).getOrElse(fail("cookie decode"))
      snapshot <- repo.snapshot
      stored = snapshot.sessions.values.headOption.getOrElse(fail("session not stored"))
      authenticated <- service.authenticate(Some(created.cookieValue))
    yield
      assertNotEquals(stored.idHash, tokens.sessionToken)
      assertNotEquals(stored.csrfSecretHash, tokens.csrfToken)
      assertEquals(snapshot.sessions.keySet, Set(stored.idHash))
      assertEquals(
        authenticated.map(auth => (auth.account.accountId, auth.csrfToken)),
        Right(account.id -> tokens.csrfToken),
      )

  test(
    "SessionService rejects legacy and malformed cookie credentials before accessing persistence"
  ):
    for
      repo <- RecordingAppSessionsRepository.create
      lookups <- IO.ref(0)
      lookup = new SessionAccountLookup[IO]:
        def find(idHash: String) =
          val _ = idHash
          lookups.update(_ + 1).as(None)
      creation = new LoginSessionCreationRepository[IO]:
        def createIfAccountCurrent(session: AppSession, expectedAccountUpdatedAt: Instant) =
          val _ = (session, expectedAccountUpdatedAt)
          IO.raiseError[Boolean](new IllegalStateException("session creation was not expected"))
      service = SessionService[IO](repo, config.sessionTtl, IO.pure(instant), lookup, creation)
      results <- List(
        "legacy-session-id",
        "v1.a.b",
        s"v1.${"a" * 43}.${"!" * 43}",
        s"v1.${"a" * 10000}.${"b" * 43}",
      ).traverse(cookie => service.authenticate(Some(cookie)))
      lookupCount <- lookups.get
    yield
      results.foreach(result =>
        assertEquals(result, Left(AppError.Unauthorized()))
      )
      assertEquals(lookupCount, 0)

  test("SessionService renews only after the midpoint of the session lifetime"):
    val midpoint = instant.plusSeconds(config.sessionTtl.toSeconds / 2)
    val renewal = midpoint.plusSeconds(1)
    for
      repo <- RecordingAppSessionsRepository.create
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      now <- IO.ref(instant)
      service = sessionService(repo, accounts, now.get)
      created <- createdSession(service, account)
      _ <- now.set(midpoint)
      atHalf <- service.authenticate(Some(created.cookieValue))
      before <- repo.snapshot
      _ <- now.set(renewal)
      afterHalf <- service.authenticate(Some(created.cookieValue))
      after <- repo.snapshot
      stored = after.sessions.values.headOption.getOrElse(fail("missing renewed session"))
    yield
      assertEquals(atHalf.map(_.account.accountId), Right(account.id))
      assertEquals(before.renews, 0)
      assertEquals(afterHalf.map(_.account.accountId), Right(account.id))
      assertEquals(after.renews, 1)
      assertEquals(stored.lastSeenAt, renewal)
      assertEquals(stored.expiresAt, renewal.plusSeconds(config.sessionTtl.toSeconds))

  test("SessionService rejects at expiry without renewing or deleting the stored session"):
    for
      repo <- RecordingAppSessionsRepository.create
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      nowRef <- IO.ref(instant)
      service = sessionService(repo, accounts, nowRef.get)
      created <- createdSession(service, account)
      before <- repo.snapshot
      stored = before.sessions.values.headOption.getOrElse(fail("session not stored"))
      _ <- nowRef.set(stored.expiresAt)
      result <- service.authenticate(Some(created.cookieValue))
      after <- repo.snapshot
    yield
      assertEquals(result, Left(AppError.Unauthorized("Session has expired.")))
      assertEquals(after.sessions.get(stored.idHash), Some(stored))
      assertEquals(after.deletes, Nil)
      assertEquals(after.renews, 0)

  test("SessionService expiry rejection cannot revoke a concurrently renewed session"):
    val renewingAt = instant.plusSeconds(config.sessionTtl.toSeconds - 1L)
    val expiredAt = instant.plusSeconds(config.sessionTtl.toSeconds + 1L)
    for
      repo <- InMemoryAppSessionsRepository.create[IO]
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      created <- createdSession(sessionService(repo, accounts, IO.pure(instant)), account)
      renewingLookupStarted <- Deferred[IO, Unit]
      releaseRenewingLookup <- Deferred[IO, Unit]
      expiredSnapshotRead <- Deferred[IO, Unit]
      releaseExpiredSnapshot <- Deferred[IO, Unit]
      lookup = SessionAccountLookup.fromRepositories(repo, accounts)
      renewingLookup = new SessionAccountLookup[IO]:
        def find(idHash: String) =
          renewingLookupStarted.complete(()) *> releaseRenewingLookup.get *> lookup.find(idHash)
      expiredLookup = new SessionAccountLookup[IO]:
        def find(idHash: String) = lookup.find(idHash).flatTap(_ =>
          expiredSnapshotRead.complete(()) *> releaseExpiredSnapshot.get
        )
      renewing = sessionService(repo, accounts, IO.pure(renewingAt), renewingLookup)
      expiring = sessionService(repo, accounts, IO.pure(expiredAt), expiredLookup)
      results <- renewing.authenticate(Some(created.cookieValue)).background.use { renewed =>
        renewingLookupStarted.get *>
          expiring.authenticate(Some(created.cookieValue)).background.use { expired =>
            for
              _ <- expiredSnapshotRead.get
              _ <- releaseRenewingLookup.complete(())
              renewedResult <- renewed.flatMap(_.embedNever)
              _ <- releaseExpiredSnapshot.complete(())
              expiredResult <- expired.flatMap(_.embedNever)
              freshResult <- sessionService(repo, accounts, IO.pure(expiredAt))
                .authenticate(Some(created.cookieValue))
            yield (renewedResult, expiredResult, freshResult)
          }
      }
    yield
      assertEquals(
        results._1.map(_.session.expiresAt),
        Right(renewingAt.plusSeconds(config.sessionTtl.toSeconds)),
      )
      assertEquals(results._2, Left(AppError.Unauthorized("Session has expired.")))
      assertEquals(results._3.map(_.account.accountId), Right(account.id))

  test("SessionService delayed renewal cannot shorten a newer session lifetime"):
    val earlierAt = instant.plusSeconds(6.minutes.toSeconds)
    val laterAt = earlierAt.plusSeconds(2)
    val afterEarlierExpiry = earlierAt.plusSeconds(config.sessionTtl.toSeconds + 1L)
    for
      repo <- InMemoryAppSessionsRepository.create[IO]
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      created <- createdSession(sessionService(repo, accounts, IO.pure(instant)), account)
      earlierSnapshotRead <- Deferred[IO, Unit]
      releaseEarlierSnapshot <- Deferred[IO, Unit]
      lookup = SessionAccountLookup.fromRepositories(repo, accounts)
      earlierLookup = new SessionAccountLookup[IO]:
        def find(idHash: String) = lookup.find(idHash).flatTap(_ =>
          earlierSnapshotRead.complete(()) *> releaseEarlierSnapshot.get
        )
      earlier = sessionService(repo, accounts, IO.pure(earlierAt), earlierLookup)
      results <- earlier.authenticate(Some(created.cookieValue)).background.use { completion =>
        for
          _ <- earlierSnapshotRead.get
          laterResult <- sessionService(repo, accounts, IO.pure(laterAt))
            .authenticate(Some(created.cookieValue))
          _ <- releaseEarlierSnapshot.complete(())
          earlierResult <- completion.flatMap(_.embedNever)
          freshResult <- sessionService(repo, accounts, IO.pure(afterEarlierExpiry))
            .authenticate(Some(created.cookieValue))
        yield (earlierResult, laterResult, freshResult)
      }
    yield
      assertEquals(results._1.map(_.account.accountId), Right(account.id))
      assertEquals(results._2.map(_.account.accountId), Right(account.id))
      assertEquals(results._3.map(_.account.accountId), Right(account.id))

  test("SessionService deletes sessions for disabled accounts during authentication"):
    val disabled = account.copy(loginEnabled = false)
    for
      repo <- RecordingAppSessionsRepository.create
      enabledAccounts <- InMemoryLoginAccountsRepository.create[IO](List(account))
      created <- createdSession(sessionService(repo, enabledAccounts, IO.pure(instant)), account)
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(disabled))
      service = sessionService(repo, accounts, IO.pure(instant))
      before <- repo.snapshot
      stored = before.sessions.values.headOption.getOrElse(fail("session not stored"))
      result <- service.authenticate(Some(created.cookieValue))
      after <- repo.snapshot
    yield
      assertEquals(result, Left(AppError.Forbidden("This account is not allowed to log in.")))
      assertEquals(after.sessions.get(stored.idHash), None)
      assertEquals(after.deletes, List(stored.idHash))

  test(
    "SessionService rejects login snapshots invalidated by disabling and re-enabling the account"
  ) {
    val backup = account.copy(
      id = AccountId.unsafeFromString("account_backup"),
      discordUserId = UserId.unsafeFromString("223456789012345678"),
    )
    for
      repo <- RecordingAppSessionsRepository.create
      accounts <- InMemoryLoginAccountsRepository.create[IO](List(account, backup))
      lifecycle = InMemoryLoginAccountAdministrationRepository(accounts, repo)
      service = sessionService(repo, accounts, IO.pure(instant))
      old <- createdSession(service, account)
      _ <- lifecycle.updateAndRevokeSessionsWhenDisabled(
        account.id,
        UpdateLoginAccountData(None, None, Some(false), None, instant.plusSeconds(1))
      )
      disabled <- service.create(account)
      _ <- lifecycle.updateAndRevokeSessionsWhenDisabled(
        account.id,
        UpdateLoginAccountData(None, None, Some(true), None, instant.plusSeconds(2))
      )
      stale <- service.create(account)
      revoked <- service.authenticate(Some(old.cookieValue))
      current <- accounts.find(account.id).map(_.getOrElse(fail("account missing")))
      fresh <- createdSession(service, current)
      authenticated <- service.authenticate(Some(fresh.cookieValue))
      stored <- repo.snapshot
    yield
      assertEquals(disabled.left.toOption.map(_.code), Some("FORBIDDEN"))
      assertEquals(stale.left.toOption.map(_.code), Some("FORBIDDEN"))
      assertEquals(revoked.left.toOption.map(_.code), Some("UNAUTHORIZED"))
      assertEquals(authenticated.map(_.account.accountId), Right(account.id))
      assertEquals(stored.sessions.size, 1)
  }

  private def stateCodec(now: IO[Instant]): OAuthStateCodec[IO] = OAuthStateCodec[IO](
    config.stateSigningKey.getOrElse("test-signing-key"),
    config.stateTtl,
    now,
  )

  private def sessionService(
      sessions: AppSessionsRepository[IO],
      accounts: InMemoryLoginAccountsRepository[IO],
      now: IO[Instant],
  ): SessionService[IO] = sessionService(
    sessions,
    accounts,
    now,
    SessionAccountLookup.fromRepositories(sessions, accounts),
  )

  private def sessionService(
      sessions: AppSessionsRepository[IO],
      accounts: InMemoryLoginAccountsRepository[IO],
      now: IO[Instant],
      sessionAccounts: SessionAccountLookup[IO],
  ): SessionService[IO] = SessionService[IO](
    sessions,
    config.sessionTtl,
    now,
    sessionAccounts,
    InMemoryLoginAccountAdministrationRepository(accounts, sessions)
  )

  private def createdSession(
      service: SessionService[IO],
      account: LoginAccount
  ): IO[CreatedSession] =
    service.create(account).map(_.fold(error => fail(s"session rejected: ${error.code}"), identity))

  test("LoginRateLimiter bounds unique keys without evicting an existing account's quota") {
    for
      nowRef <- IO.ref(instant)
      limiter <- LoginRateLimiter.create[IO](2, nowRef.get, maxKeys = 2)
      first <- limiter.allow("first")
      second <- limiter.allow("second")
      overflow <- limiter.allow("third")
      existing <- limiter.allow("first")
      exhausted <- limiter.allow("first")
      count <- limiter.bucketCount
      _ <- nowRef.set(instant.plusSeconds(60))
      nextWindow <- limiter.allow("third")
      nextCount <- limiter.bucketCount
    yield
      assertEquals(List(first, existing, exhausted), List(true, true, false))
      assert(second)
      assert(!overflow)
      assert(nextWindow)
      assertEquals(count, 2)
      assertEquals(nextCount, 1)
  }

  test("LoginRateLimiter does not reopen exhausted quotas when the wall clock moves backwards") {
    for
      nowRef <- IO.ref(instant)
      limiter <- LoginRateLimiter.create[IO](1, nowRef.get)
      first <- limiter.allow("client")
      _ <- nowRef.set(instant.minusSeconds(60))
      backwards <- limiter.allow("client")
      _ <- nowRef.set(instant.plusSeconds(60))
      later <- limiter.allow("client")
    yield
      assert(first && later)
      assert(!backwards)
  }

  private def assertProviderFailure(
      result: Either[OAuthLoginFailure, OAuthLoginCompletion],
      detail: String,
  )(using munit.Location): Unit = result match
    case Left(OAuthLoginFailure.ProviderError(error: AppError.DependencyFailed)) =>
      assert(error.detail.contains(detail))
    case other => fail(s"expected provider dependency failure, got $other")

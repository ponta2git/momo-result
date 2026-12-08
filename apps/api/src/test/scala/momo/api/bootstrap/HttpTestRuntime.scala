package momo.api.bootstrap

import cats.effect.std.SecureRandom
import cats.effect.{Async, Clock, Resource}
import cats.syntax.all.*
import org.typelevel.log4cats.LoggerFactory
import org.typelevel.log4cats.slf4j.Slf4jFactory

import momo.api.adapters.discord.JavaDiscordOAuthClient
import momo.api.adapters.inmemory.*
import momo.api.adapters.storage.local.LocalSourceImageObjectStorage
import momo.api.auth.{DiscordOAuthClient, InMemoryOAuthStateReplayGuard, MemberRoster}
import momo.api.config.AppConfig
import momo.api.domain.{LoginAccount, Member}
import momo.api.errors.AppError
import momo.api.ports.storage.{
  ImageDiskUsage,
  ImageOrphanCleaner,
  ImageStorage,
  ImageStorageCapacityInspector
}
import momo.api.repositories.{MatchNotesRepository, SessionAccountLookup}
import momo.api.testing.TestImageStorage
import momo.api.usecases.images.ImageStorageAdmission
import momo.api.usecases.ocr.OcrAdmissionGuard

/** Lightweight HTTP/application fixture. Persistence behavior belongs to PostgreSQL tests. */
private[api] object HttpTestRuntime:
  def wiredWithHandles[F[_]: Async](config: AppConfig): Resource[F, ApiApp.WiredRuntime[F]] =
    wiredWithHandles(config, Async[F].pure(Option.empty[AppError]))

  def wiredWithHandles[F[_]: Async](
      config: AppConfig,
      imageSaveFailure: F[Option[AppError]],
  ): Resource[F, ApiApp.WiredRuntime[F]] =
    Resource.eval(SecureRandom.javaSecuritySecureRandom[F]).flatMap { case given SecureRandom[F] =>
      JavaDiscordOAuthClient.resource[F](JavaDiscordOAuthClient.Config(
        clientId = config.auth.discordClientId.getOrElse(""),
        clientSecret = config.auth.discordClientSecret.getOrElse(""),
        redirectUri = config.auth.discordRedirectUri.getOrElse(""),
        scope = config.auth.discordScope,
      )).flatMap(client => resource(config, client, imageSaveFailure))
    }

  private def resource[F[_]: Async: SecureRandom](
      config: AppConfig,
      oauthClient: DiscordOAuthClient[F],
      imageSaveFailure: F[Option[AppError]],
  ): Resource[F, ApiApp.WiredRuntime[F]] =
    given LoggerFactory[F] = Slf4jFactory.create[F]
    for
      infrastructure <- RuntimeInfrastructure.resource[F](config, Clock[F].realTimeInstant)
      imageStore <- Resource.eval(TestImageStorage.create[F](imageSaveFailure))
      repositories <- Resource.eval(createRepositories(config, imageStore))
      oauthStateReplayGuard <-
        Resource.eval(InMemoryOAuthStateReplayGuard.create[F](Clock[F].realTimeInstant))
      _ <- RuntimeMaintenance.resource(
        config = config,
        imageOrphanCleaner = new ImageOrphanCleaner[F]:
          def runOnce: F[Int] = Async[F].pure(0)
        ,
        appSessions = repositories.appSessions,
        idempotency = repositories.idempotency,
        oauthStateCleanup = Async[F].pure(0),
        now = Clock[F].realTimeInstant,
      )
      disk = LocalSourceImageObjectStorage[F](config.imageTmpDir)
      runtime <- Resource.eval(UseCaseWiring.assemble(
        config = config,
        storage = UseCaseWiring.RuntimeStorage(
          imageStorage = imageStore,
          imageStorageAdmission = ImageStorageAdmission.capacityOnly(
            new ImageStorageCapacityInspector[F]:
              def diskUsage: F[Option[ImageDiskUsage]] =
                disk.diskUsage
            ,
            UseCaseWiring.imageStorageAdmissionConfig(config.resourceLimits).capacity,
          ),
        ),
        repositories = repositories,
        services = UseCaseWiring.RuntimeServices(
          healthDetails = RuntimeHealthDetails.build[F](None, None),
          ocrAdmissionGuard = OcrAdmissionGuard.allowAll[F],
          oauthClient = oauthClient,
          loginRateLimiter = infrastructure.loginRateLimiter,
          oauthStateReplayGuard = oauthStateReplayGuard,
          rateLimiters = infrastructure.rateLimiters,
        ),
      ))
    yield runtime

  private def createRepositories[F[_]: Async](
      config: AppConfig,
      imageStore: ImageStorage[F],
  ): F[UseCaseWiring.RuntimeRepositories[F]] =
    for
      matchDrafts <- InMemoryMatchDraftsRepository.create[F]
      jobs <- InMemoryOcrJobsRepository.create[F](Some(matchDrafts))
      matchDraftCancellation =
        InMemoryMatchDraftCancellationRepository[F](matchDrafts, jobs)
      drafts <- InMemoryOcrDraftsRepository.create[F]
      heldEvents <- InMemoryHeldEventsRepository.create[F]
      matchesBase <- InMemoryMatchesRepository.create[F]
      matches = InMemoryMatchesRepository
        .withConfirmedDraftCleanup[F](matchesBase, matchDrafts)
      matchNotes: MatchNotesRepository[F] = matchesBase
      matchConfirmation = InMemoryMatchConfirmationRepository[F](
        matches,
        matchesBase.create,
        matchDrafts,
      )
      heldEventDeletion =
        InMemoryHeldEventDeletionRepository[F](heldEvents, matches, matchDrafts)
      appSessions <- InMemoryAppSessionsRepository.create[F]
      devIdentities <- MemberRoster.devIdentities(config.devMemberIds)
        .leftMap(new IllegalArgumentException(_)).liftTo[F]
      members <- InMemoryMembersRepository.create[F](devIdentities.map(identity =>
        Member(
          identity.memberId,
          identity.userId,
          identity.displayName,
          java.time.Instant.EPOCH,
        )
      ))
      loginAccounts <- InMemoryLoginAccountsRepository
        .create[F](devIdentities.map { identity =>
          LoginAccount(
            identity.accountId,
            identity.userId,
            identity.displayName,
            Some(identity.memberId),
            loginEnabled = true,
            role = identity.role,
            createdAt = java.time.Instant.EPOCH,
            updatedAt = java.time.Instant.EPOCH,
          )
        })
      sessionAccounts = SessionAccountLookup.fromRepositories[F](appSessions, loginAccounts)
      loginAccountAdministration =
        InMemoryLoginAccountAdministrationRepository[F](loginAccounts, appSessions)
      mapMasters <- InMemoryMapMastersRepository.createWithDeleteGuard[F](mapMasterId =>
        InMemoryMasterDeleteGuards.ensureMapMasterCanDelete(mapMasterId, matches, matchDrafts)
      )
      seasonMasters <- InMemorySeasonMastersRepository.createWithDeleteGuard[F](seasonMasterId =>
        InMemoryMasterDeleteGuards.ensureSeasonMasterCanDelete(
          seasonMasterId,
          matches,
          matchDrafts
        )
      )
      gameTitles <- InMemoryGameTitlesRepository.createWithDeleteGuard[F](gameTitleId =>
        InMemoryMasterDeleteGuards.ensureGameTitleCanDelete(
          gameTitleId,
          mapMasters,
          seasonMasters,
          matches,
          matchDrafts,
        )
      )
      incidentMasters <- InMemoryIncidentMastersRepository.create[F]
      memberAliases <- InMemoryMemberAliasesRepository.create[F]
      idempotency <- InMemoryIdempotencyRepository.create[F]
      metadata = InMemoryMatchMetadata[F](heldEvents, gameTitles, seasonMasters, mapMasters)
      matchList = InMemoryMatchListReadModel[F](matches, matchDrafts, metadata)
      notificationSettings <- InMemoryNotificationSettingsRepository.create[F]
      ocrSubmissions <- InMemoryOcrSubmissionsRepository.create[F](matchDrafts)
      ocrJobCreationStore = InMemoryOcrJobCreationStore[F](
        drafts,
        drafts.create,
        jobs,
        jobs.createWithInput,
        matchDrafts,
        jobs.existsActiveByDraft,
        ocrSubmissions,
        Clock[F].realTimeInstant,
      )
    yield UseCaseWiring.RuntimeRepositories(
      ocrJobCreationStore = ocrJobCreationStore,
      ocrSubmissions = ocrSubmissions,
      jobs = jobs,
      drafts = drafts,
      heldEvents = heldEvents,
      heldEventList = InMemoryHeldEventListReadModel[F](
        heldEvents,
        matches,
        matchDrafts,
        gameTitles,
        seasonMasters,
      ),
      heldEventDetails =
        InMemoryHeldEventDetailReadModel[F](heldEvents, matches, matchList, metadata),
      heldEventDeletion = heldEventDeletion,
      matches = matches,
      matchDetails = InMemoryMatchDetailReadModel[F](matches, loginAccounts, metadata),
      matchNotes = matchNotes,
      // MatchExportHttpSpec exercises downloads of saved rows against PostgreSQL.
      matchExports = _ => Async[F].pure(Nil),
      matchDrafts = matchDrafts,
      matchDraftReviews = InMemoryMatchDraftReviewReadModel[F](matchDrafts, drafts, imageStore),
      matchDraftCancellation = matchDraftCancellation,
      matchList = matchList,
      seriesAnalysis = UnsupportedAnalysisRepositories.analysis[F],
      achievements = UnsupportedAnalysisRepositories.achievements[F],
      seriesPlayerRadar = UnsupportedAnalysisRepositories.radar[F],
      matchConfirmation = matchConfirmation,
      appSessions = appSessions,
      sessionAccounts = sessionAccounts,
      sessionCreation = loginAccountAdministration,
      members = members,
      loginAccounts = loginAccounts,
      loginAccountAdministration = loginAccountAdministration,
      notificationSettings = notificationSettings,
      gameTitles = gameTitles,
      mapMasters = mapMasters,
      seasonMasters = seasonMasters,
      incidentMasters = incidentMasters,
      memberAliases = memberAliases,
      idempotency = idempotency,
    )

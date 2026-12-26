package momo.api.integration

import java.nio.file.{Files, Path, Paths}
import java.sql.DriverManager

import scala.jdk.CollectionConverters.*

import cats.effect.{IO, Resource}
import cats.syntax.all.*
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName
import org.typelevel.doobie.*
import org.typelevel.doobie.hikari.HikariTransactor
import org.typelevel.doobie.implicits.*

import momo.api.config.DatabaseConfig
import momo.api.contracts.seriesanalysis.SeriesAnalysisArtifactContract
import momo.api.db.Database

/**
 * Helpers for integration tests that talk to an isolated Postgres Testcontainer migrated with the
 * momo-db drizzle SQL files selected by the shared pinned-migration resolver.
 *
 * The schema is owned by momo-db; tests must NOT issue DDL. Set `MOMO_DB_MIGRATIONS_DIR` when
 * an explicit migration snapshot is required instead of the pinned checkout.
 */
// scalafix:off DisableSyntax.throw
object IntegrationDb:

  private val PostgresImage = DockerImageName.parse("postgres:18-alpine")
  private val DatabaseName = "momo_result"
  private val Username = "momo_result"
  private val Password = "momo_result"
  private val CanonicalSchema = sys.env.get("MOMO_API_IDENTITY_SCHEMA").contains("canonical")
  private val LegacyLastMigration = "0083_"
  private val CanonicalSchemaBoundary = "0097_"
  private val StatementBreakpoint = raw"(?m)-->\s*statement-breakpoint\s*".r

  private final case class Settings(jdbcUrl: String, user: String, password: String)

  /**
   * One database per test JVM. IntegrationSuite borrows it through a test-local fixture
   * that runs cleanup before each test without restarting the shared container.
   */
  final class DbFixture(
      val transactor: HikariTransactor[IO],
      val migratedNotificationSettings: List[(String, Boolean, Long)],
      val databaseConfig: DatabaseConfig,
  ):
    def cleanup(): IO[Unit] = truncateAppTables(transactor)

  def acquire: IO[DbFixture] = IO.blocking(sharedFixture)

  // MUnit fixtures end at the suite boundary. This resource lives for the entire DB test JVM.
  // scalafix:off DisableSyntax.noUnsafeRunSync
  private lazy val sharedFixture: DbFixture =
    import cats.effect.unsafe.implicits.global

    val (fixture, release) = database.allocated.unsafeRunSync()
    val _ = sys.addShutdownHook(release.unsafeRunSync())
    fixture
  // scalafix:on DisableSyntax.noUnsafeRunSync

  private def database: Resource[IO, DbFixture] =
    for
      migrations <- Resource.eval(IO.blocking(selectedMigrations))
      container <- Resource.fromAutoCloseable(IO.blocking {
        new PostgreSQLContainer(PostgresImage).withDatabaseName(DatabaseName)
          .withUsername(Username).withPassword(Password)
      })
      config <- Resource.eval(IO.blocking {
        container.start()
        val settings = Settings(container.getJdbcUrl, container.getUsername, container.getPassword)
        migrate(settings, migrations)
        // Three connections cover a lock holder, waiter and independent observer.
        DatabaseConfig(settings.jdbcUrl, settings.user, settings.password, poolSize = 3)
      })
      transactor <- Database.transactor[IO](config)
      notifications <- Resource.eval(sql"""
        SELECT kind, enabled, generation FROM discord_notification_settings ORDER BY kind
      """.query[(String, Boolean, Long)].to[List].transact(transactor))
    yield new DbFixture(transactor, notifications, config)

  private def selectedMigrations: Seq[Path] =
    val available = migrationFiles(migrationsDirectory)
    val requiredBoundary = if CanonicalSchema then CanonicalSchemaBoundary else LegacyLastMigration
    if !available.exists(_.getFileName.toString.startsWith(requiredBoundary)) then
      sys.error(
        s"The pinned momo-db history does not contain the required $requiredBoundary schema boundary."
      )
    val migrations =
      if CanonicalSchema then available
      else available.filter(_.getFileName.toString.take(5) <= LegacyLastMigration)
    if migrations.isEmpty then sys.error("No momo-db migration SQL files found.")
    migrations

  private def migrate(settings: Settings, migrations: Seq[Path]): Unit =
    val connection = DriverManager.getConnection(settings.jdbcUrl, settings.user, settings.password)
    try
      connection.setAutoCommit(false)
      try
        migrations.foreach { path =>
          val sql = Files.readString(path)
          StatementBreakpoint.split(sql).iterator.map(_.trim).filter(_.nonEmpty).foreach {
            statementSql =>
              val statement = connection.createStatement()
              try statement.execute(statementSql)
              catch
                case error: Throwable => throw new RuntimeException(
                    s"Failed to apply momo-db migration ${path.getFileName}",
                    error,
                  )
              finally statement.close()
          }
        }
        connection.commit()
      catch
        case error: Throwable =>
          try connection.rollback()
          catch case rollbackError: Throwable => error.addSuppressed(rollbackError)
          throw error
    finally connection.close()

  private def migrationFiles(directory: Path): Seq[Path] =
    val stream = Files.list(directory)
    try stream.iterator().asScala
        .filter(path => path.getFileName.toString.matches("""\d{4}_.+\.sql""")).toSeq
        .sortBy(_.getFileName.toString)
    finally stream.close()

  private def migrationsDirectory: Path =
    val cwd = Paths.get(sys.props("user.dir")).toAbsolutePath.normalize()
    val resolver = Paths.get("scripts", "ci", "resolve-momo-db-migrations.sh")
    val root = Seq(cwd, cwd.resolve("../..").normalize())
      .find(path => Files.isRegularFile(path.resolve(resolver)))
      .getOrElse(throw new IllegalStateException("momo-db migration resolver was not found."))
    val process = new ProcessBuilder("bash", root.resolve(resolver).toString)
      .directory(cwd.toFile)
      .redirectError(ProcessBuilder.Redirect.INHERIT)
      .start()
    val output =
      val stream = process.getInputStream
      try new String(stream.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8)
          .stripSuffix("\n").stripSuffix("\r")
      finally stream.close()
    if process.waitFor() != 0 then
      throw new IllegalStateException(
        "momo-db migration path resolution failed; see resolver diagnostics."
      )
    val directory = Paths.get(output)
    if !directory.isAbsolute || !Files.isDirectory(directory) then
      throw new IllegalStateException(
        "momo-db migration resolver did not return an absolute directory."
      )
    directory

  /**
   * Wipe all app-owned tables so each test starts from a clean slate. Skips `members` (seeded by
   * momo-db migration `0009_seed_members.sql`), `momo_login_accounts` (seeded by migration
   * `0013_login_accounts.sql`), and `incident_masters` (seeded by migration). Order respects FK
   * dependencies; using TRUNCATE ... CASCADE keeps it terse.
   */
  private def truncateAppTables(transactor: Transactor[IO]): IO[Unit] =
    val achievements = if CanonicalSchema then sql"""
      TRUNCATE TABLE achievement_retired_manual_sources, achievement_retired_snapshots,
        achievement_claims, achievement_item_maps, achievement_items
      RESTART IDENTITY CASCADE
    """.update.run.void else ().pure[ConnectionIO]
    (achievements *> sql"""
      TRUNCATE TABLE
        discord_notifications,
        series_analysis_match_context_artifacts,
        series_analysis_drilldown_artifacts,
        series_analysis_scope_review_artifacts,
        series_analysis_scope_aggregate_artifacts,
        series_analysis_artifacts,
        series_analysis_job_attempts,
        series_analysis_job_requests,
        series_analysis_jobs,
        series_analysis_campaign_targets,
        series_analysis_campaigns,
        series_analysis_operation_requests,
        series_analysis_reader_capabilities,
        series_analysis_worker_capabilities,
        match_incidents,
        match_players,
        match_drafts,
        matches,
        ocr_submission_members,
        ocr_submissions,
        ocr_jobs,
        ocr_drafts,
        source_images,
        held_events,
        member_aliases,
        season_masters,
        map_masters,
        game_titles,
        idempotency_keys,
        oauth_state_consumptions,
        app_sessions
      RESTART IDENTITY CASCADE
    """.update.run.void *> sql"""
      UPDATE discord_notification_settings SET enabled = true, generation = 0
    """.update.run.void *> sql"""
      UPDATE series_analysis_release_state
      SET algorithm_version = 'series-analysis-v18',
          artifact_schema_version = ${SeriesAnalysisArtifactContract.ArtifactSchemaVersion},
          validation_contract_id = ${SeriesAnalysisArtifactContract.ValidationContractId},
          updated_at = clock_timestamp()
      WHERE singleton_key = 'current'
    """.update.run.void *> (
      if CanonicalSchema then sql"DELETE FROM idempotency_keys_legacy".update.run.void
      else ().pure[ConnectionIO]
    )).transact(transactor)
end IntegrationDb
// scalafix:on DisableSyntax.throw

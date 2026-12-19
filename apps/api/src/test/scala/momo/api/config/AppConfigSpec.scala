package momo.api.config

import cats.effect.IO
import cats.syntax.all.*
import ciris.ConfigException
import munit.CatsEffectSuite

import momo.api.adapters.discord.JavaDiscordOAuthClient

class AppConfigSpec extends CatsEffectSuite:
  private val prodEnv: Map[String, String] = Map(
    "APP_ENV" -> "prod",
    "WORKER_WAKE_TOKEN" -> ("w" * 32),
    "MOMO_CANONICAL_HOST" -> "example.com",
    "MOMO_ORIGIN_LOCK_TOKEN" -> "test-only-origin-credential-32-bytes",
    "DATABASE_URL" -> "postgres://u:p@db.example.com/momo?sslmode=verify-full",
    "DISCORD_CLIENT_ID" -> "client-id",
    "DISCORD_CLIENT_SECRET" -> "client-secret",
    "DISCORD_REDIRECT_URI" -> "https://example.com/api/auth/callback",
    "AUTH_STATE_SIGNING_KEY" -> "test-only-state-signing-key-32-bytes",
    "SOURCE_IMAGE_STORAGE_MODE" -> "r2",
    "SOURCE_IMAGE_R2_ENDPOINT" -> "https://example.invalid",
    "SOURCE_IMAGE_R2_BUCKET" -> "momo-test",
    "SOURCE_IMAGE_R2_ACCESS_KEY_ID" -> "test-access-key",
    "SOURCE_IMAGE_R2_SECRET_ACCESS_KEY" -> "test-secret-key",
  )

  private def load(env: Map[String, String]): IO[Either[Throwable, AppConfig]] = AppConfig
    .loadFromEnv[IO](env).attempt

  test(
    "standalone development and test skip request admission, production and attested readers require it"
  ) {
    for
      dev <- AppConfig.loadFromEnv[IO](Map("APP_ENV" -> "dev"))
      standaloneTest <- AppConfig.loadFromEnv[IO](Map("APP_ENV" -> "test"))
      attested <- AppConfig.loadFromEnv[IO](Map(
        "APP_ENV" -> "test",
        "MOMO_ANALYSIS_RELEASE_ATTESTATION" -> "enabled"
      ))
      production <- AppConfig.loadFromEnv[IO](prodEnv)
    yield
      assert(!dev.requiresAnalysisReaderAdmission)
      assert(!standaloneTest.requiresAnalysisReaderAdmission)
      assert(attested.analysisReleaseAttestation && attested.requiresAnalysisReaderAdmission)
      assert(production.requiresAnalysisReaderAdmission)
  }

  test("loadFromEnv rejects unsupported production DATABASE_URL schemes") {
    load(prodEnv + ("DATABASE_URL" -> "mysql://user:secret@db.example.com/mydb"))
      .map(result => assert(result.left.exists(_.getMessage.contains("DATABASE_URL must use"))))
  }

  List(
    "REQUEST_MAX_BYTES" -> "nope",
    "DB_POOL_SIZE" -> "0",
    "HTTP_PORT" -> "not-a-port",
    "HTTP_PORT" -> "0",
    "HTTP_PORT" -> "65536",
    "IMAGE_UPLOAD_STORAGE_MAX_USED_PERCENT" -> "101",
    "ANALYSIS_API_READ_TIMEOUT_MS" -> "0",
  ).foreach { (name, invalid) =>
    test(s"loadFromEnv rejects $name=$invalid instead of using a default"):
      interceptIO[ConfigException](AppConfig.loadFromEnv[IO](prodEnv.updated(name, invalid)))
  }

  test("loadFromEnv keeps production auth cookies secure by configuration") {
    load(prodEnv).map { result =>
      assertEquals(result.map(_.auth.useSecureCookies), Right(true))
      assertEquals(result.map(_.auth.sessionCookieName), Right("__Host-momo_result_session"))
      assertEquals(result.map(_.auth.stateCookieName), Right("__Host-momo_result_oauth_state"))
    }
  }

  test("loadFromEnv requires an explicit source image storage mode in production") {
    load(prodEnv - "SOURCE_IMAGE_STORAGE_MODE").map { result =>
      assert(result.left.exists(_.getMessage.contains("SOURCE_IMAGE_STORAGE_MODE")))
    }
  }

  test("loadFromEnv defaults source image storage to local outside production") {
    load(Map.empty).map(result =>
      assertEquals(result.map(_.sourceImageStorage), Right(SourceImageStorageConfig.Local))
    )
  }

  test("loadFromEnv parses bounded R2 settings without exposing credentials") {
    val secret = "credential-that-must-not-appear"
    val env = prodEnv ++ Map(
      "SOURCE_IMAGE_R2_SECRET_ACCESS_KEY" -> secret,
      "SOURCE_IMAGE_R2_REGION" -> "auto",
      "SOURCE_IMAGE_R2_OPERATION_TIMEOUT_MS" -> "9000",
      "SOURCE_IMAGE_R2_ATTEMPT_TIMEOUT_MS" -> "4000",
      "SOURCE_IMAGE_R2_MAXIMUM_ATTEMPTS" -> "2",
      "SOURCE_IMAGE_RECONCILIATION_STALE_SECONDS" -> "90",
      "SOURCE_IMAGE_FAILED_RETENTION_MINUTES" -> "120",
      "SOURCE_IMAGE_RECONCILIATION_BATCH_SIZE" -> "200",
    )

    load(env).map { result =>
      val storage = result.fold(error => fail(error.getMessage), _.sourceImageStorage)
      storage match
        case SourceImageStorageConfig.Local => fail("expected R2 storage")
        case SourceImageStorageConfig.R2(r2) =>
          assertEquals(r2.operationTimeout.toMillis, 9000L)
          assertEquals(r2.attemptTimeout.toMillis, 4000L)
          assertEquals(r2.maximumAttempts, 2)
          assertEquals(r2.staleStateAge.toSeconds, 90L)
          assertEquals(r2.failedRecordRetention.toMinutes, 120L)
          assertEquals(r2.reconciliationBatchSize, 200)
          assert(!storage.toString.contains(secret))
    }
  }

  test("configuration string representations redact credentials and infrastructure locations") {
    load(prodEnv).map { result =>
      val config = result.fold(error => fail(error.getMessage), identity)
      val rendered = List(
        config.toString,
        config.auth.toString,
        config.database.fold("")(_.toString),
        config.sourceImageStorage.toString,
        JavaDiscordOAuthClient.Config(
          config.auth.discordClientId.getOrElse(""),
          config.auth.discordClientSecret.getOrElse(""),
          config.auth.discordRedirectUri.getOrElse(""),
          config.auth.discordScope,
        ).toString,
      ).mkString("\n")

      List(
        "u:p",
        "db.example.com",
        "client-id",
        "client-secret",
        "https://example.com/api/auth/callback",
        "state-signing-key",
        "example.invalid",
        "momo-test",
        "test-access-key",
        "test-secret-key",
      ).foreach(secret => assert(!rendered.contains(secret), s"configuration exposed $secret"))
      assert(rendered.contains("[REDACTED]"))
    }
  }

  test("loadFromEnv rejects R2 retry and timeout settings outside the bounded envelope") {
    val invalid = List(
      Map("SOURCE_IMAGE_R2_MAXIMUM_ATTEMPTS" -> "3"),
      Map(
        "SOURCE_IMAGE_R2_OPERATION_TIMEOUT_MS" -> "1000",
        "SOURCE_IMAGE_R2_ATTEMPT_TIMEOUT_MS" -> "2000",
      ),
      Map("SOURCE_IMAGE_RECONCILIATION_BATCH_SIZE" -> "1001"),
    )

    invalid.traverse(overrides => load(prodEnv ++ overrides)).map(_.foreach(result =>
      assert(
        result.left.exists(_.getMessage == "R2 source image storage configuration is invalid."),
        s"expected unsafe R2 settings to fail: $result",
      )
    ))
  }

  test("loadFromEnv reads independent request admission limits") {
    load(prodEnv ++ Map(
      "MUTATION_ATTEMPT_RATE_LIMIT_PER_MINUTE" -> "180",
      "AUTH_SESSION_RATE_LIMIT_PER_MINUTE" -> "90",
    )).map { result =>
      assertEquals(result.map(_.resourceLimits.mutationAttemptRateLimitPerMinute), Right(180))
      assertEquals(result.map(_.resourceLimits.authSessionRateLimitPerMinute), Right(90))
      assertEquals(result.map(_.resourceLimits.mutationRateLimitPerMinute), Right(60))
    }
  }

  test("loadFromEnv reads the bounded series-analysis read timeout") {
    load(Map("ANALYSIS_API_READ_TIMEOUT_MS" -> "2500")).map { result =>
      assertEquals(result.map(_.seriesAnalysisRead.readTimeout.toMillis), Right(2500L))
    }
  }

  List(
    "ANALYSIS_API_MAX_ENCODED_BYTES" -> "16777217",
    "ANALYSIS_API_MAX_NESTING_DEPTH" -> "65",
    "ANALYSIS_API_MAX_JSON_NODES" -> "100001",
    "ANALYSIS_API_DECODE_CONCURRENCY" -> "3",
    "ANALYSIS_API_READ_TIMEOUT_MS" -> "30001",
  ).foreach { (name, value) =>
    test(s"loadFromEnv rejects $name above the reliability envelope"):
      load(Map(name -> value)).map { result =>
        assert(result.left.exists(_.getMessage.contains("reliability envelope")))
      }
  }

  test("default analysis reads bound chunk bytes, decode concurrency and JSON nodes") {
    val config = SeriesAnalysisReadConfig.defaults
    assertEquals(config.maxEncodedBytes, 8L * 1024L * 1024L)
    assertEquals(config.maxDecodedBytes, 8L * 1024L * 1024L)
    assertEquals(config.maxResponseBytes, 8L * 1024L * 1024L)
    assertEquals(config.decodeConcurrency, 2)
    // Dense small chunks can contain more values while an 8 MiB chunk keeps the shared budget.
    assertEquals(config.admittedJsonNodeLimit(3L * 1024 * 1024), 100000)
    assertEquals(config.admittedJsonNodeLimit(8L * 1024 * 1024), 32768)
  }

  test("loadFromEnv reads image upload storage limits") {
    load(
      prodEnv ++ Map(
        "IMAGE_UPLOAD_UNREFERENCED_COUNT_LIMIT" -> "12",
        "IMAGE_UPLOAD_UNREFERENCED_BYTES_LIMIT" -> "33554432",
        "IMAGE_UPLOAD_STORAGE_MIN_FREE_BYTES" -> "134217728",
        "IMAGE_UPLOAD_STORAGE_MAX_USED_PERCENT" -> "85",
        "IMAGE_ORPHAN_OLDER_THAN_MINUTES" -> "15",
        "IMAGE_ORPHAN_REAPER_INTERVAL_MINUTES" -> "5",
      )
    ).map { result =>
      assertEquals(result.map(_.resourceLimits.imageUploadUnreferencedCountLimit), Right(12))
      assertEquals(result.map(_.resourceLimits.imageUploadUnreferencedBytesLimit), Right(33554432L))
      assertEquals(result.map(_.resourceLimits.imageUploadStorageMinFreeBytes), Right(134217728L))
      assertEquals(result.map(_.resourceLimits.imageUploadStorageMaxUsedPercent), Right(85))
      assertEquals(result.map(_.resourceLimits.imageOrphanOlderThan.toMinutes), Right(15L))
      assertEquals(result.map(_.resourceLimits.imageOrphanReaperInterval.toMinutes), Right(5L))
    }
  }

  test("loadFromEnv reads export, read, mutation, and source image download limits") {
    load(
      prodEnv ++ Map(
        "EXPORT_RATE_LIMIT_PER_MINUTE" -> "0",
        "EXPORT_ALL_RATE_LIMIT_PER_MINUTE" -> "4",
        "EXPORT_MAX_ROWS" -> "12000",
        "EXPORT_MAX_BYTES" -> "8388608",
        "SOURCE_IMAGE_DOWNLOAD_RATE_LIMIT_PER_MINUTE" -> "90",
        "READ_API_RATE_LIMIT_PER_MINUTE" -> "150",
        "MUTATION_RATE_LIMIT_PER_MINUTE" -> "70",
        "IDEMPOTENCY_ACTIVE_KEY_LIMIT_PER_ACCOUNT" -> "300",
        "SOURCE_IMAGE_ARCHIVE_MAX_BYTES" -> "12582912",
      )
    ).map { result =>
      assertEquals(result.map(_.resourceLimits.exportRateLimitPerMinute), Right(0))
      assertEquals(result.map(_.resourceLimits.exportAllRateLimitPerMinute), Right(4))
      assertEquals(result.map(_.resourceLimits.exportMaxRows), Right(12000))
      assertEquals(result.map(_.resourceLimits.exportMaxBytes), Right(8388608L))
      assertEquals(result.map(_.resourceLimits.sourceImageDownloadRateLimitPerMinute), Right(90))
      assertEquals(result.map(_.resourceLimits.readApiRateLimitPerMinute), Right(150))
      assertEquals(result.map(_.resourceLimits.mutationRateLimitPerMinute), Right(70))
      assertEquals(result.map(_.resourceLimits.idempotencyActiveKeyLimitPerAccount), Right(300))
      assertEquals(result.map(_.resourceLimits.sourceImageArchiveMaxBytes), Right(12582912L))
    }
  }

  test("loadFromEnv reads OCR admission limits") {
    load(
      prodEnv ++ Map(
        "OCR_JOB_CREATE_RATE_LIMIT_PER_MINUTE" -> "8",
        "OCR_JOB_CREATE_GLOBAL_RATE_LIMIT_PER_MINUTE" -> "16",
        "OCR_ACTIVE_JOB_LIMIT" -> "9",
        "OCR_JOB_OLDEST_READY_MAX_DELAY_SECONDS" -> "900",
      )
    ).map { result =>
      assertEquals(result.map(_.resourceLimits.ocrJobCreateRateLimitPerMinute), Right(8))
      assertEquals(result.map(_.resourceLimits.ocrJobCreateGlobalRateLimitPerMinute), Right(16))
      assertEquals(result.map(_.resourceLimits.ocrActiveJobLimit), Right(9))
      assertEquals(result.map(_.resourceLimits.ocrJobOldestReadyMaxDelay.toSeconds), Right(900L))
    }
  }

  test("loadFromEnv rejects insecure production auth cookies") {
    load(prodEnv + ("AUTH_COOKIE_SECURE" -> "false")).map { result =>
      assert(result.left.exists(_.getMessage.contains("AUTH_COOKIE_SECURE must be true")))
    }
  }

  test("loadFromEnv rejects production __Host cookie prefix drift") {
    load(prodEnv + ("SESSION_COOKIE_NAME" -> "momo_result_session")).map { result =>
      assert(result.left.exists(_.getMessage.contains("must use the __Host- prefix")))
    }
  }

  List(
    "absolute" -> "https://evil.example/",
    "scheme-relative" -> "//evil.example/",
    "backslash-relative" -> "/\\evil.example/",
    "control character" -> "/safe\u0000unsafe",
  ).foreach { (label, path) =>
    test(s"loadFromEnv rejects $label OAuth callback redirect paths"):
      load(prodEnv.updated("AUTH_CALLBACK_REDIRECT_PATH", path)).map { result =>
        assert(result.left.exists(_.getMessage.contains("AUTH_CALLBACK_REDIRECT_PATH")))
      }
  }

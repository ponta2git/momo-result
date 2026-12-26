import java.nio.file.{Files, Paths}

scalaVersion := "3.9.0"
semanticdbEnabled := true
evictionErrorLevel := Level.Error
// SLF4J keeps its client API binary compatible across 1.x and 2.x; Logback supplies the 2.x provider.
// https://www.slf4j.org/faq.html#compatibility
libraryDependencySchemes += "org.slf4j" % "slf4j-api" % VersionScheme.Always

addCommandAlias("apiFormat", "scalafmtAll")
addCommandAlias("apiFormatCheck", "scalafmtCheckAll")
addCommandAlias("apiLint", "scalafixAll --check")
addCommandAlias("apiQuality", "apiFormatCheck; apiLint; apiOpenApiCheck")
addCommandAlias("apiCheck", "apiQuality; testFull")
addCommandAlias("apiFullCheck", "apiCheck; apiDbQuality")
// sbt 2's `test` is incremental/cached; CI and coverage need each test's actual execution.
addCommandAlias("apiCoverageTest", "coverage; clean; testFull")
addCommandAlias("apiCoverage", "apiCoverageTest; coverageReport; coverageOff")
addCommandAlias("apiR2Quality", "R2Test / testFull")
addCommandAlias("apiDbQuality", "DbTest / testFull; CanonicalDbTest / testFull")
addCommandAlias("apiLegacyDbQuality", "DbTest / testFull")
addCommandAlias("apiCanonicalDbQuality", "CanonicalDbTest / testFull")

lazy val apiOpenApi = taskKey[File]("Generate OpenAPI from Tapir endpoint definitions")
lazy val apiOpenApiCheck = taskKey[Unit]("Check that openapi.yaml matches generated Tapir output")
lazy val OpenApi = config("openapi").hide.extend(Compile)
// System E2E session fixture: production classes plus one entry point, without test frameworks.
// The runtime image supplies the main classes and libraries; only this config's JAR is shipped.
lazy val E2eFixture = config("e2eFixture").hide.extend(Compile)
lazy val DbTest = config("dbTest").hide.extend(Test)
lazy val CanonicalDbTest = config("canonicalDbTest").hide.extend(Test)
lazy val R2Test = config("r2Test").hide.extend(Test)

// Reuse the compiled suite while isolating runner settings. Command aliases using `set Test / ...`
// used to leak service tags and DB serialization into every later test command in the session.
def serviceTestSettings(tag: String): Seq[Def.Setting[?]] = Defaults.testSettings ++ Seq(
  fullClasspath := (Test / fullClasspath).value,
  definedTests := (Test / definedTests).value,
  testOptions := Seq(Tests.Argument(TestFrameworks.MUnit, s"--include-tags=$tag")),
  fork := true,
  envVars := (Test / envVars).value,
  parallelExecution := true,
)

lazy val nettyVersion = "4.2.22.Final"
lazy val http4sVersion = "0.23.39"
lazy val http4sPatchedVersion =
  settingKey[Either[String, String]]("Pinned http4s fork version, or why it is unavailable")
lazy val http4sPatchCheck =
  taskKey[Unit]("Fail before dependency resolution when the pinned http4s fork is unavailable")
// The API's HTTP/2 behavior and tests depend on the fork pinned by `.http4s-ref`; never fall back
// to upstream silently. CI and the Dockerfile pass the version; local builds read the record that
// scripts/ci/build-http4s-patch.sh writes next to its ~/.ivy2/local publication.
def resolveHttp4sPatchedVersion(repoRoot: File): Either[String, String] = {
  def read(file: File): Option[String] =
    if (file.isFile) Some(IO.read(file).trim).filter(_.nonEmpty) else None
  val patchDir = repoRoot / "_deps" / "http4s-patch"
  val setup = "Run scripts/ci/build-http4s-patch.sh from the repository root (or set " +
    "MOMO_HTTP4S_PATCHED_VERSION to the published fork version), then restart sbt " +
    "(`sbt --server --batch shutdown`)."
  sys.props
    .get("momo.http4s.patched.version")
    .orElse(sys.env.get("MOMO_HTTP4S_PATCHED_VERSION"))
    .filter(_.nonEmpty) match {
    case Some(version) => Right(version)
    case None =>
      val ref = read(repoRoot / ".http4s-ref")
      (ref, read(patchDir / "source-sha.txt"), read(patchDir / "version.txt")) match {
        case (Some(pinned), Some(built), Some(version)) if pinned == built => Right(version)
        case (Some(pinned), Some(built), _) =>
          Left(s"_deps/http4s-patch was built from $built, but .http4s-ref pins $pinned. $setup")
        case _ => Left(s"The pinned http4s fork from .http4s-ref is not prepared. $setup")
      }
  }
}
// Keep the reviewed http4s release and fork together even when integrations upgrade transitively.
def http4sOverrides(emberVersion: String) = Seq(
  "org.http4s" %% "http4s-core" % emberVersion,
  "org.http4s" %% "http4s-server" % emberVersion,
  "org.http4s" %% "http4s-ember-core" % emberVersion,
  "org.http4s" %% "http4s-ember-server" % emberVersion,
  "org.http4s" %% "http4s-circe" % http4sVersion,
  "org.http4s" %% "http4s-jawn" % http4sVersion,
)
lazy val isMacOs =
  sys.props.getOrElse("os.name", "").toLowerCase(java.util.Locale.ROOT).contains("mac")

lazy val macOsNettyDnsResolver: Seq[ModuleID] = {
  val osArch = sys.props.getOrElse("os.arch", "").toLowerCase(java.util.Locale.ROOT)
  if (!isMacOs) Seq.empty
  else {
    val classifier = osArch match {
      case "aarch64" | "arm64" => "osx-aarch_64"
      case "amd64" | "x86_64" => "osx-x86_64"
      case unsupported =>
        sys.error(s"Unsupported macOS architecture for Netty DNS resolver: $unsupported")
    }
    Seq(
      ("io.netty" % "netty-resolver-dns-native-macos" % nettyVersion % Runtime)
        .classifier(classifier)
    )
  }
}

// Scalac options shared by Compile and Test.
//
// Goal: catch as many bugs as possible at compile time, and force AI-generated
// code to be precise. Each flag is paired with a short rationale.
lazy val sharedScalacOptions = Seq(
  "-release:25", // match the JDK API and bytecode used by the production runtime
  "-deprecation", // do not silently use deprecated API
  "-encoding",
  "UTF-8",
  "-explain", // verbose error messages help AI/humans debug type errors
  "-feature", // require explicit imports for advanced features
  "-unchecked", // surface unsafe pattern matches and erasures
  "-Wunused:all", // unused imports/vals/params/locals/privates
  "-Wvalue-discard", // accidental discard of a non-Unit value is an error
  "-Wnonunit-statement", // expressions that compute a non-Unit value cannot be statements
  "-Wimplausible-patterns", // unreachable case branches (Scala 3.4+)
  "-Wsafe-init", // detect bad object initialization order
  "-Xverify-signatures", // ensure ASM-emitted signatures match Scala types
  "-Werror", // promote all warnings above to errors
  "-language:strictEquality", // forbid `==` between unrelated types (CanEqual required)
)

lazy val root = (project in file("."))
  .configs(OpenApi, E2eFixture, DbTest, CanonicalDbTest, R2Test)
  .enablePlugins(JavaAppPackaging)
  .settings(
    inConfig(OpenApi)(Defaults.compileSettings),
    inConfig(OpenApi)(sbt.plugins.SemanticdbPlugin.configurationSettings),
    org.scalafmt.sbt.ScalafmtPlugin.scalafmtConfigSettings(OpenApi),
    scalafixConfigSettings(OpenApi),
    inConfig(E2eFixture)(Defaults.compileSettings),
    inConfig(E2eFixture)(sbt.plugins.SemanticdbPlugin.configurationSettings),
    org.scalafmt.sbt.ScalafmtPlugin.scalafmtConfigSettings(E2eFixture),
    scalafixConfigSettings(E2eFixture),
    E2eFixture / sourceDirectory := sourceDirectory.value / "e2e-fixture",
    inConfig(DbTest)(serviceTestSettings("DbIntegration")),
    inConfig(CanonicalDbTest)(serviceTestSettings("CanonicalDbIntegration")),
    inConfig(R2Test)(serviceTestSettings("R2Integration")),
    // These suites share one migrated database and truncate app tables before each case.
    // Serialize only the DB configuration; R2 object keys are test-owned.
    DbTest / parallelExecution := false,
    CanonicalDbTest / parallelExecution := false,
    DbTest / envVars += "MOMO_API_IDENTITY_SCHEMA" -> "legacy",
    CanonicalDbTest / envVars += "MOMO_API_IDENTITY_SCHEMA" -> "canonical",
    OpenApi / compile := Def.uncached((OpenApi / compile).dependsOn(Compile / compile).value),
    E2eFixture / compile := Def.uncached((E2eFixture / compile).dependsOn(Compile / compile).value),
    name := "momo-result-api",
    organization := "momo",
    http4sPatchedVersion := resolveHttp4sPatchedVersion(baseDirectory.value / ".." / ".."),
    http4sPatchCheck := Def.uncached {
      http4sPatchedVersion.value.swap.foreach(message => throw new MessageOnlyException(message))
    },
    update := Def.uncached(update.dependsOn(http4sPatchCheck).value),
    scalacOptions ++= sharedScalacOptions,
    Compile / scalacOptions ++= {
      // Scala 3.9 skips oversized schema initializers to avoid the JVM's 64 KiB method limit.
      // Keep that coverage limitation visible without relaxing warnings for application code.
      // https://github.com/scala/scala3/blob/3.9.0/compiler/src/dotty/tools/dotc/transform/InstrumentCoverage.scala
      if (coverageEnabled.value) Seq(
        "-Wconf:msg=^Skipping coverage instrumentation for large value initializer .*" +
          "&src=.*[\\\\/]momo[\\\\/]api[\\\\/]endpoints[\\\\/].*:i"
      )
      else Seq.empty
    },
    // Keep the REPL usable without -Werror firing on incomplete snippets.
    Compile / console / scalacOptions ~= {
      _.filterNot(_ == "-Werror")
    },
    Test / console / scalacOptions ~= {
      _.filterNot(_ == "-Werror")
    },
    Compile / doc / sources := Seq.empty,
    Compile / packageDoc / publishArtifact := false,
    Compile / mainClass := Some("momo.api.Main"),
    Compile / resourceGenerators += Def.task {
      Def.uncached {
        val schemaNames = Seq(
          "series-analysis-aggregate-v8.schema.json",
          "series-player-radar-basis-v1.schema.json",
          "series-player-radar-evaluation-v1.schema.json",
          "series-player-radar-candidate-v1.schema.json",
          "series-player-radar-monitoring-v1.schema.json",
          "series-player-radar-achievements-v1.schema.json",
          "series-analysis-drilldown-v4.schema.json",
          "series-analysis-match-context-v1.schema.json",
          "series-analysis-outlook-summary-v1.schema.json",
          "series-analysis-outlook-reference-v1.schema.json",
          "series-analysis-achievements-v2.schema.json",
          "series-analysis-publication-contract-v2.json",
          "series-analysis-review-v4.schema.json",
        )
        val sourceDirectory = baseDirectory.value / ".." / ".." / "docs" / "schemas"
        val outputDirectory = (Compile / resourceManaged).value / "momo" / "api" /
          "series-analysis-schemas"
        IO.createDirectory(outputDirectory)
        schemaNames.sorted.map { schemaName =>
          val source = sourceDirectory / schemaName
          val output = outputDirectory / schemaName
          if (!source.isFile) {
            sys.error(s"Series analysis resource schema is missing: ${source.getAbsolutePath}")
          }
          if (!output.isFile || Files.mismatch(source.toPath, output.toPath) != -1L) {
            IO.copyFile(source, output)
          }
          output
        }
      }
    }.taskValue,
    Compile / run / fork := true,
    Compile / run / javaOptions ++=
      Seq("-Dcats.effect.warnOnNonMainThreadDetected=false") ++
        (if (isMacOs) Seq("--enable-native-access=ALL-UNNAMED") else Seq.empty),
    Test / testOptions += Tests.Argument(
      TestFrameworks.MUnit,
      "--exclude-tags=DbIntegration,CanonicalDbIntegration,R2Integration",
    ),
    Test / parallelExecution := true,
    // Scoverage retains open measurement writers; isolate them from earlier runs in the sbt JVM.
    Test / fork := coverageEnabled.value,
    Test / envVars ++= {
      sys.env.get("DOCKER_HOST").fold {
        val dockerDesktopSocket = Paths.get(sys.props("user.home"), ".docker", "run", "docker.sock")
        if (Files.exists(dockerDesktopSocket)) {
          Map("DOCKER_HOST" -> s"unix://$dockerDesktopSocket")
        } else Map.empty[String, String]
      }(dockerHost => Map("DOCKER_HOST" -> dockerHost))
    },
    coverageFailOnMinimum := false,
    // sbt 2 restores instrumented classes without the compiler's scoverage metadata side files.
    // Use a fresh per-session cache so apiCoverage rebuilds that metadata after clean.
    // An empty store list falls back to sbt's on-disk boot cache; coverageOff restores normal stores.
    cacheStores := {
      if (coverageEnabled.value) Seq(new sbt.util.InMemoryActionCacheStore)
      else cacheStores.value
    },
    coverageExcludedPackages := "momo\\.api\\.Main",
    coverageExcludedFiles := ".*/momo/api/adapters/postgres/.*",
    libraryDependencies ++= {
      val catsEffectVersion = "3.7.1"
      val apiSpecVersion = "0.12.1"
      val awsSdkVersion = "2.60.4"
      val circeVersion = "0.14.17"
      val cirisVersion = "3.15.2"
      val doobieVersion = "1.0.0-RC14"
      val ironVersion = "3.4.1"
      val logbackVersion = "1.6.8"
      val logstashEncoderVersion = "9.0"
      val jsonSchemaValidatorVersion = "3.0.9"
      val log4catsVersion = "2.8.0"
      val munitCatsEffectVersion = "2.2.1"
      val munitVersion = "1.3.6"
      val tapirVersion = "1.14.3"
      val testcontainersVersion = "2.0.5"

      Seq(
        "org.typelevel" %% "cats-effect" % catsEffectVersion,
        ("software.amazon.awssdk" % "s3" % awsSdkVersion)
          .exclude("software.amazon.awssdk" % "netty-nio-client"),
        "software.amazon.awssdk" % "apache5-client" % awsSdkVersion,
        "is.cir" %% "ciris" % cirisVersion,
        "org.typelevel" %% "log4cats-slf4j" % log4catsVersion,
        "org.http4s" %% "http4s-ember-server" %
          http4sPatchedVersion.value.getOrElse(http4sVersion),
        "org.http4s" %% "http4s-circe" % http4sVersion,
        "com.softwaremill.sttp.tapir" %% "tapir-core" % tapirVersion,
        "com.softwaremill.sttp.tapir" %% "tapir-json-circe" % tapirVersion,
        "com.softwaremill.sttp.tapir" %% "tapir-http4s-server" % tapirVersion,
        "com.softwaremill.sttp.tapir" %% "tapir-openapi-docs" % tapirVersion % OpenApi,
        "com.softwaremill.sttp.apispec" %% "openapi-circe" % apiSpecVersion % OpenApi,
        "io.circe" %% "circe-core" % circeVersion,
        "io.circe" %% "circe-jawn" % circeVersion,
        "io.circe" %% "circe-parser" % circeVersion,
        "io.github.iltotore" %% "iron" % ironVersion,
        "io.github.iltotore" %% "iron-ciris" % ironVersion,
        "org.typelevel" %% "doobie-core" % doobieVersion,
        "org.typelevel" %% "doobie-postgres" % doobieVersion,
        "org.typelevel" %% "doobie-postgres-circe" % doobieVersion,
        "org.typelevel" %% "doobie-hikari" % doobieVersion,
        "ch.qos.logback" % "logback-classic" % logbackVersion,
        "net.logstash.logback" % "logstash-logback-encoder" % logstashEncoderVersion,
        "com.networknt" % "json-schema-validator" % jsonSchemaValidatorVersion,
        "org.scalameta" %% "munit" % munitVersion % Test,
        "org.testcontainers" % "testcontainers-postgresql" % testcontainersVersion % Test,
        "org.testcontainers" % "testcontainers" % testcontainersVersion % Test,
        "org.typelevel" %% "cats-effect-testkit" % catsEffectVersion % Test,
        "org.typelevel" %% "munit-cats-effect" % munitCatsEffectVersion % Test
      ) ++ macOsNettyDnsResolver
    },
    dependencyOverrides ++= {
      val jacksonVersion = "3.3.1"

      Seq(
        "io.netty" % "netty-buffer" % nettyVersion,
        "io.netty" % "netty-codec-dns" % nettyVersion,
        "io.netty" % "netty-common" % nettyVersion,
        "io.netty" % "netty-handler" % nettyVersion,
        "io.netty" % "netty-resolver" % nettyVersion,
        "io.netty" % "netty-resolver-dns" % nettyVersion,
        "io.netty" % "netty-transport" % nettyVersion,
        "io.netty" % "netty-transport-native-unix-common" % nettyVersion,
        "org.postgresql" % "postgresql" % "42.7.15",
        "tools.jackson.core" % "jackson-core" % jacksonVersion,
        "tools.jackson.core" % "jackson-databind" % jacksonVersion,
        "tools.jackson.dataformat" % "jackson-dataformat-yaml" % jacksonVersion,
      ) ++ http4sOverrides(http4sPatchedVersion.value.getOrElse(http4sVersion))
    },
    apiOpenApi := Def.uncached {
      val converter = fileConverter.value
      val output = baseDirectory.value / "openapi.yaml"
      val result = (OpenApi / runner).value.run(
        "momo.api.openapi.OpenApiMain",
        (OpenApi / fullClasspath).value.map(entry => converter.toPath(entry.data)),
        Seq(output.getAbsolutePath),
        streams.value.log
      )
      result.failed.foreach(error => throw error)
      output
    },
    apiOpenApiCheck := Def.uncached {
      val converter = fileConverter.value
      val output = baseDirectory.value / "openapi.yaml"
      if (!output.exists()) sys.error(s"OpenAPI file does not exist: ${output.getAbsolutePath}")
      val generated = Files.createTempFile("momo-result-openapi-", ".yaml")
      try {
        val result = (OpenApi / runner).value.run(
          "momo.api.openapi.OpenApiMain",
          (OpenApi / fullClasspath).value.map(entry => converter.toPath(entry.data)),
          Seq(generated.toAbsolutePath.toString),
          streams.value.log
        )
        result.failed.foreach(error => throw error)
        val expectedText = Files.readString(output.toPath)
        val generatedText = Files.readString(generated)
        if (expectedText != generatedText) {
          sys.error(
            "openapi.yaml is stale. Run `sbt --server --batch apiOpenApi` and commit the result."
          )
        }
      } finally Files.deleteIfExists(generated)
      ()
    }
  )

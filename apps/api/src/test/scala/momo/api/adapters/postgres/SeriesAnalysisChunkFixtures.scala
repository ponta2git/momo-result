package momo.api.adapters.postgres

import java.nio.file.Files
import java.security.MessageDigest
import java.time.Instant

import io.circe.Json
import io.circe.parser.parse

import momo.api.domain.ids.GameTitleId
import momo.api.domain.{SeriesAnalysisChunkKind, SeriesAnalysisChunkRequest, SeriesAnalysisScope}
import momo.api.testing.JsonSchemaAssertions

private[postgres] trait SeriesAnalysisChunkFixtures extends JsonSchemaAssertions:
  protected val gameTitleId = GameTitleId.unsafeFromString("title-chunk-codec")
  protected val scope = SeriesAnalysisScope.Overall
  protected val request = SeriesAnalysisChunkRequest(
    SeriesAnalysisChunkKind.Aggregate,
    gameTitleId,
    "artifact-chunk-codec",
    scope,
  )

  protected lazy val aggregateFixture =
    Files.readString(
      repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v8.json")
    )

  protected def nestingDepth(text: String)(using munit.Location): Int =
    def loop(value: Json): Int = value.arrayOrObject(
      1,
      values => 1 + values.map(loop).maxOption.getOrElse(0),
      fields => 1 + fields.values.map(loop).maxOption.getOrElse(0),
    )
    parse(text).fold(error => fail(s"invalid JSON fixture: $error"), loop)

  private def sha256(bytes: Array[Byte]): String =
    val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
    s"sha256:${digest.map(value => f"${value & 0xff}%02x").mkString}"

  protected def stored(
      payload: Array[Byte],
      nestingDepth: Int,
  ): SeriesAnalysisStoredChunk = SeriesAnalysisStoredChunk(
    artifactId = request.artifactId,
    artifactGameTitleId = gameTitleId,
    inputRevision = 0,
    algorithmVersion = "series-analysis-v1",
    artifactSchemaVersion = 14,
    validationContractId = Some("series-analysis-artifact-v14-full-validation-v1"),
    publishedAt = Instant.parse("2026-08-09T00:00:00Z"),
    scopeKind = Some(scope.kind),
    payload = Some(payload),
    encodedBytes = Some(payload.length),
    decodedBytes = Some(payload.length),
    itemCount = Some(0),
    nestingDepth = Some(nestingDepth),
    checksum = Some(sha256(payload)),
  )

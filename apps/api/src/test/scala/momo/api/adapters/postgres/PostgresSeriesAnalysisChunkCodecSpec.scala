package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.time.Instant

import io.circe.Json
import io.circe.parser.parse
import munit.FunSuite

import momo.api.config.SeriesAnalysisReadConfig
import momo.api.contracts.seriesanalysis.SeriesAnalysisResponseSchemas
import momo.api.domain.ids.{MatchId, MemberId}
import momo.api.domain.{
  SeriesAnalysisChunkKind,
  SeriesAnalysisChunkRequest,
  SeriesAnalysisDrilldownMetric,
  SeriesAnalysisMatchContextExclusion
}
import momo.api.errors.AppError
import momo.api.testing.AppErrorAssertions.assertRight

final class PostgresSeriesAnalysisChunkCodecSpec extends FunSuite with SeriesAnalysisChunkFixtures:
  private def decode(
      row: SeriesAnalysisStoredChunk,
      config: SeriesAnalysisReadConfig
  ): Either[AppError, DecodedSeriesAnalysisChunk] =
    PostgresSeriesAnalysisChunkCodec.decode(row, request, config, None)

  private def decode(row: SeriesAnalysisStoredChunk): Either[AppError, DecodedSeriesAnalysisChunk] =
    decode(row, SeriesAnalysisReadConfig.defaults)

  private def aggregateRow = stored(
    aggregateFixture.getBytes(StandardCharsets.UTF_8),
    nestingDepth(aggregateFixture)
  )

  test(
    "achievement display references deduplicate proof links and reject an invalid item identifier"
  ):
    val payload = parse("""{
      "items": [{"achievementId": "20000000-0000-0000-0000-000000000001", "players": [
        {"proofs": [{"matchId":"match","heldEventId":null}]},
        {"proofs": [{"matchId":"match","heldEventId":"event"},{"heldEventId":"event"}]}
      ]}]
    }""").fold(error => fail(error.message), identity)
    val refs = assertRight(PostgresAchievementDisplayOps.references(payload))
    assertEquals(refs.matchIds, List("match"))
    assertEquals(refs.eventIds, List("event"))
    val invalid = payload.hcursor.downField("items").downArray.downField("achievementId")
      .withFocus(_ => Json.fromString("invalid")).top.getOrElse(fail("missing item identifier"))
    assertEquals(
      PostgresAchievementDisplayOps.references(invalid).left.toOption,
      Some(AppError.Internal("Invalid achievement identifier in artifact.")),
    )

  test("rejects malformed UTF-8 instead of decoding replacement characters"):
    val payload = aggregateFixture.replace("title-fixture", "~").getBytes(StandardCharsets.UTF_8)
    val markerIndex = payload.indexOf('~'.toByte)
    assert(markerIndex >= 0)
    payload(markerIndex) = 0x80.toByte

    assertInternal(
      decode(stored(payload, nestingDepth = nestingDepth(aggregateFixture))),
      "Invalid UTF-8 analysis artifact payload.",
    )

  test("rejects more than four distinct member identifiers before building a SQL IN clause"):
    val members = (1 to 5).map(index => s"{\"memberId\":\"member-$index\"}").mkString(",")
    val text = s"{\"members\":[$members]}"
    val payload = text.getBytes(StandardCharsets.UTF_8)

    assertInternal(
      decode(stored(payload, nestingDepth = nestingDepth(text))),
      "Analysis artifact contains too many member identifiers.",
    )

  test("rejects a payload whose checksum differs from bounded metadata"):
    val tampered = aggregateRow.copy(checksum = Some("sha256:" + ("0" * 64)))
    assertInternal(decode(tampered), "Invalid analysis artifact metadata.")

  test("requires the exact immutable Rust publication attestation"):
    val row = aggregateRow
    val mismatches = List(
      row.copy(validationContractId = None),
      row.copy(validationContractId = Some("unknown-validation-contract")),
      row.copy(validationContractId = Some("series-analysis-artifact-v9-full-validation-v3")),
      row.copy(validationContractId = Some("series-analysis-artifact-v11-full-validation-v1")),
      row.copy(artifactSchemaVersion = 1),
    )
    mismatches.foreach { invalid =>
      val reason = (invalid.validationContractId, invalid.artifactSchemaVersion)
      assertEquals(
        decode(invalid).left.toOption,
        Some(AppError.Internal("Invalid analysis artifact metadata.")),
        reason
      )
    }

  test("rejects a payload whose actual depth differs from bounded metadata"):
    val row = aggregateRow.copy(nestingDepth = Some(nestingDepth(aggregateFixture) - 1))
    assertInternal(decode(row), "Analysis artifact schema validation failed.")

  test("pre-parse depth scan ignores structural characters inside JSON strings"):
    val text = parse(aggregateFixture)
      .fold(error => fail(s"invalid aggregate fixture: $error"), identity)
      .hcursor.downField("source")
      .downField("gameTitleId")
      .withFocus(_ => Json.fromString("{{[[\"quoted\"]]}}"))
      .top.getOrElse(fail("failed to update source gameTitleId"))
      .noSpaces
    val payload = text.getBytes(StandardCharsets.UTF_8)

    assertEquals(
      decode(stored(payload, nestingDepth = nestingDepth(text)))
        .map(_.payload),
      parse(text).left.map(error => fail(s"invalid test fixture: $error")),
    )

  test("rejects an isolated surrogate introduced by a JSON Unicode escape"):
    val isolatedSurrogateEscape = "\\u" + "D800"
    val text = aggregateFixture.replace("title-fixture", isolatedSurrogateEscape)
    val payload = text.getBytes(StandardCharsets.UTF_8)

    assertInternal(
      decode(stored(payload, nestingDepth = nestingDepth(aggregateFixture))),
      "Analysis artifact contains invalid Unicode.",
    )

  test("rejects duplicate keys before schema validation can see only the last value"):
    val text = aggregateFixture.replace(
      "\"totalGinjiCount\": 0",
      "\"totalGinjiCount\": -1, \"totalGinjiCount\": 0",
    )
    assertInternal(
      decode(stored(text.getBytes(StandardCharsets.UTF_8), nestingDepth(aggregateFixture))),
      "Invalid analysis artifact payload.",
    )

  test("preserves decimal and exponent spellings and rejects out-of-bounds numeric tokens"):
    def withNumber(field: String, value: String) =
      val text = aggregateFixture.replace(field, value)
      assertNotEquals(text, aggregateFixture)
      decode(stored(text.getBytes(StandardCharsets.UTF_8), nestingDepth(aggregateFixture)))

    List("1.25", "1.234567890123456789", "1.5e-3").foreach { token =>
      val result = assertRight(withNumber(
        "\"averageRankSpread\": null",
        s"\"averageRankSpread\": $token",
      ))
      val rendered = assertRight(PostgresSeriesAnalysisChunkCodec.renderJson(
        result.payload,
        SeriesAnalysisReadConfig.defaults.maxResponseBytes,
      ))
      assert(new String(rendered, StandardCharsets.UTF_8).contains(s"\"averageRankSpread\":$token"))
    }
    List("1000001", "1.7976931348623157e+308", "9" * 1001).foreach { token =>
      assertInternal(
        withNumber("\"totalGinjiCount\": 0", s"\"totalGinjiCount\": $token"),
        "Analysis artifact schema validation failed.",
      )
    }

  test("renders exact UTF-8 response bytes without a full JSON String"):
    assertEquals(
      PostgresSeriesAnalysisChunkCodec
        .renderJson(Json.fromString("aあ😀"), maximumBytes = 10)
        .map(_.toList),
      Right(Json.fromString("aあ😀").noSpaces.getBytes(StandardCharsets.UTF_8).toList),
    )

  test("byte rendering matches the JDK UTF-8 replacement for an isolated surrogate"):
    val isolatedSurrogate = Character.toString(0xd800.toChar)
    val json = Json.fromString(isolatedSurrogate)

    assertEquals(
      PostgresSeriesAnalysisChunkCodec
        .renderJson(json, maximumBytes = 3)
        .map(_.toList),
      Right(json.noSpaces.getBytes(StandardCharsets.UTF_8).toList),
    )

  test("rejects a decoded tree above the configured JSON node bound"):
    assertInternal(
      decode(aggregateRow, SeriesAnalysisReadConfig.defaults.copy(maxJsonNodes = 1)),
      "Analysis artifact exceeds the JSON node bound.",
    )

  test("rejects excess JSON values before parsing an otherwise malformed document"):
    val payload = "{\"scope\": [0,}".getBytes(StandardCharsets.UTF_8)
    assertInternal(
      decode(
        stored(payload, nestingDepth = 3),
        SeriesAnalysisReadConfig.defaults.copy(maxJsonNodes = 1)
      ),
      "Analysis artifact exceeds the JSON node bound.",
    )

  test("hydrates display metadata only when every referenced member is available"):
    val decoded = decodedAggregate().copy(
      payload = Json.obj(
        "player" -> Json.obj("memberId" -> Json.fromString("member-ponta")),
        "scope" -> Json.obj(
          "kind" -> Json.fromString("overall"),
          "matchCount" -> Json.fromInt(0),
        ),
      ),
      memberIds = List("member-ponta"),
    )
    def hydrate(names: Map[String, String], label: String) =
      PostgresSeriesAnalysisChunkCodec.hydrateAndRender(
        decoded,
        names,
        Some(label),
        SeriesAnalysisReadConfig.defaults,
        Map.empty
      )
    val names = Map("member-ponta" -> "ぽんた")
    val hydrated = hydrate(names, "総合")
    assertEquals(
      hydrated.flatMap(chunk =>
        parsePayload(chunk.payload).map(payload =>
          (
            payload.hcursor.downField("scope").get[String]("displayName"),
            payload.hcursor.downField("player").get[String]("displayName"),
          )
        )
      ),
      Right((Right("総合"), Right("ぽんた"))),
    )
    val missing = "Analysis display metadata is unavailable."
    assertInternal(hydrate(Map.empty, "総合"), missing)
    assertInternal(hydrate(Map("member-ponta" -> ""), "総合"), missing)
    assertInternal(hydrate(names, ""), missing)

  test("radar IDs keep first occurrence order while node counts include duplicates"):
    def count(id: String): Json = Json.obj(
      "mapMasterId" -> Json.fromString(id),
      "matchCount" -> Json.fromInt(1)
    )
    val payload = Json.obj(
      "other" -> count("ignored"),
      "playerRadar" -> Json.arr(
        count("west"),
        Json.obj("nested" -> Json.arr(count("east"), count("west"))),
        Json.Null
      )
    )
    assertEquals(PostgresSeriesAnalysisChunkCodec.radarMapIds(payload), List("west", "east"))
    assertEquals(PostgresSeriesAnalysisChunkCodec.jsonNodeCount(payload), 17)

  test("radar map names retain numeric counts and explicitly tolerate deleted historical masters"):
    val counts = Json.arr(
      Json.obj("mapMasterId" -> Json.fromString("east"), "matchCount" -> Json.fromInt(20)),
      Json.obj("mapMasterId" -> Json.fromString("deleted-map"), "matchCount" -> Json.fromInt(5)),
    )
    val decoded = decodedAggregate().copy(payload =
      Json.obj(
        "playerRadar" ->
          Json.obj("evaluation" -> Json.obj("sample" -> Json.obj("mapCounts" -> counts)))
      )
    )
    val rendered = PostgresSeriesAnalysisChunkCodec.hydrateAndRender(
      decoded,
      Map.empty,
      Some("総合"),
      SeriesAnalysisReadConfig.defaults,
      Map("east" -> "東日本")
    )
      .flatMap(value => parsePayload(value.payload)).fold(error => fail(error.toString), identity)
    val hydrated = rendered.hcursor.downField("playerRadar").downField("evaluation")
      .downField("sample").get[List[Json]]("mapCounts").getOrElse(fail("map counts missing"))
    assertEquals(
      PostgresSeriesAnalysisChunkCodec.radarMapIds(decoded.payload),
      List("east", "deleted-map")
    )
    assertEquals(hydrated.map(_.hcursor.get[Int]("matchCount")), List(Right(20), Right(5)))
    assertEquals(
      hydrated.map(_.hcursor.get[Option[String]]("displayName")),
      List(Right(Some("東日本")), Right(None))
    )

  test("applies the response byte bound after display metadata hydration"):
    assertInternal(
      PostgresSeriesAnalysisChunkCodec.hydrateAndRender(
        decodedAggregate(),
        Map.empty,
        Some("総合"),
        SeriesAnalysisReadConfig.defaults.copy(maxResponseBytes = 1),
        Map.empty,
      ),
      "Analysis response exceeds the configured bound.",
    )

  test("match context exclusion reasons form a closed stable wire contract"):
    assertEquals(
      SeriesAnalysisMatchContextExclusion.values.map(_.wire).toList,
      List("match_changed_since_artifact", "not_in_artifact", "not_in_scope"),
    )

  test("included context adds only HTTP owner metadata and retains stored values"):
    val original = decodedMatchContext()
    val included = PostgresSeriesAnalysisChunkCodec.includedContext(
      original,
      SeriesAnalysisMatchSnapshot(1, MemberId.unsafeFromString("member-1")),
    ).fold(error => fail(s"invalid included context: $error"), identity)

    assertEquals(included.payload.hcursor.get[String]("sourceMatchRevision").toOption, None)
    assertEquals(
      included.payload.hcursor.downField("inclusion").get[String]("sourceMatchRevision"),
      Right("1"),
    )
    assertEquals(
      included.payload.hcursor.downField("match").get[String]("ownerMemberId"),
      Right("member-1")
    )
    assertEquals(
      included.payload.hcursor.downField("match").focus.map(_.mapObject(_.remove("ownerMemberId"))),
      original.payload.hcursor.downField("match").focus,
    )
    assertEquals(
      original.payload.hcursor.downField("match").get[String]("ownerMemberId").toOption,
      None
    )
    assertEquals(included.nodeCount, original.nodeCount + 3)
    val names = included.memberIds.map(id => id -> id).toMap
    val bounded = SeriesAnalysisReadConfig.defaults.copy(maxJsonNodes = included.nodeCount - 1)
    assertInternal(
      PostgresSeriesAnalysisChunkCodec.hydrateAndRender(
        included,
        names,
        Some("総合"),
        bounded,
        Map.empty
      ),
      "Analysis artifact exceeds the JSON node bound.",
    )
    val rendered = PostgresSeriesAnalysisChunkCodec.hydrateAndRender(
      included,
      names,
      Some("総合"),
      SeriesAnalysisReadConfig.defaults,
      Map.empty,
    ).fold(error => fail(s"invalid rendered context: $error"), identity)
    assertInternal(
      PostgresSeriesAnalysisChunkCodec.hydrateAndRender(
        included,
        names,
        Some("総合"),
        SeriesAnalysisReadConfig.defaults.copy(maxResponseBytes = rendered.payload.length - 1),
        Map.empty,
      ),
      "Analysis response exceeds the configured bound.",
    )

  test("included context rejects an owner outside the decoded match participants"):
    val original = decodedMatchContext()
    List("", "missing-owner", "x" * 4097).foreach { owner =>
      assertInternal(
        PostgresSeriesAnalysisChunkCodec.includedContext(
          original,
          SeriesAnalysisMatchSnapshot(1, MemberId.unsafeFromString(owner)),
        ),
        "Analysis match owner is not a valid participant.",
      )
    }

  checkResponseSchema(
    "aggregate-payload-v8.json",
    SeriesAnalysisResponseSchemas.aggregateV5,
    request,
    itemCount = 0,
    sourceMatchRevision = None,
  )
  checkResponseSchema(
    "review-payload-v4.json",
    SeriesAnalysisResponseSchemas.reviewV3,
    request.copy(kind = SeriesAnalysisChunkKind.Review),
    itemCount = 1,
    sourceMatchRevision = None,
  )
  checkResponseSchema(
    "drilldown-payload-v4.json",
    SeriesAnalysisResponseSchemas.drilldown,
    request.copy(
      kind = SeriesAnalysisChunkKind.Drilldown,
      memberId = Some(MemberId.unsafeFromString("member-1")),
      metric = Some(SeriesAnalysisDrilldownMetric.RankAverageHistory),
    ),
    itemCount = 1,
    sourceMatchRevision = None,
  )
  checkResponseSchema(
    "expected-rank-gap-evidence-drilldown-payload-v4.json",
    SeriesAnalysisResponseSchemas.drilldown,
    request.copy(
      kind = SeriesAnalysisChunkKind.Drilldown,
      memberId = Some(MemberId.unsafeFromString("member-1")),
      metric = Some(SeriesAnalysisDrilldownMetric.ExpectedRankGapEvidence),
    ),
    itemCount = 40,
    sourceMatchRevision = None,
  )

  checkResponseSchema(
    "match-context-payload-v1.json",
    SeriesAnalysisResponseSchemas.matchContext,
    request.copy(
      kind = SeriesAnalysisChunkKind.MatchContext,
      matchId = Some(MatchId.unsafeFromString("match-1")),
    ),
    itemCount = 1,
    sourceMatchRevision = Some(1),
  )

  test("excluded match context satisfies the API response schema"):
    val excluded = PostgresSeriesAnalysisChunkCodec.excludedContext(
      artifact,
      scope,
      MatchId.unsafeFromString("match-1"),
      SeriesAnalysisMatchContextExclusion.NotInScope,
    )
    val rendered = PostgresSeriesAnalysisChunkCodec
      .hydrateAndRender(
        excluded,
        Map.empty,
        Some("総合"),
        SeriesAnalysisReadConfig.defaults,
        Map.empty
      )
      .fold(error => fail(s"failed to render excluded context: $error"), identity)
    assertInlineJsonSchemaValid(
      SeriesAnalysisResponseSchemas.matchContext.componentName,
      SeriesAnalysisResponseSchemas.schemaFor(SeriesAnalysisResponseSchemas.matchContext).noSpaces,
      new String(rendered.payload, StandardCharsets.UTF_8),
    )

  test("evidence rows receive their saved note after validation, and null without one"):
    val text = Files.readString(repositoryFile(
      "docs/schemas/fixtures/series-analysis/expected-rank-gap-evidence-drilldown-payload-v4.json"
    ))
    val evidenceRequest = request.copy(
      kind = SeriesAnalysisChunkKind.Drilldown,
      memberId = Some(MemberId.unsafeFromString("member-1")),
      metric = Some(SeriesAnalysisDrilldownMetric.ExpectedRankGapEvidence),
    )
    val decoded = PostgresSeriesAnalysisChunkCodec
      .decode(
        stored(
          text.getBytes(StandardCharsets.UTF_8),
          nestingDepth(text)
        ).copy(itemCount = Some(40)),
        evidenceRequest,
        SeriesAnalysisReadConfig.defaults,
        None,
      )
      .fold(error => fail(s"failed to decode evidence: $error"), identity)
    assertEquals(
      PostgresSeriesAnalysisEvidenceNotes.matchIds(decoded.payload).take(2),
      List("match-31", "match-12"),
    )
    def render(config: SeriesAnalysisReadConfig) = PostgresSeriesAnalysisChunkCodec
      .hydrateAndRender(
        decoded,
        decoded.memberIds.map(id => id -> s"name-$id").toMap,
        Some("総合"),
        config,
        Map.empty,
        None,
        Map("match-31" -> "売却で現金を作って逃げ切った"),
      )
    val config = SeriesAnalysisReadConfig.defaults.copy(maxJsonNodes = decoded.nodeCount + 7)
    val rendered = render(config)
      .fold(error => fail(s"failed to hydrate evidence: $error"), identity)
    val json = parse(new String(rendered.payload, StandardCharsets.UTF_8))
      .fold(error => fail(s"rendered evidence is not JSON: $error"), identity)
    val notes = List("above", "below").flatMap(side =>
      json.hcursor.downField("payload").downField(side).as[List[Json]].getOrElse(Nil)
        .map(row =>
          row.hcursor.get[String]("matchId").toOption -> row.hcursor.downField("note").focus
        )
    )
    assertEquals(notes.size, 7)
    assertEquals(
      notes.collect { case (Some("match-31"), note) => note }.flatten,
      List(Json.fromString("売却で現金を作って逃げ切った")),
    )
    assert(notes.filterNot(_._1.contains("match-31")).forall(_._2.contains(Json.Null)))
    assertInternal(
      render(config.copy(maxJsonNodes = config.maxJsonNodes - 1)),
      "Analysis artifact exceeds the JSON node bound."
    )
    val exact = assertRight(render(config.copy(maxResponseBytes = rendered.payload.length.toLong)))
    assertEquals(exact.payload.toList, rendered.payload.toList)
    assertInternal(
      render(config.copy(maxResponseBytes = rendered.payload.length.toLong - 1)),
      "Analysis response exceeds the configured bound."
    )

  private def artifact = momo.api.domain.SeriesAnalysisArtifactRef(
    request.artifactId,
    gameTitleId,
    0,
    "series-analysis-v18",
    12,
    Instant.parse("2026-08-09T00:00:00Z"),
  )

  private def decodedAggregate()(using munit.Location) = assertRight(decode(aggregateRow))

  private def decodedMatchContext(): DecodedSeriesAnalysisChunk =
    val text = Files.readString(repositoryFile(
      "docs/schemas/fixtures/series-analysis/match-context-payload-v1.json"
    ))
    PostgresSeriesAnalysisChunkCodec.decode(
      stored(text.getBytes(StandardCharsets.UTF_8), nestingDepth(text)).copy(itemCount = Some(4)),
      request.copy(
        kind = SeriesAnalysisChunkKind.MatchContext,
        matchId = Some(MatchId.unsafeFromString("match-1"))
      ),
      SeriesAnalysisReadConfig.defaults,
      Some(1),
    ).fold(error => fail(s"invalid stored match context: $error"), identity)

  private def checkResponseSchema(
      fixtureName: String,
      resource: SeriesAnalysisResponseSchemas.Resource,
      fixtureRequest: SeriesAnalysisChunkRequest,
      itemCount: Int,
      sourceMatchRevision: Option[Long],
  )(using munit.Location): Unit =
    test(s"$fixtureName renders a valid ${resource.componentName} response"):
      val text = Files.readString(
        repositoryFile(s"docs/schemas/fixtures/series-analysis/$fixtureName")
      )
      val payload = text.getBytes(StandardCharsets.UTF_8)
      val row = stored(payload, nestingDepth(text)).copy(itemCount = Some(itemCount))
      val decoded = PostgresSeriesAnalysisChunkCodec
        .decode(
          row,
          fixtureRequest,
          SeriesAnalysisReadConfig.defaults,
          sourceMatchRevision,
        )
        .fold(error => fail(s"failed to decode $fixtureName: $error"), identity)
      val publicChunk = sourceMatchRevision.fold(decoded)(revision =>
        PostgresSeriesAnalysisChunkCodec.includedContext(
          decoded,
          SeriesAnalysisMatchSnapshot(revision, MemberId.unsafeFromString("member-1")),
        ).fold(error => fail(s"failed to project $fixtureName: $error"), identity)
      )
      val memberNames = publicChunk.memberIds.map(id => id -> s"name-$id").toMap
      val rendered = PostgresSeriesAnalysisChunkCodec
        .hydrateAndRender(
          publicChunk,
          memberNames,
          Some("総合"),
          SeriesAnalysisReadConfig.defaults,
          Map.empty,
        )
        .fold(error => fail(s"failed to hydrate $fixtureName: $error"), identity)
      assertInlineJsonSchemaValid(
        resource.componentName,
        SeriesAnalysisResponseSchemas.schemaFor(resource).noSpaces,
        new String(rendered.payload, StandardCharsets.UTF_8),
      )

  private def parsePayload(payload: Array[Byte]): Either[AppError, Json] =
    parse(new String(payload, StandardCharsets.UTF_8))
      .left.map(error => AppError.Internal(error.message))

  private def assertInternal[A](result: Either[AppError, A], expectedDetail: String)(using
      munit.Location): Unit =
    assertEquals(result.left.toOption, Some(AppError.Internal(expectedDetail)))

end PostgresSeriesAnalysisChunkCodecSpec

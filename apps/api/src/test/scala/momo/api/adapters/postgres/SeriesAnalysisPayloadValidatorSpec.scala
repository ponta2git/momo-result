package momo.api.adapters.postgres

import java.nio.file.Files

import io.circe.Json
import io.circe.parser.parse
import munit.FunSuite

import momo.api.contracts.seriesanalysis.SeriesAnalysisArtifactContract
import momo.api.domain.ids.{GameTitleId, MatchId, MemberId, SeasonMasterId}
import momo.api.domain.{
  SeriesAnalysisChunkKind,
  SeriesAnalysisChunkRequest,
  SeriesAnalysisDrilldownMetric,
  SeriesAnalysisScope
}
import momo.api.testing.JsonSchemaAssertions

final class SeriesAnalysisPayloadValidatorSpec extends FunSuite with JsonSchemaAssertions:
  private val titleId = GameTitleId.unsafeFromString("title-payload-validator")
  private val overall = SeriesAnalysisScope.Overall

  test("accepts the Rust-attested owner resource fixtures"):
    assert(validate(
      sharedFixture("aggregate-payload-v8.json"),
      simpleRequest(SeriesAnalysisChunkKind.Aggregate),
      None,
    ))
    assert(validate(
      sharedFixture("review-payload-v8.json"),
      simpleRequest(SeriesAnalysisChunkKind.Review),
      None,
    ))
    assert(validate(
      sharedFixture("drilldown-payload-v4.json"),
      request(
        SeriesAnalysisChunkKind.Drilldown,
        Some("member-1"),
        Some(SeriesAnalysisDrilldownMetric.RankAverageHistory),
        None,
      ),
      None,
    ))
    assert(validate(
      sharedFixture("expected-rank-gap-evidence-drilldown-payload-v4.json"),
      request(
        SeriesAnalysisChunkKind.Drilldown,
        Some("member-1"),
        Some(SeriesAnalysisDrilldownMetric.ExpectedRankGapEvidence),
        None,
      ),
      None,
    ))
    assert(validate(
      sharedFixture("match-context-payload-v2.json"),
      request(SeriesAnalysisChunkKind.MatchContext, None, None, Some("match-1")),
      Some(1),
    ))

  test("accepts only the current artifact and payload generations"):
    List(
      (SeriesAnalysisChunkKind.Aggregate, "aggregate-payload-v8.json", List(2, 3, 4, 5, 6, 7)),
      (SeriesAnalysisChunkKind.Review, "review-payload-v8.json", List(2, 3, 4, 5, 6, 7)),
    ).foreach { case (kind, file, obsoletePayloadVersions) =>
      val current = sharedFixture(file)
      val request = simpleRequest(kind)
      assert(validate(current, request, None, 16))
      List(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 99).foreach(version =>
        assert(!validate(current, request, None, version))
      )
      obsoletePayloadVersions.foreach(version =>
        assert(!validate(
          current.mapObject(_.add("schemaVersion", Json.fromInt(version))),
          request,
          None,
          16
        ))
      )
    }
    val currentId = SeriesAnalysisArtifactContract.ValidationContractId
    assert(SeriesAnalysisArtifactContract.supports(16, Some(currentId)))
    List(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 99).foreach(version =>
      assert(!SeriesAnalysisArtifactContract.supports(version, Some(currentId)))
    )
    List(
      None,
      Some("series-analysis-artifact-v2-full-validation-v1"),
      Some("series-analysis-artifact-v3-full-validation-v1"),
      Some("series-analysis-artifact-v7-full-validation-v1"),
      Some("series-analysis-artifact-v10-full-validation-v1"),
      Some("series-analysis-artifact-v12-full-validation-v1"),
      Some("series-analysis-artifact-v13-full-validation-v1"),
      Some("series-analysis-artifact-v14-full-validation-v1"),
      Some("series-analysis-artifact-v15-full-validation-v1"),
      Some("unknown")
    ).foreach(id =>
      assert(!SeriesAnalysisArtifactContract.supports(16, id))
    )

  test("keeps the API drilldown vocabulary aligned with the owner schema"):
    val schema = sharedSchema("series-analysis-drilldown-v4.schema.json")
    val metricIds = schema.hcursor.downField("oneOf").as[Vector[Json]]
      .fold(error => fail(s"invalid drilldown schema branches: $error"), identity)
      .map(branch =>
        branch.hcursor.get[String]("x-momo-metricId")
          .fold(error => fail(s"invalid drilldown metric annotation: $error"), identity)
      )
      .toSet

    assertEquals(metricIds, SeriesAnalysisDrilldownMetric.supportedIds.toSet)

  test("rejects generated-shape and request-identity mismatches"):
    assert(!validate(
      sharedFixture("aggregate-payload-v8.json").mapObject(_.add("unexpected", Json.True)),
      simpleRequest(SeriesAnalysisChunkKind.Aggregate),
      None,
    ))
    assert(!validate(
      sharedFixture("aggregate-payload-v8.json"),
      simpleRequest(SeriesAnalysisChunkKind.Aggregate).copy(
        scope = SeriesAnalysisScope.Season(
          SeasonMasterId.unsafeFromString("season-other")
        )
      ),
      None,
    ))
    assert(!validate(
      sharedFixture("drilldown-payload-v4.json"),
      request(
        SeriesAnalysisChunkKind.Drilldown,
        Some("member-other"),
        Some(SeriesAnalysisDrilldownMetric.RankAverageHistory),
        None,
      ),
      None,
    ))
    assert(!validate(
      sharedFixture("drilldown-payload-v4.json"),
      request(
        SeriesAnalysisChunkKind.Drilldown,
        Some("member-1"),
        Some(SeriesAnalysisDrilldownMetric.ExpectedRankGapEvidence),
        None,
      ),
      None,
    ))
    assert(!validate(
      sharedFixture("match-context-payload-v2.json"),
      request(SeriesAnalysisChunkKind.MatchContext, None, None, Some("match-other")),
      Some(1),
    ))
    assert(!validate(
      sharedFixture("match-context-payload-v2.json"),
      request(SeriesAnalysisChunkKind.MatchContext, None, None, Some("match-1")),
      Some(2),
    ))

  test("rejects nested shape violations and unsigned-field underflow"):
    val aggregate = sharedFixture("aggregate-payload-v8.json")
    val emptySummary = aggregate.hcursor.downField("summary")
      .withFocus(_ => Json.obj()).top.getOrElse(fail("failed to replace aggregate summary"))
    val negativeCount = aggregate.hcursor.downField("summary").downField("totalGinjiCount")
      .withFocus(_ => Json.fromLong(-1)).top
      .getOrElse(fail("failed to replace aggregate totalGinjiCount"))

    List(emptySummary, negativeCount).foreach(invalid =>
      assert(!validate(invalid, simpleRequest(SeriesAnalysisChunkKind.Aggregate), None))
    )

  test("requires compared and uncompared conditions, metric pairs and related categories"):
    val player = sharedFixture("review-payload-v8.json").hcursor
      .downField("playbookByPlayer").downArray
    val missingConditions = List("comparisons", "uncompared").map(field =>
      player.withFocus(_.mapObject(_.remove(field))).top
        .getOrElse(fail("missing player playbook"))
    )
    val missingCategories = player.downField("primaryCard")
      .withFocus(_.mapObject(_.remove("relatedCategories"))).top
      .getOrElse(fail("missing primary card"))
    val missingPairs = player.downField("comparisons").downArray.downField("metrics").downArray
      .withFocus(_.mapObject(_.remove("pairs"))).top
      .getOrElse(fail("missing comparison metric"))

    (missingConditions ++ List(missingCategories, missingPairs)).foreach(invalid =>
      assert(!validate(invalid, simpleRequest(SeriesAnalysisChunkKind.Review), None))
    )

  test("derives and enforces the Rust owner's UTF-8 byte bound"):
    val oversized = sharedFixture("aggregate-payload-v8.json").hcursor
      .downField("source").downField("gameTitleId")
      .withFocus(_ => Json.fromString("あ" * 1400)).top
      .getOrElse(fail("failed to replace aggregate source gameTitleId"))

    assert(!validate(oversized, simpleRequest(SeriesAnalysisChunkKind.Aggregate), None))

  test("does not recalculate producer semantics after exact publication attestation"):
    val semanticallyInvalid = sharedFixture("review-payload-v8.json").hcursor
      .downField("playbookByPlayer").downArray.downField("primaryCard").downField("targetCount")
      .withFocus(_ => Json.fromInt(2)).top
      .getOrElse(fail("failed to replace review targetCount"))

    assert(validate(
      semanticallyInvalid,
      simpleRequest(SeriesAnalysisChunkKind.Review),
      None,
    ))

  private def request(
      kind: SeriesAnalysisChunkKind,
      memberId: Option[String],
      metric: Option[SeriesAnalysisDrilldownMetric],
      matchId: Option[String],
  ): SeriesAnalysisChunkRequest = SeriesAnalysisChunkRequest(
    kind,
    titleId,
    "artifact-payload-validator",
    overall,
    memberId.map(MemberId.unsafeFromString),
    metric,
    matchId.map(MatchId.unsafeFromString),
  )

  private def simpleRequest(kind: SeriesAnalysisChunkKind): SeriesAnalysisChunkRequest =
    request(kind, None, None, None)

  private def sharedFixture(name: String): Json =
    parse(Files.readString(repositoryFile(s"docs/schemas/fixtures/series-analysis/$name")))
      .fold(error => fail(s"invalid shared fixture: $error"), identity)

  private def validate(
      json: Json,
      request: SeriesAnalysisChunkRequest,
      revision: Option[Long]
  ): Boolean =
    validate(json, request, revision, SeriesAnalysisArtifactContract.ArtifactSchemaVersion)

  private def validate(
      json: Json,
      request: SeriesAnalysisChunkRequest,
      revision: Option[Long],
      artifactSchemaVersion: Int,
  ): Boolean = SeriesAnalysisPayloadValidator.validate(
    json,
    request,
    revision,
    artifactSchemaVersion,
  )

  private def sharedSchema(fileName: String): Json =
    parse(Files.readString(repositoryFile(s"docs/schemas/$fileName")))
      .fold(error => fail(s"invalid shared schema $fileName: $error"), identity)
end SeriesAnalysisPayloadValidatorSpec

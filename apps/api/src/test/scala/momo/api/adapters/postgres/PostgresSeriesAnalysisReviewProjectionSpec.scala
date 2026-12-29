package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets
import java.time.Instant

import io.circe.parser.parse
import io.circe.{ACursor, Json}
import munit.FunSuite

import momo.api.config.SeriesAnalysisReadConfig
import momo.api.contracts.seriesanalysis.{
  SeriesAnalysisArtifactContract,
  SeriesAnalysisResponseSchemas
}
import momo.api.domain.ids.{GameTitleId, SeasonMasterId}
import momo.api.domain.{SeriesAnalysisArtifactRef, SeriesAnalysisScope, SeriesReviewStatus}
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.testing.JsonSchemaAssertions

final class PostgresSeriesAnalysisReviewProjectionSpec extends FunSuite with JsonSchemaAssertions:
  import PostgresSeriesAnalysisReviewProjection.*
  import SeriesReviewStatus.*

  private val scope = SeriesAnalysisScope.Overall
  private val artifact = SeriesAnalysisArtifactRef(
    "now",
    GameTitleId.unsafeFromString("title"),
    3,
    "series-analysis-v23",
    16,
    Instant.parse("2026-08-09T00:00:00Z"),
  )
  private val payload = json("""{
    "schemaVersion":8, "scope":{"kind":"overall","matchCount":3},
    "playbookByPlayer":[{"player":{"memberId":"a"}},{"player":{"memberId":"b"}}],
    "opponentComparisons":[{"private":true}]
  }""")
  private val chunk = DecodedSeriesAnalysisChunk(artifact, scope, payload, List("a", "b"), 0)

  private val proposal = PostgresSeriesReviewExamples.proposal
  private val selected = json(
    """{"metric":"R","decision":"selected","favorable":1,"tied":0,"unfavorable":0}"""
  )
  private val other = json(
    """{"metric":"M","decision":"non_positive","favorable":0,"tied":1,"unfavorable":0}"""
  )
  private val metrics = Json.arr(selected, other)
  private val tiedRank = json("""{"rank":1.5,"counts":[1,0,0,0]}""")

  private def withFigure(figure: Json): Json =
    proposal.hcursor.downField("citations").downArray
      .withFocus(_.mapObject(_.add("figure", figure))).top.get

  private val hold = PostgresSeriesReviewExamples.hold
  private val current = Reading("new", artifact, scope, "a", 3, "rules", proposal)
  private val previous = Previous(
    "prior",
    SeriesAnalysisArtifactContract.ValidationContractId,
    Map("cited" -> 1L, "uncited" -> 2L),
    current.copy(
      id = "old",
      artifact = artifact.copy(artifactId = "prior", inputRevision = 2),
      matchCount = 2
    )
  )
  private val pending = Publication(
    "now",
    "rules",
    Generating,
    true,
    None,
    previous.revisions.updated("new", 3L),
    Some(previous)
  )

  test("a nonempty scope cannot silently discard its player list"):
    val missing = chunk.copy(
      payload = payload.mapObject(_.add("playbookByPlayer", Json.arr())),
      memberIds = Nil,
    )
    assert(PostgresSeriesAnalysisReviewProjection(missing, true, Map.empty).isLeft)

  test("the current and previous readings preserve their own optional figure"):
    val figure = Json.obj(
      "metrics" -> metrics,
      "revenueRanks" -> Json.arr(tiedRank, json("""{"rank":4,"counts":[0,0,0,1]}""")),
    )
    val body = withFigure(figure)
    val active = render(pending.copy(current = Some(current.copy(body = body))))
      .downField("players").downArray.downField("current")
    val prior = previous.copy(reading = previous.reading.copy(body = body))
    val past = render(pending.copy(previous = Some(prior)))
      .downField("players").downArray.downField("previous").downField("reading")
    List(active, past).foreach { reading =>
      assertEquals(reading.downField("citations").downArray.downField("figure").focus, Some(figure))
    }

  test("the public figure has bounded metric pairs and four final ranks per revenue rank"):
    def valid(figure: Json): Boolean = SeriesAnalysisPayloadValidator.validReading(
      withFigure(figure).mapObject(_.add("readingId", Json.fromString("new"))),
      current.matchCount,
      pending.revisions
    )
    def chart(rows: Json, ranks: Json): Json =
      Json.obj("metrics" -> rows, "revenueRanks" -> ranks)
    def pairs(rows: Json*): Json = chart(Json.arr(rows*), Json.arr())
    assert(valid(pairs(selected, other)))
    List(
      Json.Null,
      pairs(selected),
      pairs(selected, other, other, other),
      pairs(selected, other.mapObject(_.add("metric", Json.fromString("X")))),
      pairs(selected, other.mapObject(_.add("decision", Json.fromString("unknown")))),
      pairs(selected, other.mapObject(_.add("tied", Json.fromInt(-1)))),
      chart(metrics, Json.fromValues(List.fill(8)(tiedRank))),
      chart(metrics, json("""[{"rank":1.25,"counts":[1,0,0,0]}]""")),
      chart(metrics, json("""[{"rank":4.5,"counts":[1,0,0,0]}]""")),
      chart(metrics, json("""[{"rank":2,"counts":[1,0,0]}]""")),
      chart(metrics, json("""[{"rank":2,"counts":[1,0,0,0,0]}]""")),
      chart(metrics, json("""[{"rank":2,"counts":[1,0,-1,0]}]""")),
      chart(metrics, json("""[{"rank":2,"counts":[1,0,0,0.5]}]""")),
      pairs(selected, other).mapObject(_.add("private", Json.True)),
    ).foreach(figure => assert(!valid(figure), figure))

  test("only the selected player may read the eligible previous proposal, with its own sources"):
    List(Generating, Failed, BudgetShortfall).foreach { state =>
      val result = render(pending.copy(status = state))
      val player = result.downField("players").downArray
      assertEquals(player.get[String]("status"), Right(state.wire))
      assertEquals(player.downField("current").focus, Some(Json.Null))
      val old = player.downField("previous")
      assertEquals(old.downField("artifact").get[String]("artifactId"), Right("prior"))
      assertEquals(old.get[Int]("matchCount"), Right(2))
      assertEquals(
        old.downField(
          "reading"
        ).downField("citations").downArray.downField("examples").downArray.get[Double]("value"),
        Right(1.5)
      )
      assertEquals(player.right.downField("previous").focus, Some(Json.Null))
    }

  test("additions outside a season preserve its previous reading only for unchanged matches"):
    val season = SeriesAnalysisScope.Season(SeasonMasterId.unsafeFromString("earlier"))
    val seasonChunk = chunk.copy(
      scope = season,
      payload = payload.mapObject(_.add(
        "scope",
        json("""{"kind":"season","seasonMasterId":"earlier","matchCount":2}""")
      ))
    )
    val prior = previous.copy(reading = previous.reading.copy(scope = season))
    def priorReading(revisions: Map[String, Long]): Option[Json] =
      val publication = pending.copy(revisions = revisions, previous = Some(prior))
      val result =
        assertRight(PostgresSeriesAnalysisReviewProjection(
          seasonChunk,
          true,
          Map("a" -> publication)
        ))
      result.payload.hcursor.downField("players").downArray.downField("previous").focus

    assert(priorReading(previous.revisions).exists(_.isObject))
    assertEquals(priorReading(previous.revisions.updated("uncited", 3L)), Some(Json.Null))
    assertEquals(priorReading(Map("cited" -> 1L, "other" -> 2L)), Some(Json.Null))

  test("a current proposal or a decision to hold survives a retry and supersedes the previous one"):
    List(proposal, hold).foreach { body =>
      val player = render(pending.copy(current =
        Some(current.copy(body = body))
      )).downField("players").downArray
      assertEquals(player.get[String]("status"), Right("ready"))
      assertEquals(player.downField("current").get[String]("readingId"), Right("new"))
      assertEquals(
        player.downField("current").downField("answer").focus,
        body.hcursor.downField("answer").focus
      )
      assertEquals(player.downField("previous").focus, Some(Json.Null))
    }

  test(
    "previous requires a live pointer, permissions, compatible rule and unchanged uncited matches"
  ):
    val r = previous.reading
    val otherScope = SeriesAnalysisScope.Season(SeasonMasterId.unsafeFromString("elsewhere"))
    val invalid = List(
      previous.copy(pointer = "expired"),
      previous.copy(contractId = "obsolete"),
      previous.copy(revisions = Map("cited" -> 1L)),
      previous.copy(reading =
        r.copy(artifact = r.artifact.copy(gameTitleId = GameTitleId.unsafeFromString("other")))
      ),
      previous.copy(reading = r.copy(artifact = r.artifact.copy(algorithmVersion = "other"))),
      previous.copy(reading = r.copy(scope = otherScope)),
      previous.copy(reading = r.copy(memberId = "b")),
      previous.copy(reading = r.copy(rules = "expired")),
      previous.copy(reading = r.copy(body = hold)),
    ).map(old => pending.copy(previous = Some(old))) ++ List(
      pending.copy(permitted = false),
      pending.copy(currentArtifactId = "expired"),
      pending.copy(previous = None),
      pending.copy(status = NotGenerated),
      pending.copy(status = Reserved),
      pending.copy(status = Ready),
      pending.copy(status = Unsupported),
      pending.copy(revisions = pending.revisions.updated("uncited", 3L)),
      pending.copy(revisions = (pending.revisions - "uncited").updated("moved", 2L)),
    )
    invalid.zipWithIndex.foreach { case (input, index) =>
      val player = render(input).downField("players").downArray
      assertEquals(player.downField("previous").focus, Some(Json.Null), index)
    }

  test(
    "unapproved fields, stale publications, orphan action refs and unrelated citations are private"
  ):
    val dangling = proposal.hcursor.downField("answer").downField("actions").downArray
      .withFocus(_.mapObject(_.add("refs", Json.arr(Json.fromString("unused"))))).top.get
    val extra = proposal.hcursor.downField("citations").withFocus(_.mapArray(rows =>
      rows ++ rows.map(_.mapObject(_.add("id", Json.fromString("another"))))
    )).top.get
    List(
      current.copy(memberId = "other"),
      current.copy(artifact = artifact.copy(artifactId = "older")),
      current.copy(body = proposal.mapObject(_.add("reviews", Json.arr()))),
      current.copy(body =
        proposal.mapObject(_.add("note", Json.fromString("outside the contract")))
      ),
      current.copy(body = dangling),
      current.copy(body = extra),
    ).foreach { invalid =>
      val player = render(pending.copy(
        status = Ready,
        current = Some(invalid),
        previous = None
      )).downField("players").downArray
      assertEquals(player.get[String]("status"), Right("failed"))
      assertEquals(player.downField("current").focus, Some(Json.Null))
    }

  test("a choice cannot introduce citations outside the answer or repeat a reference"):
    def actionRefs(source: Json, ids: String*): Json =
      source.hcursor.downField("answer").downField("actions").downArray
        .withFocus(_.mapObject(_.add("refs", Json.fromValues(ids.map(Json.fromString))))).top.get

    val unrelated = proposal.hcursor.downField("citations").withFocus(_.mapArray(rows =>
      rows ++ rows.map(_.mapObject(_.add("id", Json.fromString("another"))))
    )).top.get
    val duplicate = proposal.hcursor.downField("answer").downField("evidence")
      .withFocus(_.mapArray(rows => rows ++ rows)).top.get
    val duplicateHold = hold.hcursor.downField("answer").downField("holdRefs")
      .withFocus(_.mapArray(rows => rows ++ rows)).top.get
    List(
      actionRefs(unrelated, "another"),
      actionRefs(proposal, "gap", "gap"),
      duplicate,
      duplicateHold,
    ).foreach { invalid =>
      val player =
        render(pending.copy(current = Some(current.copy(body = invalid)), status = Ready))
          .downField("players").downArray
      assertEquals(player.get[String]("status"), Right("failed"))
      assertEquals(player.downField("current").focus, Some(Json.Null))
    }

  test("current and previous examples must stay inside their respective publication"):
    def example(id: String, index: Int): Json =
      proposal.hcursor.downField("citations").downArray.downField("examples").downArray
        .withFocus(_.mapObject(_.add("matchId", Json.fromString(id)).add(
          "matchIndex",
          Json.fromInt(index)
        ))).top.get

    List(example("different", 1), example("cited", 0), example("cited", 4)).foreach { invalid =>
      val player =
        render(pending.copy(current = Some(current.copy(body = invalid)), status = Ready))
          .downField("players").downArray
      assertEquals(player.downField("current").focus, Some(Json.Null))
    }
    List(example("new", 1), example("cited", 3)).foreach { invalid =>
      val prior = previous.copy(reading = previous.reading.copy(body = invalid))
      val player = render(pending.copy(previous = Some(prior))).downField("players").downArray
      assertEquals(player.downField("previous").focus, Some(Json.Null))
    }

  private def render(publication: Publication): ACursor =
    val projected =
      assertRight(PostgresSeriesAnalysisReviewProjection(chunk, true, Map("a" -> publication)))
    val rendered = assertRight(PostgresSeriesAnalysisChunkCodec.hydrateAndRender(
      projected,
      Map("a" -> "あおい", "b" -> "ハル"),
      Some("総合"),
      SeriesAnalysisReadConfig.defaults,
      Map.empty
    ))
    val text = new String(rendered.payload, StandardCharsets.UTF_8)
    assertInlineJsonSchemaValid(
      "review",
      SeriesAnalysisResponseSchemas.schemaFor(SeriesAnalysisResponseSchemas.reviewV3).noSpaces,
      text
    )
    json(text).hcursor

  private def json(value: String): Json = parse(value).fold(error => fail(error.message), identity)
end PostgresSeriesAnalysisReviewProjectionSpec

private[postgres] object PostgresSeriesReviewExamples:
  private def json(value: String): Json =
    parse(value).fold(error => munit.Assertions.fail(error.message), identity)
  val proposal = json("""{
    "answer":{
      "status":"proposal","presentation":"single","headline":"先着を狙う",
      "observation":"到着が多い","mechanism":"援助金を得られる","reasoning":"相手の購入を遅らせる",
      "alternative":"序盤に差がついた可能性","question":"今の手で届くか","limitations":"手札は不明",
      "evidence":["gap"],"check":"到着回数を振り返る",
      "actions":[{"when":"先着できそう","goal":"先着","choose":"直行","benefit":"援助金",
        "concession":"移動手段の消費","watch":"相手の位置","switch":"先着されたら補充","refs":["gap"]}]
    },
    "citations":[{"id":"gap","label":"到着","comparison":"上位と下位","unit":"回",
      "groups":[{"label":"上位","count":1,"mean":1.5},{"label":"下位","count":1,"mean":0}],
      "examples":[{"kind":"support","matchId":"cited","matchIndex":1,
        "playedAt":"2026-08-07T00:00:00Z","rank":1,"value":1.5,"opponentRank":2,"opponentValue":0}]}]
  }""")
  val hold = proposal.mapObject(_.add(
    "answer",
    json("""{
    "status":"hold","hold":"条件が重なる","check":"次回を見る","holdRefs":["gap"]
  }""")
  ))

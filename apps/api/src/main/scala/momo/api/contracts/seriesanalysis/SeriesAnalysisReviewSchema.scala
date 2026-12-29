package momo.api.contracts.seriesanalysis

import io.circe.Json

import momo.api.domain.SeriesReviewStatus

/** Only the public answer, the sources it cites and the player state belong on this route. */
private[api] object SeriesAnalysisReviewSchema:
  import SeriesAnalysisResponseSchemas.{TextSchema, objectSchema}

  private def arrayOf(items: Json, minimum: Int): Json = Json.obj(
    "type" -> Json.fromString("array"),
    "items" -> items,
    "minItems" -> Json.fromInt(minimum),
  )

  private def nullable(value: Json): Json =
    Json.obj("anyOf" -> Json.arr(value, Json.obj("type" -> Json.fromString("null"))))

  private def boundedArray(items: Json, minimum: Int, maximum: Int): Json =
    arrayOf(items, minimum).mapObject(_.add("maxItems", Json.fromInt(maximum)))

  private def vocabulary(values: String*): Json = Json.obj(
    "type" -> Json.fromString("string"),
    "enum" -> Json.fromValues(values.map(Json.fromString)),
  )

  private def textFields(names: String*): List[(String, Json)] =
    names.toList.map(_ -> TextSchema)

  private val count = Json.obj("type" -> Json.fromString("integer"), "minimum" -> Json.fromInt(0))
  private val number = Json.obj("type" -> Json.fromString("number"))
  private val rank = Json.obj(
    "type" -> Json.fromString("integer"),
    "minimum" -> Json.fromInt(1),
    "maximum" -> Json.fromInt(4),
  )
  private val references = arrayOf(TextSchema, 1)
  private val action = objectSchema(
    textFields("when", "goal", "choose", "benefit", "concession", "watch", "switch") :+
      ("refs" -> references)
  )
  private val proposal = objectSchema(textFields(
    "headline",
    "observation",
    "mechanism",
    "reasoning",
    "alternative",
    "question",
    "limitations",
    "check"
  ) ++ List(
    "status" -> vocabulary("proposal"),
    "presentation" -> vocabulary("single", "branch", "tradeoff", "list"),
    "actions" -> arrayOf(action, 1),
    "evidence" -> references,
  ))
  private val hold = objectSchema(textFields("hold", "check") ++ List(
    "status" -> vocabulary("hold"),
    "holdRefs" -> references,
  ))
  private val example = objectSchema(List(
    "kind" -> vocabulary("support", "counter"),
    "matchId" -> TextSchema,
    "matchIndex" -> count,
    "playedAt" -> TextSchema,
    "rank" -> rank,
    "value" -> number,
    "opponentRank" -> nullable(rank),
    "opponentValue" -> nullable(number),
  ))
  private val group = objectSchema(List(
    "label" -> TextSchema,
    "count" -> count,
    "mean" -> nullable(number),
  ))
  private val metricComparison = objectSchema(List(
    "metric" -> vocabulary("R", "D", "M", "S"),
    "decision" -> vocabulary("selected", "tie_break", "weaker", "non_positive", "below_threshold"),
    "favorable" -> count,
    "tied" -> count,
    "unfavorable" -> count,
  ))
  private val revenueRank = objectSchema(List(
    "rank" -> Json.obj(
      "type" -> Json.fromString("number"),
      "minimum" -> Json.fromInt(1),
      "maximum" -> Json.fromInt(4),
      "multipleOf" -> Json.fromBigDecimal(BigDecimal("0.5")),
    ),
    "counts" -> boundedArray(count, 4, 4),
  ))
  private val figure = objectSchema(List(
    "metrics" -> boundedArray(metricComparison, 2, 3),
    "revenueRanks" -> boundedArray(revenueRank, 0, 7),
  ))
  private val citation = objectSchema(
    textFields("id", "label", "comparison", "unit") ++ List(
      "groups" -> boundedArray(group, 0, 2),
      "examples" -> arrayOf(example, 0),
    ),
    optional = List("figure" -> figure),
  )
  val reading: Json = objectSchema(List(
    "readingId" -> TextSchema,
    "answer" -> Json.obj("oneOf" -> Json.arr(proposal, hold)),
    "citations" -> arrayOf(citation, 1),
  ))

  def players(artifact: Json): Json =
    val previous = objectSchema(List(
      "artifact" -> artifact,
      "matchCount" -> count,
      "reading" -> reading,
    ))
    val player = objectSchema(List(
      "memberId" -> TextSchema,
      "status" -> vocabulary(SeriesReviewStatus.values.toList.map(_.wire)*),
      "current" -> nullable(reading),
      "previous" -> nullable(previous),
    ))
    arrayOf(player, 0).mapObject(_.add("maxItems", Json.fromInt(4)))
end SeriesAnalysisReviewSchema

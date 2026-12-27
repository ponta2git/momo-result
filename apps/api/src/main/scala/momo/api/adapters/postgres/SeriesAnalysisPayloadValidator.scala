package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets

import com.networknt.schema.dialect.{Dialect, Dialects}
import com.networknt.schema.keyword.NonValidationKeyword
import com.networknt.schema.serialization.NodeReader
import com.networknt.schema.{InputFormat, OutputFormat, Schema, SchemaLocation}
import io.circe.parser.parse
import io.circe.{Json, JsonNumber, JsonObject}
import tools.jackson.core.JacksonException
import tools.jackson.databind.JsonNode
import tools.jackson.databind.node.JsonNodeFactory

import momo.api.contracts.seriesanalysis.{
  SeriesAnalysisArtifactContract,
  SeriesAnalysisReviewSchema
}
import momo.api.domain.{
  SeriesAnalysisChunkKind,
  SeriesAnalysisChunkRequest,
  SeriesAnalysisDrilldownMetric,
  SeriesAnalysisScope
}
import momo.api.encoding.Utf8

/**
 * Reader-side defense for an immutable, Rust-attested artifact.
 *
 * Rust owns calculation semantics, canonical encoding, and cross-resource consistency before
 * publication. The API deliberately checks only the generated resource shape, portable byte
 * bounds, and the request identity that selects this stored chunk.
 */
private[postgres] object SeriesAnalysisPayloadValidator:
  private val SchemaResourceDirectory = "momo/api/series-analysis-schemas"
  private val OwnerDialect = Dialect
    .builder(Dialects.getDraft202012())
    .keyword(new NonValidationKeyword("x-momo-discriminator"))
    .keyword(new NonValidationKeyword("x-momo-finiteF64"))
    .keyword(new NonValidationKeyword("x-momo-integerToken"))
    .keyword(new NonValidationKeyword("x-momo-maxUtf8Bytes"))
    .keyword(new NonValidationKeyword("x-momo-metricId"))
    .build()
  private val Registry = com.networknt.schema.SchemaRegistry.withDialect(OwnerDialect)
  private val JsonReader = NodeReader.builder().build()
  private val SchemaFiles = SeriesAnalysisArtifactContract.OwnerSchemaFiles
  private val Schemas = SchemaFiles.view.mapValues(loadSchema).toMap
  private lazy val PublicReading =
    Registry.getSchema(SeriesAnalysisReviewSchema.reading.noSpaces, InputFormat.JSON)
  private val MaximumTextBytes = ownerMaximumTextBytes(SchemaFiles.values.toSet)

  private[postgres] def ensureReady(): Unit =
    Schemas.values.foreach(_.initializeValidators())

  def validate(
      json: Json,
      request: SeriesAnalysisChunkRequest,
      sourceMatchRevision: Option[Long],
      artifactSchemaVersion: Int,
  ): Boolean =
    artifactSchemaVersion == SeriesAnalysisArtifactContract.ArtifactSchemaVersion &&
      stringsWithinOwnerBounds(json) &&
      validateShape(json, request.kind) &&
      payloadIdentityMatches(json, request, sourceMatchRevision)

  /** JSON Schema maxLength counts code points, while the producer contract bounds UTF-8 bytes. */
  private def stringsWithinOwnerBounds(json: Json): Boolean = json.arrayOrObject(
    json.asString.forall(Utf8.length(_) <= MaximumTextBytes),
    _.forall(stringsWithinOwnerBounds),
    fields =>
      fields.toIterable.forall { case (key, value) =>
        Utf8.length(key) <= MaximumTextBytes && stringsWithinOwnerBounds(value)
      },
  )

  private def loadSchema(fileName: String): Schema =
    val resourcePath = s"$SchemaResourceDirectory/$fileName"
    val _ = Option(getClass.getResource(s"/$resourcePath")).getOrElse(
      sys.error(s"Series analysis resource schema is missing: $resourcePath")
    )
    val schema = Registry.getSchema(SchemaLocation.of(s"classpath:$resourcePath"))
    schema.initializeValidators()
    schema

  /**
   * Rust owns interpretation. An action can only narrow its answer's evidence, and
   * every linked example must belong to the publication being shown, even on fallback.
   */
  def validReading(json: Json, matchCount: Int, revisions: Map[String, Long]): Boolean =
    stringsWithinOwnerBounds(json) && conforms(json, PublicReading) && {
      val root = json.hcursor
      val answer = root.downField("answer")
      val citations = root.get[List[Json]]("citations").getOrElse(Nil)
      val ids = citations.flatMap(_.hcursor.get[String]("id").toOption)
      val refs = answer.get[List[String]]("evidence").orElse(answer.get[List[String]]("holdRefs"))
        .getOrElse(Nil)
      val evidence = refs.toSet
      val actions = answer.get[List[Json]]("actions").getOrElse(Nil)
      evidence.nonEmpty && refs.size == evidence.size && ids.size == evidence.size &&
      ids.toSet == evidence && actions.forall { action =>
        val selected = action.hcursor.get[List[String]]("refs").getOrElse(Nil)
        selected.nonEmpty && selected.distinct.size == selected.size && selected.forall(evidence)
      } && citations.forall { citation =>
        citation.hcursor.get[List[Json]]("examples").exists(_.forall { example =>
          val row = example.hcursor
          row.get[String]("matchId").exists(revisions.contains) &&
          row.get[Int]("matchIndex").exists(index => index > 0 && index <= matchCount)
        })
      }
    }

  private def validateShape(json: Json, kind: SeriesAnalysisChunkKind): Boolean =
    conforms(json, Schemas(kind))

  private def conforms(json: Json, schema: Schema): Boolean =
    try schema.validate(json.foldWith(SchemaTree), OutputFormat.BOOLEAN).booleanValue()
    catch case _: JacksonException => false

  /** Share the bounded Circe tree's strings with the temporary schema tree. */
  private object SchemaTree extends Json.Folder[JsonNode]:
    private val factory = JsonNodeFactory.instance
    // A signed Double with 17 significant digits, decimal point and signed exponent (E-324).
    private val MaximumDoubleTextLength = 24

    override def onNull: JsonNode = factory.nullNode()
    override def onBoolean(value: Boolean): JsonNode = factory.booleanNode(value)
    override def onString(value: String): JsonNode = factory.stringNode(value)

    override def onNumber(value: JsonNumber): JsonNode =
      // Never round a high-precision token into a valid schema range. Use the schema reader
      // unless the original spelling can be reproduced exactly by a primitive number.
      val token = value.toString
      token.toIntOption match
        case Some(n) => factory.numberNode(n)
        case None if token.length <= MaximumDoubleTextLength && token.contains('.') =>
          val n = value.toDouble
          if n.toString == token then factory.numberNode(n)
          else JsonReader.readTree(token, InputFormat.JSON)
        case None => JsonReader.readTree(token, InputFormat.JSON)

    override def onArray(values: Vector[Json]): JsonNode =
      val array = factory.arrayNode(values.size)
      values.foreach(value => array.add(value.foldWith(this)))
      array

    override def onObject(fields: JsonObject): JsonNode =
      val obj = factory.objectNode()
      fields.toIterable.foreach { case (key, value) =>
        obj.set(key, value.foldWith(this))
      }
      obj

  private def payloadIdentityMatches(
      json: Json,
      request: SeriesAnalysisChunkRequest,
      sourceMatchRevision: Option[Long],
  ): Boolean = json.asObject.exists { value =>
    val scopeMatches = value("scope").exists(payloadScopeMatches(_, request.scope))
    request.kind match
      case SeriesAnalysisChunkKind.Aggregate | SeriesAnalysisChunkKind.Review => scopeMatches
      case SeriesAnalysisChunkKind.Achievements =>
        scopeMatches && value("gameTitleId").flatMap(_.asString).contains(request.gameTitleId.value)
      case SeriesAnalysisChunkKind.OutlookSummary | SeriesAnalysisChunkKind.OutlookReference =>
        val titleMatches = value("source").exists(
          _.hcursor.get[String]("gameTitleId").contains(request.gameTitleId.value)
        )
        val memberMatches = request.kind != SeriesAnalysisChunkKind.OutlookReference ||
          request.memberId.exists(id => value("memberId").flatMap(_.asString).contains(id.value))
        scopeMatches && titleMatches && memberMatches
      case SeriesAnalysisChunkKind.Drilldown =>
        val memberMatches = request.memberId.exists(expected =>
          value("player").flatMap(singleMemberId).contains(expected.value)
        )
        val metricKind = request.metric.map {
          case SeriesAnalysisDrilldownMetric.RankAverageHistory => "rank_average_history"
          case SeriesAnalysisDrilldownMetric.PlayOrderRankHistory => "play_order_rank_history"
          case SeriesAnalysisDrilldownMetric.ExpectedRankGapEvidence =>
            "expected_rank_gap_evidence"
        }
        val kindMatches = metricKind.exists(expected =>
          value("payload").flatMap(_.hcursor.get[String]("kind").toOption).contains(expected)
        )
        scopeMatches && memberMatches && kindMatches
      case SeriesAnalysisChunkKind.MatchContext =>
        val matchMatches = request.matchId.exists(expected =>
          value("matchId").flatMap(_.asString).contains(expected.value)
        )
        val revisionMatches = sourceMatchRevision.exists(expected =>
          value("sourceMatchRevision").flatMap(_.asString).contains(expected.toString)
        )
        scopeMatches && matchMatches && revisionMatches
  }

  private def payloadScopeMatches(json: Json, expected: SeriesAnalysisScope): Boolean =
    json.asObject.exists { value =>
      value("kind").flatMap(_.asString).contains(expected.kind) &&
      value("seasonMasterId").flatMap(_.asString) == expected.seasonMasterId.map(_.value) &&
      value("mapMasterId").flatMap(_.asString) == expected.mapMasterId.map(_.value)
    }

  private def singleMemberId(json: Json): Option[String] =
    json.hcursor.get[String]("memberId").toOption.filter(_.nonEmpty)

  private def ownerMaximumTextBytes(fileNames: Set[String]): Int =
    val bounds = fileNames.flatMap(fileName => annotationValues(loadSchemaDocument(fileName)))
    bounds.toList match
      case maximum :: Nil if maximum > 0 => maximum
      case _ => sys.error("Series analysis owner schemas disagree on x-momo-maxUtf8Bytes")

  private def annotationValues(json: Json): Set[Int] = json.arrayOrObject(
    Set.empty,
    _.flatMap(annotationValues).toSet,
    fields =>
      fields("x-momo-maxUtf8Bytes").flatMap(_.asNumber).flatMap(_.toInt).toSet ++
        fields.values.flatMap(annotationValues),
  )

  private def loadSchemaDocument(fileName: String): Json =
    val resourcePath = s"$SchemaResourceDirectory/$fileName"
    val stream = resource(resourcePath)
    try
      parse(new String(stream.readAllBytes(), StandardCharsets.UTF_8))
        .fold(
          error =>
            sys.error(s"Invalid Series analysis resource schema $resourcePath: $error"),
          identity
        )
    finally stream.close()

  private def resource(resourcePath: String): java.io.InputStream = Option(
    getClass.getResourceAsStream(s"/$resourcePath")
  ).getOrElse(sys.error(s"Series analysis resource schema is missing: $resourcePath"))

end SeriesAnalysisPayloadValidator

package momo.api.contracts.seriesanalysis

import java.nio.charset.StandardCharsets

import io.circe.parser.parse
import io.circe.{Json, JsonObject}

import momo.api.domain.{
  MatchNoteBody,
  SeriesAnalysisChunkKind,
  SeriesAnalysisDrilldownMetric,
  SeriesAnalysisMatchContextExclusion
}

private[api] object SeriesAnalysisResponseSchemas:
  private val SchemaResourceDirectory = "/momo/api/series-analysis-schemas"
  private val Draft202012 = "https://json-schema.org/draft/2020-12/schema"

  private[seriesanalysis] val TextSchema = Json.obj(
    "maxLength" -> Json.fromInt(4096),
    "minLength" -> Json.fromInt(1),
    "type" -> Json.fromString("string"),
    "x-momo-maxUtf8Bytes" -> Json.fromInt(4096),
  )
  private val DisplayNameSchema = Json.obj(
    "minLength" -> Json.fromInt(1),
    "type" -> Json.fromString("string"),
  )
  private val NoteSchema = Json.obj("anyOf" -> Json.arr(
    Json.obj(
      "maxLength" -> Json.fromInt(MatchNoteBody.MaximumCodePoints),
      "minLength" -> Json.fromInt(1),
      "type" -> Json.fromString("string"),
    ),
    Json.obj("type" -> Json.fromString("null")),
  ))
  private val ArtifactSchema: Json = objectSchema(
    List(
      "algorithmVersion" -> TextSchema,
      "artifactId" -> TextSchema,
      "artifactSchemaVersion" -> Json.obj(
        "const" -> Json.fromInt(SeriesAnalysisArtifactContract.ArtifactSchemaVersion),
        "type" -> Json.fromString("integer"),
      ),
      "gameTitleId" -> TextSchema,
      "inputRevision" -> Json.obj(
        "pattern" -> Json.fromString("^(0|[1-9][0-9]*)$"),
        "type" -> Json.fromString("string"),
      ),
      "publishedAt" -> TextSchema,
      "radarBasisCreatedAt" ->
        Json.obj("anyOf" -> Json.arr(TextSchema, Json.obj("type" -> Json.fromString("null")))),
      "radarBasisAppliedAt" ->
        Json.obj("anyOf" -> Json.arr(TextSchema, Json.obj("type" -> Json.fromString("null")))),
    )
  )
  private val IncludedSchema = objectSchema(
    List(
      "sourceMatchRevision" -> Json.obj(
        "pattern" -> Json.fromString("^(0|[1-9][0-9]*)$"),
        "type" -> Json.fromString("string"),
      ),
      "status" -> Json.obj(
        "const" -> Json.fromString("included"),
        "type" -> Json.fromString("string"),
      ),
    )
  )
  private val ExcludedInclusionSchema = objectSchema(
    List(
      "status" -> Json.obj(
        "enum" -> Json.arr(
          SeriesAnalysisMatchContextExclusion.values.map(value => Json.fromString(value.wire))*
        ),
        "type" -> Json.fromString("string"),
      )
    )
  )

  val drilldown: Resource = Resource(
    "drilldown",
    "drilldown",
    "SeriesAnalysisDrilldownResponse",
    SeriesAnalysisChunkKind.Drilldown,
    "series-analysis-drilldown-response-v2.schema.json",
  )
  val matchContext: Resource = Resource(
    "match-context",
    "matchContext",
    "SeriesAnalysisMatchContextResponse",
    SeriesAnalysisChunkKind.MatchContext,
    "series-analysis-match-context-response-v3.schema.json",
  )
  val aggregateV5: Resource = Resource(
    "aggregate",
    "aggregateV5",
    "SeriesAnalysisAggregateV5Response",
    SeriesAnalysisChunkKind.Aggregate,
    "series-analysis-aggregate-response-v5.schema.json",
  )
  val reviewV3: Resource = Resource(
    "review",
    "reviewV3",
    "SeriesAnalysisReviewV3Response",
    SeriesAnalysisChunkKind.Review,
    "series-analysis-review-response-v3.schema.json",
  )

  val outlookSummary: Resource = Resource(
    "outlook-summary",
    "outlookSummary",
    "SeriesAnalysisOutlookSummaryResponse",
    SeriesAnalysisChunkKind.OutlookSummary,
    "series-analysis-outlook-summary-response-v1.schema.json",
  )
  val outlookWindow: Resource = Resource(
    "outlook-window",
    "outlookWindow",
    "SeriesAnalysisOutlookWindowResponse",
    SeriesAnalysisChunkKind.OutlookReference,
    "series-analysis-outlook-window-response-v1.schema.json",
  )
  val outlookExamples: Resource = Resource(
    "outlook-examples",
    "outlookExamples",
    "SeriesAnalysisOutlookExamplesResponse",
    SeriesAnalysisChunkKind.OutlookReference,
    "series-analysis-outlook-examples-response-v1.schema.json",
  )

  val achievements: Resource = Resource(
    "achievements",
    "achievements",
    "SeriesAnalysisAchievementsResponse",
    SeriesAnalysisChunkKind.Achievements,
    "series-analysis-achievements-response-v1.schema.json",
  )

  val resources: List[Resource] =
    List(
      aggregateV5,
      reviewV3,
      drilldown,
      matchContext,
      outlookSummary,
      outlookWindow,
      outlookExamples,
      achievements,
    )

  def schemaFor(resource: Resource): Json =
    val registered = resources.find(_.componentName == resource.componentName).getOrElse(
      sys.error(s"Unknown series analysis response component: ${resource.componentName}")
    )
    if registered ne resource then
      sys.error(s"Conflicting series analysis response component: ${resource.componentName}")
    val owner = loadSchema(SeriesAnalysisArtifactContract.OwnerSchemaFiles(resource.chunkKind))
    val response =
      if resource.chunkKind == SeriesAnalysisChunkKind.MatchContext then
        matchContextResponseSchema(owner)
      else if resource eq reviewV3 then
        responseSchema(objectSchema(List(
          "schemaVersion" -> requiredProperty(owner, "schemaVersion", "review"),
          "scope" -> requiredProperty(owner, "scope", "review"),
          "players" -> SeriesAnalysisReviewSchema.players(ArtifactSchema),
        )))
      else if resource eq outlookWindow then responseSchema(outlookWindowSchema(owner))
      else if resource eq outlookExamples then responseSchema(outlookExamplesSchema(owner))
      else if resource eq achievements then achievementResponseSchema(owner)
      else if resource eq drilldown then responseSchema(evidenceNoteSchema(owner))
      else responseSchema(owner)
    withMetadata(response, resource)

  final case class Resource private[seriesanalysis] (
      pathSegment: String,
      kind: String,
      componentName: String,
      chunkKind: SeriesAnalysisChunkKind,
      outputFile: String,
  )

  private def responseSchema(owner: Json): Json =
    val memberHydrated = addMemberDisplayNames(owner)
    mapBranches(memberHydrated)(addResponseEnvelope)

  private def achievementResponseSchema(owner: Json): Json =
    def project(value: Json): Json = value.arrayOrObject(
      value,
      values => Json.fromValues(values.map(project)),
      fields =>
        val nested =
          Json.fromJsonObject(JsonObject.fromIterable(fields.toIterable.map((key, child) =>
            key -> project(child)
          )))
        fields("properties").flatMap(_.asObject) match
          case Some(properties) if properties.contains("achievementId") =>
            addProperty(
              addProperty(nested, "name", DisplayNameSchema, "achievement item"),
              "notes",
              Json.obj("type" -> Json.fromString("string")),
              "achievement item"
            )
          case Some(properties)
              if properties.contains("claimId") && properties.contains("matchId") =>
            val boolean = Json.obj("type" -> Json.fromString("boolean"))
            addProperty(
              addProperty(nested, "matchAvailable", boolean, "achievement proof"),
              "heldEventAvailable",
              boolean,
              "achievement proof"
            )
          case _ => nested,
    )
    addProperty(
      responseSchema(project(owner)),
      "maps",
      Json.obj(
        "type" -> Json.fromString("array"),
        "items" ->
          objectSchema(List("mapMasterId" -> TextSchema, "displayName" -> DisplayNameSchema)),
      ),
      "achievements response"
    )

  /** Evidence rows carry the saved match note that the API adds after payload validation. */
  private def evidenceNoteSchema(owner: Json): Json = mapBranches(owner) { branch =>
    if !branch.hcursor.get[String]("x-momo-metricId")
        .contains(SeriesAnalysisDrilldownMetric.ExpectedRankGapEvidence.id)
    then branch
    else
      val payload = requiredProperty(branch, "payload", "evidence drilldown")
      val hydrated = List("above", "below").foldLeft(payload) { (current, side) =>
        val rows = requiredProperty(current, side, "evidence payload")
        val row = objectValue(rows, "evidence rows")("items")
          .getOrElse(sys.error("Series analysis evidence rows have no item schema."))
        replaceProperty(
          current,
          side,
          rows.mapObject(_.add("items", addProperty(row, "note", NoteSchema, "evidence row"))),
          "evidence payload",
        )
      }
      replaceProperty(branch, "payload", hydrated, "evidence drilldown")
  }

  private def outlookReferenceFields(owner: Json): List[(String, Json)] =
    List("schemaVersion", "scope", "source", "memberId")
      .map(name => name -> requiredProperty(owner, name, "outlook reference"))

  private def outlookWindowSchema(owner: Json): Json =
    val window = requiredProperty(owner, "bestWindows", "outlook reference")
      .hcursor.downField("items").focus.getOrElse(sys.error("Outlook window schema is missing."))
    objectSchema(outlookReferenceFields(owner) ++ List(
      "windowSize" -> Json.obj(
        "type" -> Json.fromString("integer"),
        "minimum" -> Json.fromInt(1),
        "maximum" -> Json.fromInt(1000)
      ),
      "status" -> Json.obj(
        "type" -> Json.fromString("string"),
        "enum" -> Json.arr(Json.fromString("available"), Json.fromString("insufficient"))
      ),
      "window" ->
        Json.obj("anyOf" -> Json.arr(window, Json.obj("type" -> Json.fromString("null")))),
    ))

  private def outlookExamplesSchema(owner: Json): Json = objectSchema(
    outlookReferenceFields(owner) :+
      ("examples" -> requiredProperty(owner, "examples", "outlook reference"))
  )

  // The API and the JSON projection share the same public match fields. New owner fields
  // stay private unless the reader explicitly publishes them.
  private[api] val matchFields =
    List("features", "focusedItemIds", "matchIndex", "playedAt", "players")
  private[api] val matchPlayerFields = List(
    "memberId",
    "rank",
    "previousRank",
    "revenueAssetRate",
    "revenueManYen",
    "revenueRank",
    "totalAssetsManYen",
    "cumulativeAverageAfter",
    "cumulativeAverageBefore",
    "cumulativeAverageDelta",
    "cumulativeAverageDirection"
  )

  private def matchContextResponseSchema(owner: Json): Json =
    def select(value: Json, keys: List[String]): Json = objectSchema(
      keys.map(name => name -> requiredProperty(value, name, "match context"))
    )
    val matched = select(requiredProperty(owner, "match", "match context"), matchFields)
    val players = requiredProperty(matched, "players", "match")
    val playerSchema = objectValue(players, "players")("items")
      .getOrElse(sys.error("Match player schema is missing."))
    val publicPlayers = players.mapObject(_.add("items", select(playerSchema, matchPlayerFields)))
    val publicMatch = replaceProperty(matched, "players", publicPlayers, "match")
    val includedBase = replaceProperty(owner, "match", publicMatch, "match context").mapObject(
      _.remove("$comment").remove("$id").remove("$schema")
    )
    val includedEnvelope = addResponseEnvelope(addMemberDisplayNames(includedBase))
    val withoutRevision = removeProperty(
      includedEnvelope,
      "sourceMatchRevision",
      "included match context",
    )
    val matchSchema = requiredProperty(withoutRevision, "match", "included match context")
    val withOwner = replaceProperty(
      withoutRevision,
      "match",
      addProperty(matchSchema, "ownerMemberId", TextSchema, "included match"),
      "included match context",
    )
    val included = addProperty(
      withOwner,
      "inclusion",
      IncludedSchema,
      "included match context",
    )
    val excludedScope = mapBranches(
      requiredProperty(owner, "scope", "match-context owner")
    )(branch =>
      removeProperty(
        addProperty(branch, "displayName", DisplayNameSchema, "excluded scope"),
        "matchCount",
        "excluded scope",
      )
    )
    val excluded = objectSchema(
      List(
        "artifact" -> ArtifactSchema,
        "inclusion" -> ExcludedInclusionSchema,
        "match" -> Json.obj("type" -> Json.fromString("null")),
        "matchId" -> requiredProperty(owner, "matchId", "match-context owner"),
        "schemaVersion" -> requiredProperty(
          owner,
          "schemaVersion",
          "match-context owner",
        ),
        "scope" -> excludedScope,
      )
    )
    Json.obj("oneOf" -> Json.arr(included, excluded))

  private def addMemberDisplayNames(value: Json): Json = value.arrayOrObject(
    value,
    values => Json.fromValues(values.map(addMemberDisplayNames)),
    fields =>
      val nested = JsonObject.fromIterable(
        fields.toIterable.map { case (key, child) => key -> addMemberDisplayNames(child) }
      )
      nested("properties").flatMap(_.asObject) match
        case Some(mapProperties) if mapProperties.keys.toSet == Set("mapMasterId", "matchCount") =>
          addProperty(
            Json.fromJsonObject(nested),
            "displayName",
            Json.obj("anyOf" ->
              Json.arr(DisplayNameSchema, Json.obj("type" -> Json.fromString("null")))),
            "map count"
          )
        case Some(memberProperties) if memberProperties.contains("memberId") =>
          val memberSchema = Json.fromJsonObject(nested)
          if !required(memberSchema, "member object").contains("memberId") then
            sys.error("Series analysis memberId is not required in a projected member object.")
          addProperty(
            memberSchema,
            "displayName",
            DisplayNameSchema,
            "member object",
          )
        case _ => Json.fromJsonObject(nested),
  )

  private def addResponseEnvelope(schema: Json): Json =
    val withArtifact = addProperty(schema, "artifact", ArtifactSchema, "response root")
    val scope = requiredProperty(withArtifact, "scope", "response root")
    val hydratedScope = mapBranches(scope)(branch =>
      addProperty(branch, "displayName", DisplayNameSchema, "response scope")
    )
    replaceProperty(withArtifact, "scope", hydratedScope, "response root")

  private def addProperty(
      schema: Json,
      field: String,
      fieldSchema: Json,
      context: String,
  ): Json =
    val schemaObject = objectValue(schema, context)
    val currentProperties = properties(schema, context)
    if currentProperties.contains(field) then
      sys.error(s"Series analysis $context already contains projected field: $field")
    val updated = schemaObject.add(
      "properties",
      Json.fromJsonObject(currentProperties.add(field, fieldSchema)),
    )
    withRequired(Json.fromJsonObject(updated), required(schema, context) :+ field)

  private def replaceProperty(
      schema: Json,
      field: String,
      fieldSchema: Json,
      context: String,
  ): Json =
    val schemaObject = objectValue(schema, context)
    val currentProperties = properties(schema, context)
    if !currentProperties.contains(field) then
      sys.error(s"Series analysis $context is missing projected field: $field")
    Json.fromJsonObject(
      schemaObject.add(
        "properties",
        Json.fromJsonObject(currentProperties.add(field, fieldSchema)),
      )
    )

  private def removeProperty(schema: Json, field: String, context: String): Json =
    val schemaObject = objectValue(schema, context)
    val currentProperties = properties(schema, context)
    if !currentProperties.contains(field) then
      sys.error(s"Series analysis $context is missing removable field: $field")
    val currentRequired = required(schema, context)
    if !currentRequired.contains(field) then
      sys.error(s"Series analysis $context field is not required: $field")
    val updated = schemaObject.add(
      "properties",
      Json.fromJsonObject(currentProperties.remove(field)),
    )
    withRequired(
      Json.fromJsonObject(updated),
      currentRequired.filterNot(_ == field),
    )

  private def mapBranches(schema: Json)(transform: Json => Json): Json =
    val schemaObject = objectValue(schema, "schema branch")
    schemaObject("oneOf") match
      case None => transform(schema)
      case Some(value) =>
        val branches = value.asArray.getOrElse(
          sys.error("Series analysis schema oneOf is not an array.")
        )
        Json.fromJsonObject(
          schemaObject.add("oneOf", Json.fromValues(branches.map(transform)))
        )

  private def properties(schema: Json, context: String): JsonObject =
    objectValue(schema, context)("properties").flatMap(_.asObject).getOrElse(
      sys.error(s"Series analysis $context has no object properties.")
    )

  private def required(schema: Json, context: String): Vector[String] =
    objectValue(schema, context)("required").flatMap(_.asArray).getOrElse(
      sys.error(s"Series analysis $context has no required list.")
    ).map(
      _.asString.getOrElse(
        sys.error(s"Series analysis $context has a non-string required field.")
      )
    )

  private def requiredProperty(
      schema: Json,
      field: String,
      context: String,
  ): Json =
    if !required(schema, context).contains(field) then
      sys.error(s"Series analysis $context property is not required: $field")
    properties(schema, context)(field).getOrElse(
      sys.error(s"Series analysis $context is missing property: $field")
    )

  private def objectValue(value: Json, context: String): JsonObject = value.asObject.getOrElse(
    sys.error(s"Series analysis $context is not an object schema.")
  )

  private def withRequired(schema: Json, fields: Vector[String]): Json = schema.mapObject(
    _.add("required", Json.fromValues(fields.map(Json.fromString)))
  )

  private def withMetadata(schema: Json, resource: Resource): Json = schema.mapObject(
    _.add(
      "$comment",
      Json.fromString(
        "Generated by the API OpenAPI projection from the Rust-owned artifact schema; do not edit by hand."
      ),
    ).add(
      "$id",
      Json.fromString(s"https://momo-result.local/schemas/${resource.outputFile}"),
    ).add("$schema", Json.fromString(Draft202012)).add(
      "x-momo-series-analysis-resource-kind",
      Json.fromString(resource.kind),
    )
  )

  private[seriesanalysis] def objectSchema(fields: List[(String, Json)]): Json =
    objectSchema(fields, Nil)

  private[seriesanalysis] def objectSchema(
      fields: List[(String, Json)],
      optional: List[(String, Json)],
  ): Json = Json.obj(
    "additionalProperties" -> Json.False,
    "properties" -> Json.obj((fields ++ optional)*),
    "required" -> Json.fromValues(fields.map((name, _) => Json.fromString(name))),
    "type" -> Json.fromString("object"),
  )

  private def loadSchema(fileName: String): Json =
    val resourcePath = s"$SchemaResourceDirectory/$fileName"
    val source = Option(getClass.getResourceAsStream(resourcePath)).getOrElse(
      sys.error(s"Series analysis owner schema is missing: $resourcePath")
    )
    try
      parse(new String(source.readAllBytes(), StandardCharsets.UTF_8)).fold(
        error => sys.error(s"Invalid series analysis owner schema $fileName: ${error.message}"),
        identity,
      )
    finally source.close()

package momo.api.adapters.postgres

import java.util.UUID

import cats.syntax.all.*
import io.circe.{Json, JsonObject}
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.domain.ids.GameTitleId
import momo.api.errors.{AppError, AppException}

private[postgres] final case class AchievementDisplayMetadata(
    items: Map[String, (String, String, Int)],
    maps: List[(String, String)],
    matches: Set[String],
    events: Set[String],
)

private[postgres] object PostgresAchievementDisplayOps:
  final case class References(
      itemIds: List[UUID],
      mapIds: List[String],
      matchIds: List[String],
      eventIds: List[String],
  )

  def references(payload: Json): Either[AppError, References] =
    def rows(value: Json, field: String): Vector[Json] =
      value.asObject.flatMap(_(field)).flatMap(_.asArray).getOrElse(Vector.empty)
    def text(value: Json, field: String): Option[String] =
      value.asObject.flatMap(_(field)).flatMap(_.asString)

    val items = rows(payload, "items")
    items.iterator.flatMap(text(_, "achievementId")).distinct.toList.traverse(value =>
      Either.catchNonFatal(UUID.fromString(value))
        .leftMap(_ => AppError.Internal("Invalid achievement identifier in artifact."))
    ).map { itemIds =>
      val matches = Set.newBuilder[String]
      val events = Set.newBuilder[String]
      for
        item <- items
        player <- rows(item, "players")
        proof <- rows(player, "proofs")
      do
        text(proof, "matchId").foreach(matches += _)
        text(proof, "heldEventId").foreach(events += _)
      val mapIds =
        rows(payload, "summaries").iterator.flatMap(text(_, "mapMasterId")).distinct.toList
      References(itemIds, mapIds, matches.result().toList, events.result().toList)
    }

  def read(title: GameTitleId, refs: References)(using ids: PostgresIdentities)
      : ConnectionIO[AchievementDisplayMetadata] =
    for
      items <- sql"""SELECT i.id::text,
        CASE WHEN s.item_id IS NULL THEN i.name ELSE s.snapshot->'definition'->>'name' END,
        CASE WHEN s.item_id IS NULL THEN i.notes ELSE s.snapshot->'definition'->>'notes' END,
        i.sort_order
        FROM achievement_items i LEFT JOIN achievement_retired_snapshots s ON s.item_id = i.id
        WHERE i.id = ANY(${refs.itemIds.toArray}) AND i.game_title_id = ${ids.lookup(
          Entity.GameTitles,
          title.value
        )}
      """.query[(String, String, String, Int)].to[List]
      _ <- if items.size == refs.itemIds.size then ().pure[ConnectionIO]
      else
        new AppException(AppError.Internal("Achievement display metadata is unavailable."))
          .raiseError[ConnectionIO, Unit]
      maps <- if refs.mapIds.isEmpty then List.empty[(String, String)].pure[ConnectionIO]
      else
        PostgresReadBudget.guardedRows[(String, String)](
          sql"""SELECT ${PostgresSeriesAnalysisScopeOps.mapNameColumns("m")} FROM map_masters m
          WHERE ${ids.retainedIn("m", "id", refs.mapIds)}
            AND m.game_title_id = ${ids.lookup(Entity.GameTitles, title.value)}
        """,
          refs.mapIds.size,
          "Achievement map display names"
        )
      matches <- if refs.matchIds.isEmpty then List.empty[String].pure[ConnectionIO]
      else
        sql"SELECT ${ids.wireId("m")} FROM matches m WHERE ${ids.retainedIn("m", "id", refs.matchIds)}"
          .query[String].to[List]
      events <- if refs.eventIds.isEmpty then List.empty[String].pure[ConnectionIO]
      else
        sql"SELECT ${ids.wireId("e")} FROM held_events e WHERE ${ids.retainedIn("e", "id", refs.eventIds)}"
          .query[String].to[List]
      mapNames = maps.toMap
    yield AchievementDisplayMetadata(
      items.map((id, name, notes, order) => id -> (name, notes, order)).toMap,
      refs.mapIds.map(id => id -> mapNames.getOrElse(id, "削除済みマップ")),
      matches.toSet,
      events.toSet,
    )

  def hydrate(value: Json, metadata: AchievementDisplayMetadata): Json =
    def children(json: Json): Json = json.arrayOrObject(
      json,
      values => Json.fromValues(values.map(children)),
      fields =>
        val nested =
          JsonObject.fromIterable(fields.toIterable.map((key, child) => key -> children(child)))
        val named = fields("achievementId").flatMap(_.asString).flatMap(metadata.items.get) match
          case Some((name, notes, _)) =>
            nested.add("name", Json.fromString(name)).add("notes", Json.fromString(notes))
          case None => nested
        val linked =
          if fields.contains("claimId") && fields.contains("matchId") &&
            fields.contains("heldEventId")
          then
            named.add(
              "matchAvailable",
              Json.fromBoolean(
                fields("matchId").flatMap(_.asString).exists(metadata.matches.contains)
              )
            )
              .add(
                "heldEventAvailable",
                Json.fromBoolean(
                  fields("heldEventId").flatMap(_.asString).exists(metadata.events.contains)
                )
              )
          else named
        Json.fromJsonObject(linked),
    )
    children(value).mapObject { fields =>
      val ordered = fields("items").flatMap(_.asArray).map(_.sortBy { item =>
        val id = item.hcursor.get[String]("achievementId").getOrElse("")
        (metadata.items.get(id).map(_._3).getOrElse(Int.MaxValue), id)
      })
      val sorted = ordered.fold(fields)(items => fields.add("items", Json.fromValues(items)))
      sorted.add(
        "maps",
        Json.fromValues(metadata.maps.map((id, name) =>
          Json.obj("mapMasterId" -> Json.fromString(id), "displayName" -> Json.fromString(name))
        ))
      )
    }

package momo.api.util

import java.util.UUID

object IdempotencyKey:
  /** Align durable operation hashes with the UUID replay store. Preserve legacy keys verbatim. */
  def canonical(value: String): String = UuidSpelling.uuid(value).fold(value)(_.toString)

private[api] object UuidSpelling:
  private val HexGroups = "[0-9a-fA-F]{4}(?:-?[0-9a-fA-F]{4}){7}"
  val UuidPattern: String = s"^(?:$HexGroups|\\{$HexGroups\\})$$"
  private val AcceptedUuid = UuidPattern.r

  /** PostgreSQL's accepted spellings, without Java UUID.fromString's short-group extension. */
  def uuid(value: String): Option[UUID] = Option.when(AcceptedUuid.matches(value)) {
    val hex = value.replace("{", "").replace("}", "").replace("-", "")
    UUID.fromString(
      s"${hex.take(8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.drop(20)}"
    )
  }

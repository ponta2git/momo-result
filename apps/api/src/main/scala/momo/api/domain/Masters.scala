package momo.api.domain

import java.time.Instant

import momo.api.domain.ids.*

/**
 * Master IDs are the stable external identifiers. The PostgreSQL adapters resolve them to
 * storage keys. `displayOrder` controls the order in which the UI lists each catalog.
 */
final case class GameTitle(
    id: GameTitleId,
    name: String,
    layoutFamily: String,
    displayOrder: Int,
    createdAt: Instant,
)

final case class MapMaster(
    id: MapMasterId,
    gameTitleId: GameTitleId,
    name: String,
    displayOrder: Int,
    createdAt: Instant,
)

final case class SeasonMaster(
    id: SeasonMasterId,
    gameTitleId: GameTitleId,
    name: String,
    displayOrder: Int,
    createdAt: Instant,
)

/**
 * MVP では 6 項目固定（`requirements/base.md` §8.3）。 `key` は英語 snake_case（destination, plus_station,
 * ...）で、 ドメイン層の `IncidentCounts` の各フィールドと 1:1 対応する。
 */
final case class IncidentMaster(
    id: IncidentMasterId,
    key: String,
    displayName: String,
    displayOrder: Int,
    createdAt: Instant,
)

final case class MemberAlias(
    id: MemberAliasId,
    memberId: MemberId,
    alias: String,
    createdAt: Instant,
)

/**
 * Login account for momo-result. `playerMemberId` is nullable because some accounts can
 * edit records without being one of the current four game participants.
 */
final case class LoginAccount(
    id: AccountId,
    discordUserId: UserId,
    displayName: String,
    playerMemberId: Option[MemberId],
    loginEnabled: Boolean,
    role: AccountRole,
    createdAt: Instant,
    updatedAt: Instant,
)

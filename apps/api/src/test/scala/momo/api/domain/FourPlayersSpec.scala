package momo.api.domain

import munit.FunSuite

import momo.api.domain.MatchValidationError.*
import momo.api.domain.ids.MemberId
import momo.api.usecases.testing.MatchFixtures

final class FourPlayersSpec extends FunSuite:
  private val allowed = MatchFixtures.allowedMembers(List("m1", "m2", "m3", "m4", "m5"))

  private def player(id: String, order: Int, rank: Int): PlayerResult =
    PlayerResult.unsafeFromInts(
      MemberId.unsafeFromString(id),
      order,
      rank,
      100,
      50,
      IncidentCounts.unsafeFromInts(0, 0, 0, 0, 0, 0),
    )

  private val players = List(
    player("m1", 2, 4),
    player("m2", 3, 1),
    player("m3", 1, 3),
    player("m4", 4, 2),
  )

  private def errors(input: List[PlayerResult])(using munit.Location): Set[MatchValidationError] =
    FourPlayers.fromList(
      input,
      allowed
    ).swap.getOrElse(fail("accepted an invalid lineup")).toNonEmptyList.toList.toSet

  test("preserves input order and sorts by play order independently of rank"):
    val lineup = FourPlayers.fromList(players, allowed).fold(err => fail(err.toString), identity)
    assertEquals(lineup.toList, players)
    assertEquals(lineup.byPlayOrder.map(_.memberId.value), List("m3", "m1", "m2", "m4"))

  test("requires exactly four players"):
    assertEquals(errors(players.take(3)), Set[MatchValidationError](PlayerCountMismatch(3)))

  test("rejects a player outside the allowed set"):
    val unknown = players.updated(0, player("intruder", 2, 4))
    assertEquals(
      errors(unknown),
      Set[MatchValidationError](
        PlayerMemberIdsNotAllowed(unknown.map(_.memberId).toSet, allowed)
      )
    )

  test("rejects a repeated play order even when every rank is distinct"):
    val duplicate = players.updated(3, player("m4", 3, 2))
    assertEquals(errors(duplicate), Set[MatchValidationError](PlayOrdersNotPermutation))

  test("reports both a duplicate member and a duplicate rank"):
    val duplicate = players.updated(3, player("m1", 4, 3))
    assertEquals(
      errors(duplicate),
      Set[MatchValidationError](PlayerMemberIdsNotUnique, RanksNotPermutation)
    )

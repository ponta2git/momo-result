package momo.api.domain

import munit.FunSuite

import momo.api.domain.MatchValidationError.*
import momo.api.domain.ids.*
import momo.api.usecases.testing.MatchFixtures

final class MatchPolicySpec extends FunSuite:
  private val memberValues = List("a", "b", "c", "d")
  private val allowed = MatchFixtures.allowedMembers(memberValues)

  private val happyInput = MatchPolicy.Input(
    heldEventId = HeldEventId.unsafeFromString("e1"),
    matchNoInEvent = 1,
    gameTitleId = GameTitleId.unsafeFromString("title"),
    seasonMasterId = SeasonMasterId.unsafeFromString("season"),
    ownerMemberId = MemberId.unsafeFromString("a"),
    mapMasterId = MapMasterId.unsafeFromString("map"),
    players = MatchFixtures.defaultPlayerInputs(memberValues),
  )

  test("retains the submitted ranks even when assets are equal"):
    val players =
      happyInput.players.reverse.zipWithIndex.map((player, index) => player.copy(rank = index + 1))
    val result = MatchPolicy.validate(happyInput.copy(players = players), allowed)
    val validated = result.fold(errors => fail(errors.toString), identity)
    assertEquals(validated.players.byPlayOrder.map(_.rank.value), List(4, 3, 2, 1))

  test("reports all invalid match and player fields in one validation response"):
    val intruder = MemberId.unsafeFromString("intruder")
    val input = happyInput.copy(
      matchNoInEvent = 0,
      ownerMemberId = intruder,
      players = happyInput.players.take(3) :+
        MatchFixtures.playerInput("d", playOrder = 5, rank = 0)
          .copy(incidents = IncidentCounts.Input(-1, 0, 0, 0, 0, 0)),
    )
    val errors =
      MatchPolicy.validate(input, allowed).swap.getOrElse(fail("accepted invalid fields"))
    assertEquals(
      errors.toNonEmptyList.toList.toSet,
      Set[MatchValidationError](
        MatchNoInEventInvalid(0),
        OwnerMemberIdNotAllowed(intruder, allowed),
        PlayOrderInvalid(5),
        RankInvalid(0),
        IncidentCountInvalid(-1),
      )
    )
    val message = MatchPolicy.toMessage(errors)
    List("matchNoInEvent", "ownerMemberId", "players.playOrder", "players.rank", "incident count")
      .foreach(field => assert(message.contains(field), field))

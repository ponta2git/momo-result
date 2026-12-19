package momo.api.usecases.matchdrafts

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.InMemoryMatchDraftsRepository
import momo.api.domain.ids.*
import momo.api.domain.{MatchDraft, MatchDraftStatus}
import momo.api.errors.AppError
import momo.api.testing.AppErrorAssertions.{assertRight, assertValidationFailed}
import momo.api.usecases.testing.MatchReferences.*

final class CreateMatchDraftSpec extends MomoCatsEffectSuite:
  private val draftId = MatchDraftId.unsafeFromString("draft-create-1")
  private val accountId = AccountId.unsafeFromString("account_ponta")
  private val memberId = Some(MemberId.unsafeFromString("member_ponta"))

  private def create(input: MatchDraftInput)
      : IO[(Either[AppError, MatchDraft], Option[MatchDraft])] =
    for
      refs <- empty
      drafts <- InMemoryMatchDraftsRepository.create[IO]
      service = CreateMatchDraft[IO](
        refs.heldEvents,
        refs.gameTitles,
        refs.mapMasters,
        refs.seasonMasters,
        drafts,
        IO.pure(createdAt),
        IO.pure(draftId),
      )
      result <- service.run(input, accountId, memberId)
      saved <- drafts.find(draftId)
    yield (result, saved)

  test("stores a draft-ready record with the canonical layout and the actual creator"):
    create(blankDraft.copy(layoutFamily = Some(" MoMoTeTsU2 "))).map { (result, saved) =>
      val draft = assertRight(result)
      assertEquals(draft.layoutFamily, Some("momotetsu_2"))
      assertEquals(draft.status, MatchDraftStatus.DraftReady)
      assertEquals(draft.createdByAccountId, accountId)
      assertEquals(draft.createdByMemberId, memberId)
      assertEquals(saved, Some(draft))
    }

  test("rejects invalid layout family keys without creating a draft"):
    create(blankDraft.copy(layoutFamily = Some("World DX"))).map { (result, saved) =>
      assertValidationFailed(result, "layoutFamily")
      assertEquals(saved, None)
    }

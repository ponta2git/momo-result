package momo.api.adapters.postgres

import cats.effect.MonadCancelThrow
import cats.syntax.applicative.*
import org.typelevel.doobie.Transactor
import org.typelevel.doobie.implicits.*

import momo.api.domain.MatchDraftEdit
import momo.api.repositories.{MatchDraftUpdateResult, MatchDraftsRepository}

final class PostgresMatchDraftsRepository[F[_]: MonadCancelThrow](
    transactor: Transactor[F],
    identities: PostgresIdentities = PostgresIdentities.Legacy
) extends MatchDraftsRepository[F]:
  private given PostgresIdentities = identities
  private val delegate: MatchDraftsRepository[F] = MatchDraftsRepository
    .fromAlg(PostgresMatchDrafts.alg, transactor.trans)

  export delegate.{create, find, attachOcrArtifacts}

  override def update(edit: MatchDraftEdit): F[MatchDraftUpdateResult] =
    // Translate expected constraint races only after the complete transaction rolled back.
    delegate.update(edit).exceptSomeSqlState {
      case state if isForeignKeyViolation(state) =>
        MatchDraftUpdateResult.PrerequisitesChanged.pure[F]
    }
end PostgresMatchDraftsRepository

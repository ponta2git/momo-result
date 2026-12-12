package momo.api.adapters.inmemory

import cats.Applicative

import momo.api.domain.ids.MemberId
import momo.api.repositories.MembersRepository

final class InMemoryMembersRepository[F[_]: Applicative](ids: List[MemberId])
    extends MembersRepository[F]:
  private val roster = ids.distinct.sortBy(_.value)

  override def list: F[List[MemberId]] = Applicative[F].pure(roster)
  override def find(id: MemberId): F[Option[MemberId]] = Applicative[F].pure(roster.find(_ == id))

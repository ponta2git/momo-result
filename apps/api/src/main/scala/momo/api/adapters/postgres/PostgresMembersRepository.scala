package momo.api.adapters.postgres

import cats.effect.MonadCancelThrow
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.domain.ids.MemberId
import momo.api.repositories.{MembersAlg, MembersRepository}

object PostgresMembers:
  def alg(using ids: PostgresIdentities): MembersAlg[ConnectionIO] =
    new MembersAlg[ConnectionIO]:
      private val selectIds = fr"SELECT ${ids.wireId("m")} FROM members m"

      override def list: ConnectionIO[List[MemberId]] =
        PostgresReadBudget.rows[MemberId](
          selectIds ++ fr"ORDER BY ${ids.wireId("m")}",
          PostgresReadBudget.CatalogRows,
          "Member catalog"
        )

      override def find(id: MemberId): ConnectionIO[Option[MemberId]] =
        (selectIds ++ fr"WHERE m.id = ${ids.lookup(Entity.Members, id.value)}")
          .query[MemberId].option

end PostgresMembers

final class PostgresMembersRepository[F[_]: MonadCancelThrow](
    transactor: Transactor[F],
    identities: PostgresIdentities = PostgresIdentities.Legacy,
) extends MembersRepository[F]:
  private given PostgresIdentities = identities
  private val delegate: MembersRepository[F] = MembersRepository
    .fromAlg(PostgresMembers.alg, transactor.trans)

  export delegate.*
end PostgresMembersRepository

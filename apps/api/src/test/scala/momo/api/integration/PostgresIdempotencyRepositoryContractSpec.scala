package momo.api.integration

import cats.effect.IO

import momo.api.adapters.postgres.PostgresIdempotencyRepository
import momo.api.repositories.IdempotencyRepository
import momo.api.repositories.contract.IdempotencyRepositoryContract

final class PostgresIdempotencyRepositoryContractSpec
    extends IntegrationSuite with IdempotencyRepositoryContract:

  override protected def freshRepo: IO[IdempotencyRepository[IO]] = IO
    .delay(new PostgresIdempotencyRepository[IO](transactor))
end PostgresIdempotencyRepositoryContractSpec

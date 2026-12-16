package momo.api.integration

import cats.effect.IO

import momo.api.adapters.postgres.PostgresHeldEventsRepository
import momo.api.repositories.HeldEventsRepository
import momo.api.repositories.contract.HeldEventsRepositoryContract

final class PostgresHeldEventsRepositoryContractSpec
    extends IntegrationSuite with HeldEventsRepositoryContract:

  override protected def freshRepo: IO[HeldEventsRepository[IO]] = IO
    .delay(new PostgresHeldEventsRepository[IO](transactor))

package momo.api.adapters.postgres

import org.typelevel.doobie.ConnectionIO
import org.typelevel.doobie.implicits.*

/**
 * Existing installations may not yet have the separate insight ledger. Never accept requests
 * against a partially installed ledger, even when the original storage tables already exist.
 */
private[postgres] object PostgresInsightSchema:
  val ConfigKey = "review-insight-v2"

  val available: ConnectionIO[Boolean] = sql"""
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = to_regclass('public.series_insight_requests')
        AND tgname = 'insight_intake_guard' AND tgenabled IN ('O','A')
    ) AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = to_regclass('public.series_insight_batches')
        AND tgname = 'insight_batch_admission' AND tgenabled IN ('O','A')
    )
  """.query[Boolean].unique

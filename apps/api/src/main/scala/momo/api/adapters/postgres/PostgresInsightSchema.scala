package momo.api.adapters.postgres

import org.typelevel.doobie.ConnectionIO
import org.typelevel.doobie.implicits.*

import momo.api.domain.SeriesInsight.Controls
import momo.api.util.Sha256

/**
 * Existing installations may not yet have the separate insight ledger. Never accept requests
 * against a partially installed ledger, even when the original storage tables already exist.
 */
private[postgres] object PostgresInsightSchema:
  val ConfigKey = "review-insight-v12"
  private val PreviousKeys = Set(
    "review-insight-v2",
    "review-insight-v3",
    "review-insight-v4",
    "review-insight-v5",
    "review-insight-v6",
    "review-insight-v7",
    "review-insight-v8",
    "review-insight-v9",
    "review-insight-v10",
    "review-insight-v11"
  )

  def upgradeAvailable(key: String, flags: Controls): Boolean =
    PreviousKeys.contains(key) &&
      (flags.ocrEnabled || flags.manualEnabled ||
        flags.dispatchEnabled || flags.readingEnabled)

  // Without explicit upgrade consent only a fully stopped predecessor can be activated.
  // Other versions (including a newer release during rollback) are stop-only.
  def configurable(key: String, flags: Controls): Boolean =
    key == ConfigKey || (PreviousKeys.contains(key) && !upgradeAvailable(key, flags))

  // An admin form opened on the previous API must not activate a different generator.
  def versioned(flags: Controls): Controls =
    flags.copy(version = flags.version.map(value => Sha256.hexUtf8(s"$ConfigKey|$value")))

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

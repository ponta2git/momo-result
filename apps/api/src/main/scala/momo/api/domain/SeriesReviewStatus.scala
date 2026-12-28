package momo.api.domain

enum SeriesReviewStatus(val wire: String) derives CanEqual:
  case Ready extends SeriesReviewStatus("ready")
  case NotGenerated extends SeriesReviewStatus("not_generated")
  case Unsupported extends SeriesReviewStatus("unsupported")
  case Reserved extends SeriesReviewStatus("reserved")
  case Generating extends SeriesReviewStatus("generating")
  case Failed extends SeriesReviewStatus("failed")
  case BudgetShortfall extends SeriesReviewStatus("budget_shortfall")

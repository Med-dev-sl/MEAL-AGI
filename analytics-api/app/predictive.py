"""Predictive analytics: statistical forecasts, qualitative forecasts, and ML.

This module turns project-scoped analysis outputs into:

* time-series and indicator forecasts with backtested model selection,
  prediction intervals, projected indicator progress, estimated target dates,
  and model-based target probabilities;
* qualitative forecasts built from dated, de-identified records (record volume,
  sentiment, negative share, theme trajectories, and emerging themes);
* machine-learning outputs from TF-IDF text features: category prediction for
  unlabelled records and exploratory k-means topic clusters.

All outputs are decision-support estimates requiring human review. No raw
source records are persisted, and no model is trained across projects.
"""

from __future__ import annotations

import math
from datetime import date, datetime, timedelta
from statistics import NormalDist
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from .ml import (
    classify_qualitative_records,
    cluster_qualitative_records,
    fit_forecast,
)
from .qualitative import _STOPWORDS, score_sentiment, tokenize

_CAVEAT = (
    "Forecasts and machine-learning outputs are model-based decision-support "
    "estimates, not guarantees. Validate assumptions and source data with "
    "programme staff before using them in decisions."
)


def _parse_date(value: Any) -> Optional[date]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _round(value: Any, digits: int = 2) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return round(number, digits)


def _add_months(day: date, months: int) -> date:
    month_index = day.month - 1 + months
    year = day.year + month_index // 12
    month = month_index % 12 + 1
    return date(year, month, 1)


def _bucket_start(day: date, cadence: str) -> date:
    if cadence == "month":
        return date(day.year, day.month, 1)
    if cadence == "week":
        return day - timedelta(days=day.weekday())
    return day


def _next_bucket(day: date, cadence: str) -> date:
    if cadence == "month":
        return _add_months(day, 1)
    if cadence == "week":
        return day + timedelta(days=7)
    return day + timedelta(days=1)


def _bucket_label(day: date, cadence: str) -> str:
    if cadence == "month":
        return day.strftime("%Y-%m")
    if cadence == "week":
        return f"week of {day.isoformat()}"
    return day.isoformat()


def _difference_days(later: date, earlier: date) -> int:
    return max(0, (later - earlier).days)


def _insufficient_forecast(reason: str, *, horizon: int, confidence_level: float) -> Dict[str, Any]:
    return {
        "status": "insufficient_data",
        "method": "numpy_time_series_ml",
        "model": None,
        "horizon": horizon,
        "period_days": None,
        "confidence_level": _round(confidence_level, 2),
        "confidence": "low",
        "points_used": 0,
        "last_date": None,
        "last_value": None,
        "forecast": [],
        "target_projection": None,
        "metrics": {"mae": None, "rmse": None, "mape_pct": None, "evaluation": None},
        "candidates": [],
        "detail": reason,
        "caveat": "Forecasts are model-based estimates, not guarantees.",
        "warnings": [],
    }


def _sentiment_score_for_text(text: str) -> Tuple[str, int]:
    return score_sentiment(text)


def _theme_key(record: Dict[str, Any]) -> str:
    category = record.get("category")
    if category is not None and str(category).strip():
        return str(category).strip()[:80]
    tags = record.get("tags") or []
    if isinstance(tags, list):
        for tag in tags:
            if tag is not None and str(tag).strip():
                return str(tag).strip()[:80]
    return "uncategorized"


def forecast_qualitative(
    records: Sequence[Dict[str, Any]],
    *,
    horizon: int = 3,
    confidence_level: float = 0.95,
    max_buckets: int = 60,
) -> Dict[str, Any]:
    """Forecast qualitative volume, sentiment, negative share, and themes."""
    horizon = max(1, min(int(horizon), 24))
    confidence_level = max(0.5, min(float(confidence_level), 0.99))
    warnings: List[str] = []
    dated: List[Tuple[date, Dict[str, Any]]] = []
    undated = 0
    for record in records:
        parsed = _parse_date(record.get("date"))
        if parsed is None:
            undated += 1
        else:
            dated.append((parsed, record))

    base = {
        "status": "insufficient_data",
        "method": "numpy_time_series_ml",
        "cadence": None,
        "bucket_count": 0,
        "dated_record_count": len(dated),
        "undated_record_count": undated,
        "date_range": {"start": None, "end": None},
        "buckets": [],
        "volume_forecast": _insufficient_forecast(
            "Not enough dated qualitative records.",
            horizon=horizon,
            confidence_level=confidence_level,
        ),
        "sentiment_forecast": _insufficient_forecast(
            "Not enough dated qualitative records with sentiment values.",
            horizon=horizon,
            confidence_level=confidence_level,
        ),
        "negative_share_forecast": _insufficient_forecast(
            "Not enough dated qualitative buckets with negative sentiment.",
            horizon=horizon,
            confidence_level=confidence_level,
        ),
        "theme_forecasts": [],
        "emerging_themes": [],
        "summary": {
            "record_count": len(records),
            "dated_record_count": len(dated),
            "undated_record_count": undated,
            "bucket_count": 0,
            "theme_forecast_count": 0,
            "emerging_theme_count": 0,
            "next_bucket_date": None,
            "horizon": horizon,
            "confidence_level": _round(confidence_level, 2),
        },
        "observations": [],
        "warnings": warnings,
        "caveat": (
            "Forecasts describe patterns in the supplied approved, de-identified "
            "records and do not represent population prevalence. " + _CAVEAT
        ),
    }
    if not dated:
        warnings.append("No dated qualitative records were available for temporal forecasting.")
        return base

    dates = [item[0] for item in dated]
    minimum, maximum = min(dates), max(dates)
    span_days = (maximum - minimum).days
    if span_days >= 60:
        cadence = "month"
    elif span_days >= 14:
        cadence = "week"
    else:
        cadence = "day"

    start_bucket = _bucket_start(minimum, cadence)
    end_bucket = _bucket_start(maximum, cadence)
    bucket_dates: List[date] = []
    current = start_bucket
    while current <= end_bucket and len(bucket_dates) < 500:
        bucket_dates.append(current)
        current = _next_bucket(current, cadence)
    if len(bucket_dates) > max_buckets:
        trimmed = len(bucket_dates) - max_buckets
        bucket_dates = bucket_dates[-max_buckets:]
        warnings.append(
            f"Only the most recent {max_buckets} time buckets were used for "
            f"qualitative forecasting ({trimmed} earlier bucket(s) omitted)."
        )

    grouped: Dict[date, List[Dict[str, Any]]] = {item: [] for item in bucket_dates}
    for parsed, record in dated:
        bucket = _bucket_start(parsed, cadence)
        if bucket in grouped:
            grouped[bucket].append(record)

    buckets: List[Dict[str, Any]] = []
    theme_display: Dict[str, str] = {}
    for bucket_date in bucket_dates:
        bucket_records = grouped[bucket_date]
        sentiment_counts = {"positive": 0, "negative": 0, "mixed": 0, "neutral": 0}
        scores: List[int] = []
        theme_counts: Dict[str, int] = {}
        for record in bucket_records:
            label, score = _sentiment_score_for_text(str(record.get("text") or ""))
            sentiment_counts[label] += 1
            scores.append(score)
            theme = _theme_key(record)
            key = theme.lower()
            display = theme_display.setdefault(key, theme)
            theme_counts[display] = theme_counts.get(display, 0) + 1
        buckets.append(
            {
                "date": bucket_date.isoformat(),
                "label": _bucket_label(bucket_date, cadence),
                "record_count": len(bucket_records),
                "sentiment_mean_score": _round(float(np.mean(scores)), 2)
                if scores
                else None,
                "sentiment_counts": sentiment_counts,
                "positive_count": sentiment_counts["positive"],
                "negative_count": sentiment_counts["negative"],
                "theme_counts": theme_counts,
                "_date": bucket_date,
            }
        )

    def future_dates(count: int) -> List[date]:
        last_bucket = buckets[-1]["_date"]
        return [_next_bucket(last_bucket, cadence) for _ in range(count)]

    next_buckets = future_dates(horizon)
    next_bucket_iso = next_buckets[0].isoformat() if next_buckets else None

    base.update(
        {
            "cadence": cadence,
            "bucket_count": len(buckets),
            "date_range": {
                "start": min(dates).isoformat(),
                "end": max(dates).isoformat(),
            },
        }
    )

    if undated:
        warnings.append(
            f"{undated} qualitative record(s) had no usable date and were excluded "
            "from temporal forecasts; they remain included in the overall analysis."
        )
    if len(buckets) < 3:
        warnings.append(
            "At least three time buckets are required for qualitative forecasting; "
            f"only {len(buckets)} bucket(s) were available."
        )

    # --- Volume forecast -------------------------------------------------
    volume_points = [
        {"date": bucket["_date"], "value": bucket["record_count"]} for bucket in buckets
    ]
    volume_forecast = fit_forecast(
        volume_points,
        horizon=horizon,
        confidence_level=confidence_level,
        future_dates=next_buckets,
        bounds=(0.0, None),
        min_points=3,
    )
    volume_forecast["metric"] = "qualitative_record_count"
    volume_forecast["unit"] = "records"

    # --- Sentiment forecast (non-empty buckets only) ---------------------
    sentiment_points = [
        {"date": bucket["_date"], "value": bucket["sentiment_mean_score"]}
        for bucket in buckets
        if bucket["record_count"] > 0 and bucket["sentiment_mean_score"] is not None
    ]
    if len(sentiment_points) >= 3:
        sentiment_forecast = fit_forecast(
            sentiment_points,
            horizon=horizon,
            confidence_level=confidence_level,
            future_dates=next_buckets,
            min_points=3,
        )
    else:
        sentiment_forecast = _insufficient_forecast(
            "At least three non-empty buckets with sentiment values are required.",
            horizon=horizon,
            confidence_level=confidence_level,
        )
    sentiment_forecast["metric"] = "qualitative_sentiment_mean_score"
    sentiment_forecast["unit"] = "lexicon_score"

    # --- Negative-sentiment share forecast --------------------------------
    negative_points = []
    for bucket in buckets:
        count = int(bucket["record_count"])
        if count > 0:
            negative_points.append(
                {
                    "date": bucket["_date"],
                    "value": round(bucket["negative_count"] / count, 4),
                }
            )
    if len(negative_points) >= 3:
        negative_forecast = fit_forecast(
            negative_points,
            horizon=horizon,
            confidence_level=confidence_level,
            future_dates=next_buckets,
            bounds=(0.0, 1.0),
            min_points=3,
        )
    else:
        negative_forecast = _insufficient_forecast(
            "At least three non-empty buckets are required for a negative-sentiment forecast.",
            horizon=horizon,
            confidence_level=confidence_level,
        )
    negative_forecast["metric"] = "qualitative_negative_share"
    negative_forecast["unit"] = "share"

    # --- Theme trajectories and emerging themes --------------------------
    theme_totals: Dict[str, int] = {}
    for bucket in buckets:
        for theme, count in bucket["theme_counts"].items():
            theme_totals[theme] = theme_totals.get(theme, 0) + count
    top_themes = sorted(theme_totals.items(), key=lambda item: (-item[1], item[0].lower()))[:8]

    theme_forecasts: List[Dict[str, Any]] = []
    emerging_themes: List[Dict[str, Any]] = []
    for theme, total_count in top_themes:
        theme_points = [
            {
                "date": bucket["_date"],
                "value": int(bucket["theme_counts"].get(theme, 0)),
            }
            for bucket in buckets
        ]
        theme_forecast = fit_forecast(
            theme_points,
            horizon=horizon,
            confidence_level=confidence_level,
            future_dates=next_buckets,
            bounds=(0.0, None),
            min_points=3,
        )
        recent_size = max(1, len(buckets) // 4)
        recent_buckets = buckets[-recent_size:]
        earlier_buckets = buckets[:-recent_size]
        recent_total = sum(int(bucket["theme_counts"].get(theme, 0)) for bucket in recent_buckets)
        earlier_total = sum(int(bucket["theme_counts"].get(theme, 0)) for bucket in earlier_buckets)
        recent_avg = recent_total / max(1, len(recent_buckets))
        earlier_avg = earlier_total / max(1, len(earlier_buckets)) if earlier_buckets else 0.0
        change_pct = (
            round((recent_avg - earlier_avg) / earlier_avg * 100, 1)
            if earlier_avg > 1e-9
            else None
        )
        if len(buckets) < 3:
            trend_status = "insufficient_history"
        elif earlier_total == 0 and recent_total > 0:
            trend_status = "emerging"
        elif recent_avg >= earlier_avg * 1.25 and recent_total >= 2:
            trend_status = "rising"
        elif earlier_avg > 0 and recent_avg <= earlier_avg * 0.75:
            trend_status = "declining"
        else:
            trend_status = "stable"
        next_value = (
            theme_forecast["forecast"][0]["value"]
            if theme_forecast.get("status") == "ok" and theme_forecast.get("forecast")
            else None
        )
        entry = {
            "theme": theme,
            "total_count": total_count,
            "history": [
                {"date": bucket["date"], "count": int(bucket["theme_counts"].get(theme, 0))}
                for bucket in buckets
            ],
            "recent_count": recent_total,
            "earlier_count": earlier_total,
            "recent_avg_per_bucket": _round(recent_avg, 2),
            "earlier_avg_per_bucket": _round(earlier_avg, 2),
            "change_pct": change_pct,
            "trend": trend_status,
            "next_forecast_value": next_value,
            "model": theme_forecast.get("model"),
            "confidence": theme_forecast.get("confidence"),
            "confidence_level": theme_forecast.get("confidence_level"),
            "forecast": theme_forecast.get("forecast") or [],
            "metrics": theme_forecast.get("metrics") or {},
            "candidates": theme_forecast.get("candidates") or [],
            "status": theme_forecast.get("status"),
            "detail": theme_forecast.get("detail"),
            "caveat": theme_forecast.get("caveat"),
        }
        theme_forecasts.append(entry)
        if trend_status in {"emerging", "rising"}:
            emerging_themes.append(
                {
                    "theme": theme,
                    "status": trend_status,
                    "recent_count": recent_total,
                    "earlier_count": earlier_total,
                    "recent_avg_per_bucket": _round(recent_avg, 2),
                    "earlier_avg_per_bucket": _round(earlier_avg, 2),
                    "change_pct": change_pct,
                    "next_forecast_value": next_value,
                    "confidence": theme_forecast.get("confidence"),
                    "rationale": (
                        f"\"{theme}\" appears in recent bucket(s) but not earlier buckets; "
                        "treat as a signal to investigate, not a confirmed trend."
                        if trend_status == "emerging"
                        else f"\"{theme}\" is rising relative to earlier buckets "
                        f"(recent average {recent_avg:.2f} vs earlier {earlier_avg:.2f})."
                    ),
                }
            )

    # --- Observations ----------------------------------------------------
    observations: List[str] = []
    observations.append(
        f"{len(dated)} dated qualitative record(s) spanned {len(buckets)} "
        f"{cadence} bucket(s) from {minimum.isoformat()} to {maximum.isoformat()}."
    )
    if volume_forecast.get("status") == "ok" and volume_forecast.get("forecast"):
        first = volume_forecast["forecast"][0]
        observations.append(
            f"Projected record volume for {first['date']} is {first['value']} "
            f"(interval {first['lower']}-{first['upper']}; model {volume_forecast.get('model')}, "
            f"{volume_forecast.get('confidence')} confidence)."
        )
    if sentiment_forecast.get("status") == "ok" and sentiment_forecast.get("forecast"):
        first = sentiment_forecast["forecast"][0]
        last_observed = sentiment_forecast.get("last_value")
        direction = "unchanged"
        if isinstance(last_observed, (int, float)):
            delta = float(first["value"]) - float(last_observed)
            direction = "higher" if delta > 0.05 else "lower" if delta < -0.05 else "similar"
        observations.append(
            f"Projected mean sentiment score for {first['date']} is {first['value']} "
            f"(interval {first['lower']}-{first['upper']}), {direction} than the latest "
            f"bucket value {last_observed}."
        )
    if negative_forecast.get("status") == "ok" and negative_forecast.get("forecast"):
        first = negative_forecast["forecast"][0]
        observations.append(
            f"Projected negative-sentiment share for {first['date']} is "
            f"{round(float(first['value']) * 100, 1)}% "
            f"(interval {round(float(first['lower']) * 100, 1)}%-"
            f"{round(float(first['upper']) * 100, 1)}%)."
        )
    if emerging_themes:
        observations.append(
            "Potential emerging or rising qualitative theme(s): "
            + ", ".join(item["theme"] for item in emerging_themes[:5])
            + ". Review source records before acting on these signals."
        )
    observations.append(
        "Qualitative forecasts extrapolate patterns in the supplied record mix; "
        "reporting coverage and record selection can change the apparent trend."
    )

    # Remove internal `_date` keys from output buckets.
    public_buckets = [
        {key: value for key, value in bucket.items() if key != "_date"}
        for bucket in buckets
    ]

    any_forecast = any(
        item.get("status") == "ok"
        for item in [volume_forecast, sentiment_forecast, negative_forecast]
    ) or any(item.get("status") == "ok" for item in theme_forecasts)
    base.update(
        {
            "status": "ok" if any_forecast and len(buckets) >= 3 else "insufficient_data",
            "buckets": public_buckets,
            "volume_forecast": volume_forecast,
            "sentiment_forecast": sentiment_forecast,
            "negative_share_forecast": negative_forecast,
            "theme_forecasts": theme_forecasts,
            "emerging_themes": emerging_themes,
            "summary": {
                "record_count": len(records),
                "dated_record_count": len(dated),
                "undated_record_count": undated,
                "bucket_count": len(buckets),
                "theme_forecast_count": sum(
                    1 for item in theme_forecasts if item.get("status") == "ok"
                ),
                "emerging_theme_count": len(emerging_themes),
                "next_bucket_date": next_bucket_iso,
                "horizon": horizon,
                "confidence_level": _round(confidence_level, 2),
            },
            "observations": observations,
        }
    )
    if not any_forecast:
        warnings.append(
            "No qualitative forecast could be fitted; at least three time buckets "
            "are required."
        )
    return base


def run_qualitative_ml(
    records: Sequence[Dict[str, Any]],
    *,
    enabled: bool = True,
    max_predictions: int = 50,
) -> Dict[str, Any]:
    """Run category prediction and exploratory topic clustering on records."""
    if not enabled:
        disabled_classifier = {
            "enabled": False,
            "status": "disabled",
            "method": None,
            "labeled_count": 0,
            "unlabeled_count": 0,
            "category_count": 0,
            "categories": [],
            "training_accuracy": None,
            "predictions": [],
            "predictions_truncated": False,
            "requires_human_review": True,
            "detail": "Machine learning was disabled for this request.",
            "caveat": "No ML predictions were generated.",
        }
        disabled_clusters = {
            "enabled": False,
            "status": "disabled",
            "method": "tfidf_kmeans",
            "cluster_count": 0,
            "clusters": [],
            "detail": "Machine learning was disabled for this request.",
            "requires_human_review": True,
            "caveat": "No ML clusters were generated.",
        }
        return {
            "enabled": False,
            "status": "disabled",
            "category_classifier": disabled_classifier,
            "topic_clusters": disabled_clusters,
            "models": [],
            "warnings": ["Machine learning was disabled for this request."],
            "note": _CAVEAT,
        }

    classifier = classify_qualitative_records(
        records,
        tokenize_fn=tokenize,
        stopwords=_STOPWORDS,
        max_predictions=max_predictions,
    )
    clusters = cluster_qualitative_records(
        records,
        tokenize_fn=tokenize,
        stopwords=_STOPWORDS,
        sentiment_fn=score_sentiment,
    )
    active = classifier.get("status") == "trained" or clusters.get("status") == "ok"
    models = [
        {
            "name": "tfidf_logistic_regression",
            "task": "qualitative_category_prediction",
            "type": "supervised_classification",
            "status": classifier.get("status"),
            "active_method": classifier.get("method"),
        },
        {
            "name": "tfidf_kmeans",
            "task": "exploratory_qualitative_clustering",
            "type": "unsupervised_clustering",
            "status": clusters.get("status"),
            "active_method": clusters.get("method"),
        },
    ]
    return {
        "enabled": True,
        "status": "ok" if active else "insufficient_data",
        "category_classifier": classifier,
        "topic_clusters": clusters,
        "models": models,
        "warnings": [],
        "note": (
            "ML models are trained in-memory on this project's sanitized records "
            "only; no raw text is stored and no cross-project training occurs. "
            + _CAVEAT
        ),
    }


def _progress_from_values(
    baseline: Optional[float],
    target: Optional[float],
    value: Optional[float],
) -> Tuple[Optional[float], Optional[str], Optional[str]]:
    if baseline is None or target is None:
        return None, None, None
    span = target - baseline
    direction = "increase" if span > 0 else "decrease" if span < 0 else "stable"
    if value is None:
        return None, None, direction
    if abs(span) < 1e-12:
        if abs(value - target) < 1e-9:
            return 100.0, "achieved", direction
        return None, "not_assessable", direction
    ratio = (value - baseline) / span
    progress = _round(ratio * 100, 1)
    if ratio >= 1:
        status = "achieved"
    elif ratio >= 0.6:
        status = "on_track"
    elif ratio >= 0.3:
        status = "at_risk"
    else:
        status = "off_track"
    return progress, status, direction


def _indicator_probability(
    *,
    forecast_payload: Dict[str, Any],
    target: Optional[float],
    direction: Optional[str],
    confidence_level: float,
) -> Optional[float]:
    if target is None or direction not in {"increase", "decrease"}:
        return None
    projection = forecast_payload.get("target_projection")
    if not isinstance(projection, dict):
        rows = forecast_payload.get("forecast") or []
        projection = rows[-1] if rows else None
    if not isinstance(projection, dict):
        return None
    value = projection.get("value")
    lower = projection.get("lower")
    upper = projection.get("upper")
    if not all(isinstance(item, (int, float)) for item in (value, lower, upper)):
        return None
    z_value = NormalDist().inv_cdf((1.0 + confidence_level) / 2.0)
    sigma = (
        (float(upper) - float(lower)) / (2.0 * z_value) if z_value > 0 else 0.0
    )
    forecast_value = float(value)
    if sigma <= 1e-9:
        met = (
            forecast_value >= float(target)
            if direction == "increase"
            else forecast_value <= float(target)
        )
        return 100.0 if met else 0.0
    if direction == "increase":
        probability = NormalDist().cdf((forecast_value - float(target)) / sigma)
    else:
        probability = NormalDist().cdf((float(target) - forecast_value) / sigma)
    return _round(max(0.0, min(1.0, probability)) * 100, 1)


def _estimated_target_date(
    history: List[Dict[str, Any]],
    *,
    baseline: Optional[float],
    target: Optional[float],
    direction: Optional[str],
) -> Optional[str]:
    if not history or target is None or direction not in {"increase", "decrease"}:
        return None
    last = history[-1]
    last_date = _parse_date(last.get("date"))
    last_value = last.get("value")
    if last_date is None or not isinstance(last_value, (int, float)):
        return None
    if direction == "increase" and last_value >= target:
        return last_date.isoformat()
    if direction == "decrease" and last_value <= target:
        return last_date.isoformat()
    if len(history) < 3:
        return None
    dates = [_parse_date(item.get("date")) for item in history]
    if any(item is None for item in dates):
        return None
    first_date = dates[0]
    assert first_date is not None
    offsets = np.array([(item - first_date).days for item in dates if item is not None], dtype=float)
    values = np.array([float(item["value"]) for item in history], dtype=float)
    if float(np.var(offsets)) <= 1e-12:
        return None
    slope = float(np.polyfit(offsets, values, 1)[0])
    toward_target = (direction == "increase" and slope > 1e-12) or (
        direction == "decrease" and slope < -1e-12
    )
    if not toward_target:
        return None
    days_needed = (float(target) - float(last_value)) / slope
    if not math.isfinite(days_needed) or days_needed <= 0 or days_needed > 3650:
        return None
    return (last_date + timedelta(days=int(math.ceil(days_needed)))).isoformat()


def _history_for_indicator(
    raw_indicator: Dict[str, Any],
    statistical: Dict[str, Any],
) -> List[Dict[str, Any]]:
    history: List[Dict[str, Any]] = []
    for measurement in raw_indicator.get("history") or []:
        if not isinstance(measurement, dict):
            continue
        measured_date = _parse_date(
            measurement.get("date")
            or measurement.get("measured_on")
            or measurement.get("source_date")
        )
        value = measurement.get("value")
        if measured_date is None or not isinstance(value, (int, float)):
            continue
        history.append({"date": measured_date, "value": float(value)})
    if history:
        return sorted(history, key=lambda item: item["date"])

    indicator_id = raw_indicator.get("id")
    title_key = str(raw_indicator.get("title") or "").strip().lower()
    for entry in statistical.get("series") or []:
        if not isinstance(entry, dict):
            continue
        metric_key = str(entry.get("metric") or "").strip().lower()
        matches_id = (
            indicator_id is not None
            and entry.get("indicator_id") is not None
            and str(entry.get("indicator_id")) == str(indicator_id)
        )
        matches_title = bool(title_key) and metric_key in {title_key, str(indicator_id or "").strip().lower()}
        if not (matches_id or matches_title):
            continue
        for point in entry.get("points") or []:
            point_date = _parse_date(point.get("date"))
            value = point.get("value")
            if point_date is not None and isinstance(value, (int, float)):
                history.append({"date": point_date, "value": float(value)})
        if history:
            return sorted(history, key=lambda item: item["date"])
    return history


def forecast_statistical(
    statistical: Dict[str, Any],
    *,
    indicators: Sequence[Dict[str, Any]],
    project: Optional[Dict[str, Any]] = None,
    horizon: int = 3,
    confidence_level: float = 0.95,
    period_days: Optional[int] = None,
    max_series_forecasts: int = 12,
    max_indicator_forecasts: int = 100,
) -> Dict[str, Any]:
    """Forecast measured series and indicator trajectories to target."""
    horizon = max(1, min(int(horizon), 12))
    confidence_level = max(0.5, min(float(confidence_level), 0.99))
    project = project or {}
    warnings: List[str] = []
    series_forecasts: List[Dict[str, Any]] = []
    series_entries = [
        item for item in (statistical.get("series") or []) if isinstance(item, dict)
    ]
    for item in series_entries[:max_series_forecasts]:
        points = [
            {"date": point.get("date"), "value": point.get("value")}
            for point in (item.get("points") or [])
            if isinstance(point, dict)
        ]
        payload = fit_forecast(
            points,
            horizon=horizon,
            period_days=period_days,
            confidence_level=confidence_level,
            min_points=3,
        )
        if payload.get("status") != "ok":
            continue
        series_forecasts.append(
            {
                "metric": item.get("metric"),
                "group": item.get("group"),
                "unit": item.get("unit"),
                "indicator_id": item.get("indicator_id"),
                "history": [
                    {"date": point.get("date"), "value": point.get("value")}
                    for point in points
                    if point.get("date") is not None and point.get("value") is not None
                ],
                **payload,
            }
        )
    series_truncated = len(series_entries) > max_series_forecasts

    assessed_by_id: Dict[str, Dict[str, Any]] = {}
    assessed_by_title: Dict[str, Dict[str, Any]] = {}
    for item in statistical.get("indicators") or []:
        if not isinstance(item, dict):
            continue
        if item.get("id") is not None:
            assessed_by_id[str(item.get("id"))] = item
        if item.get("title"):
            assessed_by_title[str(item.get("title")).strip().lower()] = item

    project_end = _parse_date(project.get("end_date"))
    indicator_forecasts: List[Dict[str, Any]] = []
    for raw in list(indicators)[:max_indicator_forecasts]:
        if not isinstance(raw, dict):
            continue
        indicator_id = raw.get("id")
        assessed = (
            assessed_by_id.get(str(indicator_id))
            if indicator_id is not None
            else None
        ) or assessed_by_title.get(str(raw.get("title") or "").strip().lower(), {})
        baseline = raw.get("baseline")
        target = raw.get("target")
        if baseline is None:
            baseline = assessed.get("baseline")
        if target is None:
            target = assessed.get("target")
        baseline_number = float(baseline) if isinstance(baseline, (int, float)) else None
        target_number = float(target) if isinstance(target, (int, float)) else None
        current = raw.get("current_value")
        if current is None:
            current = assessed.get("current_value")
        current_number = float(current) if isinstance(current, (int, float)) else None
        history = _history_for_indicator(raw, statistical)
        target_date = _parse_date(raw.get("target_date")) or project_end
        entry: Dict[str, Any] = {
            "indicator_id": indicator_id if indicator_id is not None else assessed.get("id"),
            "title": raw.get("title") or assessed.get("title"),
            "unit": raw.get("unit") or assessed.get("unit"),
            "status": "insufficient_history",
            "baseline": _round(baseline_number),
            "target": _round(target_number),
            "current_value": _round(current_number),
            "history_points": len(history),
            "history_start": history[0]["date"].isoformat() if history else None,
            "history_end": history[-1]["date"].isoformat() if history else None,
            "direction": None,
            "method": "numpy_time_series_ml",
            "model": None,
            "confidence": "low",
            "confidence_level": _round(confidence_level, 2),
            "period_days": period_days,
            "history": [
                {"date": point["date"].isoformat(), "value": _round(point["value"], 4)}
                for point in history
            ],
            "forecast": [],
            "target_date": target_date.isoformat() if target_date else None,
            "target_projection": None,
            "target_probability_pct": None,
            "probability_horizon_date": None,
            "projected_progress_pct": None,
            "projected_status": None,
            "estimated_target_date": None,
            "metrics": {"mae": None, "rmse": None, "mape_pct": None, "evaluation": None},
            "candidates": [],
            "detail": "At least three dated indicator measurements are required for a forecast.",
            "caveat": _CAVEAT,
            "warnings": [],
        }
        progress_now, status_now, direction = _progress_from_values(
            baseline_number, target_number, current_number
        )
        entry["direction"] = direction
        entry["current_progress_pct"] = progress_now
        entry["current_status"] = status_now
        if len(history) < 3:
            indicator_forecasts.append(entry)
            continue

        payload = fit_forecast(
            history,
            horizon=horizon,
            period_days=period_days,
            confidence_level=confidence_level,
            target_date=target_date,
            min_points=3,
        )
        if payload.get("status") != "ok":
            entry["detail"] = payload.get("detail")
            indicator_forecasts.append(entry)
            continue

        last_forecast = payload.get("forecast") or []
        last_value = last_forecast[-1]["value"] if last_forecast else None
        projected_progress, projected_status, _ = _progress_from_values(
            baseline_number, target_number, last_value
        )
        probability = _indicator_probability(
            forecast_payload=payload,
            target=target_number,
            direction=direction,
            confidence_level=confidence_level,
        )
        if (
            probability is not None
            and current_number is not None
            and target_number is not None
            and direction in {"increase", "decrease"}
        ):
            already_met = (
                current_number >= target_number
                if direction == "increase"
                else current_number <= target_number
            )
            if already_met:
                probability = 100.0
        entry.update(
            {
                "status": "ok",
                "direction": direction,
                "model": payload.get("model"),
                "confidence": payload.get("confidence"),
                "confidence_level": payload.get("confidence_level"),
                "period_days": payload.get("period_days"),
                "forecast": last_forecast,
                "target_date": target_date.isoformat() if target_date else None,
                "target_projection": payload.get("target_projection"),
                "target_probability_pct": probability,
                "probability_horizon_date": (
                    target_date.isoformat()
                    if target_date is not None
                    else (
                        last_forecast[-1]["date"]
                        if last_forecast and probability is not None
                        else None
                    )
                ),
                "projected_progress_pct": projected_progress,
                "projected_status": projected_status,
                "estimated_target_date": _estimated_target_date(
                    history,
                    baseline=baseline_number,
                    target=target_number,
                    direction=direction,
                ),
                "metrics": payload.get("metrics"),
                "candidates": payload.get("candidates"),
                "detail": None,
                "caveat": payload.get("caveat") or _CAVEAT,
                "warnings": payload.get("warnings") or [],
            }
        )
        indicator_forecasts.append(entry)

    ok_indicators = [item for item in indicator_forecasts if item["status"] == "ok"]
    observations: List[str] = []
    for item in series_forecasts[:6]:
        rows = item.get("forecast") or []
        if not rows:
            continue
        first = rows[0]
        label = item.get("metric")
        if item.get("group") not in {None, "", "All"}:
            label = f"{label} — {item.get('group')}"
        observations.append(
            f"{label} is projected at {first['value']} by {first['date']} "
            f"(interval {first['lower']}-{first['upper']}; model {item.get('model')}, "
            f"{item.get('confidence')} confidence)."
        )
    for item in ok_indicators[:6]:
        if item.get("projected_progress_pct") is not None:
            text = (
                f"Indicator \"{item.get('title')}\" is projected at "
                f"{item.get('projected_progress_pct')}% of its baseline-to-target span "
                f"({item.get('projected_status')}) by the forecast horizon."
            )
        else:
            text = (
                f"Indicator \"{item.get('title')}\" trajectory was forecast with model "
                f"{item.get('model')}."
            )
        if item.get("estimated_target_date"):
            text += f" Estimated target date: {item['estimated_target_date']}."
        if item.get("target_probability_pct") is not None:
            horizon_date = item.get("probability_horizon_date")
            horizon_text = (
                f"by {horizon_date}"
                if horizon_date
                else "over the forecast horizon"
            )
            text += (
                f" Model-based probability of meeting the target {horizon_text}: "
                f"{item['target_probability_pct']}%."
            )
        observations.append(text)
    if not series_forecasts and not ok_indicators:
        warnings.append(
            "No statistical forecast could be fitted; measured series and indicator "
            "histories need at least three dated points."
        )
    if series_truncated:
        warnings.append(
            f"Only the first {max_series_forecasts} time-series groups were forecast."
        )
    if any(item.get("status") != "ok" for item in indicator_forecasts):
        warnings.append(
            "Some indicators lacked at least three dated measurements and were not forecast."
        )

    summary = {
        "status": "ok" if (series_forecasts or ok_indicators) else "insufficient_data",
        "series_group_count": len(series_entries),
        "series_forecast_count": len(series_forecasts),
        "indicator_count": len(indicator_forecasts),
        "indicator_forecast_count": len(ok_indicators),
        "indicator_insufficient_count": len(indicator_forecasts) - len(ok_indicators),
        "horizon": horizon,
        "confidence_level": _round(confidence_level, 2),
        "period_days": period_days,
    }
    return {
        "status": summary["status"],
        "method": "numpy_time_series_ml",
        "summary": summary,
        "series_forecasts": series_forecasts,
        "series_forecasts_truncated": series_truncated,
        "indicator_forecasts": indicator_forecasts,
        "observations": observations,
        "warnings": warnings,
        "caveat": _CAVEAT,
    }


def _not_included_statistical() -> Dict[str, Any]:
    return {
        "status": "not_included",
        "method": "numpy_time_series_ml",
        "summary": {
            "status": "not_included",
            "series_group_count": 0,
            "series_forecast_count": 0,
            "indicator_count": 0,
            "indicator_forecast_count": 0,
            "indicator_insufficient_count": 0,
        },
        "series_forecasts": [],
        "indicator_forecasts": [],
        "observations": [],
        "warnings": [],
        "caveat": _CAVEAT,
    }


def _not_included_qualitative(reason: str) -> Dict[str, Any]:
    return {
        "status": "not_included",
        "method": "numpy_time_series_ml",
        "detail": reason,
        "summary": {
            "record_count": 0,
            "dated_record_count": 0,
            "undated_record_count": 0,
            "bucket_count": 0,
            "theme_forecast_count": 0,
            "emerging_theme_count": 0,
        },
        "buckets": [],
        "volume_forecast": _insufficient_forecast(
            reason, horizon=3, confidence_level=0.95
        ),
        "sentiment_forecast": _insufficient_forecast(
            reason, horizon=3, confidence_level=0.95
        ),
        "negative_share_forecast": _insufficient_forecast(
            reason, horizon=3, confidence_level=0.95
        ),
        "theme_forecasts": [],
        "emerging_themes": [],
        "observations": [],
        "warnings": [],
        "caveat": _CAVEAT,
    }


def analyze_predictive(
    *,
    statistical: Optional[Dict[str, Any]],
    indicators: Sequence[Dict[str, Any]] = (),
    records: Sequence[Dict[str, Any]] = (),
    project: Optional[Dict[str, Any]] = None,
    include_statistical: bool = True,
    include_qualitative: bool = True,
    horizon: int = 3,
    confidence_level: float = 0.95,
    period_days: Optional[int] = None,
    include_ml: bool = True,
    enabled: bool = True,
) -> Dict[str, Any]:
    """Run all predictive components and assemble a review-labelled payload.

    ``records`` must already be project-scoped, privacy-filtered, and redacted
    (for example the output of ``sanitize_qualitative_records``). This function
    never reads raw source records or calls an external service.
    """
    horizon = max(1, min(int(horizon), 24))
    confidence_level = max(0.5, min(float(confidence_level), 0.99))
    if not enabled:
        return {
            "enabled": False,
            "status": "disabled",
            "method": "numpy_time_series_ml",
            "horizon": horizon,
            "confidence_level": _round(confidence_level, 2),
            "requires_human_review": True,
            "label": "Forecasts and ML outputs are decision-support estimates requiring human review.",
            "component_status": {
                "statistical": "disabled",
                "qualitative": "disabled",
                "ml": "disabled",
            },
            "statistical": _not_included_statistical(),
            "qualitative": _not_included_qualitative(
                "Predictive analysis was disabled for this request."
            ),
            "ml": {
                "enabled": False,
                "status": "disabled",
                "category_classifier": {"status": "disabled"},
                "topic_clusters": {"status": "disabled"},
                "models": [],
                "warnings": ["Predictive analysis was disabled for this request."],
                "note": _CAVEAT,
            },
            "models": [],
            "summary": {
                "has_output": False,
                "series_forecast_count": 0,
                "indicator_forecast_count": 0,
                "qualitative_forecast_ready": False,
                "qualitative_theme_forecast_count": 0,
                "emerging_theme_count": 0,
                "ml_status": "disabled",
            },
            "observations": [],
            "warnings": ["Predictive analysis was disabled for this request."],
            "caveat": _CAVEAT,
        }

    if include_statistical and isinstance(statistical, dict):
        try:
            statistical_component = forecast_statistical(
                statistical,
                indicators=indicators,
                project=project,
                horizon=horizon,
                confidence_level=confidence_level,
                period_days=period_days,
            )
        except Exception:
            statistical_component = {
                "status": "error",
                "method": "numpy_time_series_ml",
                "series_forecasts": [],
                "indicator_forecasts": [],
                "observations": [],
                "warnings": [
                    "Statistical forecasting failed; no forecasts were produced for this component."
                ],
                "caveat": _CAVEAT,
                "summary": {
                    "series_forecast_count": 0,
                    "indicator_forecast_count": 0,
                },
            }
    else:
        statistical_component = _not_included_statistical()

    if include_qualitative:
        try:
            qualitative_component = forecast_qualitative(
                records,
                horizon=horizon,
                confidence_level=confidence_level,
            )
        except Exception:
            qualitative_component = _not_included_qualitative(
                "Qualitative forecasting failed; no forecasts were produced for this component."
            )
            qualitative_component["status"] = "error"
            qualitative_component["warnings"] = [
                "Qualitative forecasting failed; no qualitative forecasts were produced."
            ]
    else:
        qualitative_component = _not_included_qualitative(
            "Qualitative analysis was not part of this request."
        )

    if include_qualitative:
        try:
            ml_component = run_qualitative_ml(records, enabled=include_ml)
        except Exception:
            ml_component = {
                "enabled": bool(include_ml),
                "status": "error",
                "category_classifier": {"status": "error"},
                "topic_clusters": {"status": "error"},
                "models": [],
                "warnings": [
                    "Machine-learning analysis failed; no ML outputs were produced."
                ],
                "note": _CAVEAT,
            }
    else:
        ml_component = {
            "enabled": False,
            "status": "not_included",
            "category_classifier": {"status": "not_included"},
            "topic_clusters": {"status": "not_included"},
            "models": [],
            "warnings": [],
            "note": "Qualitative analysis was not part of this request.",
        }

    stats_ok = isinstance(statistical_component, dict) and (
        statistical_component.get("status") == "ok"
    )
    qual_ok = isinstance(qualitative_component, dict) and (
        qualitative_component.get("status") == "ok"
    )
    ml_ok = isinstance(ml_component, dict) and ml_component.get("status") == "ok"
    has_output = bool(stats_ok or qual_ok or ml_ok)

    observations: List[str] = []
    for source in (
        statistical_component.get("observations") or [],
        qualitative_component.get("observations") or [],
    ):
        for item in source:
            text = str(item).strip()
            if text and text not in observations:
                observations.append(text)
    observations = observations[:24]

    warnings: List[str] = []
    for source in (
        statistical_component.get("warnings") or [],
        qualitative_component.get("warnings") or [],
        ml_component.get("warnings") or [],
    ):
        for item in source:
            text = str(item).strip()
            if text and text not in warnings:
                warnings.append(text)

    stats_summary = (
        statistical_component.get("summary")
        if isinstance(statistical_component.get("summary"), dict)
        else {}
    )
    qual_summary = (
        qualitative_component.get("summary")
        if isinstance(qualitative_component.get("summary"), dict)
        else {}
    )
    ml_models = ml_component.get("models") if isinstance(ml_component.get("models"), list) else []
    models = [
        {
            "name": "numpy_time_series_ml",
            "type": "time_series_forecasting",
            "tasks": ["measured_series_forecast", "indicator_trajectory_forecast"],
            "candidate_models": ["linear_trend", "holt_linear", "ar1_ridge", "naive"],
            "status": statistical_component.get("status"),
        },
        {
            "name": "numpy_qualitative_forecast",
            "type": "qualitative_trend_forecasting",
            "tasks": [
                "record_volume_forecast",
                "sentiment_forecast",
                "negative_share_forecast",
                "theme_trajectory_forecast",
            ],
            "status": qualitative_component.get("status"),
        },
        *ml_models,
    ]

    summary = {
        "has_output": has_output,
        "series_forecast_count": int(stats_summary.get("series_forecast_count") or 0),
        "indicator_forecast_count": int(
            stats_summary.get("indicator_forecast_count") or 0
        ),
        "indicator_insufficient_count": int(
            stats_summary.get("indicator_insufficient_count") or 0
        ),
        "qualitative_forecast_ready": bool(qual_ok),
        "qualitative_theme_forecast_count": int(
            qual_summary.get("theme_forecast_count") or 0
        ),
        "emerging_theme_count": int(qual_summary.get("emerging_theme_count") or 0),
        "ml_status": ml_component.get("status"),
        "ml_classifier_status": (
            (ml_component.get("category_classifier") or {}).get("status")
            if isinstance(ml_component.get("category_classifier"), dict)
            else None
        ),
        "ml_cluster_status": (
            (ml_component.get("topic_clusters") or {}).get("status")
            if isinstance(ml_component.get("topic_clusters"), dict)
            else None
        ),
        "horizon": horizon,
        "confidence_level": _round(confidence_level, 2),
    }

    return {
        "enabled": True,
        "status": "ok" if has_output else "insufficient_data",
        "method": "numpy_time_series_ml",
        "horizon": horizon,
        "confidence_level": _round(confidence_level, 2),
        "period_days": period_days,
        "requires_human_review": True,
        "label": "Forecasts and ML outputs are decision-support estimates requiring human review.",
        "component_status": {
            "statistical": statistical_component.get("status"),
            "qualitative": qualitative_component.get("status"),
            "ml": ml_component.get("status"),
        },
        "statistical": statistical_component,
        "qualitative": qualitative_component,
        "ml": ml_component,
        "models": models,
        "summary": summary,
        "observations": observations,
        "warnings": warnings,
        "caveat": _CAVEAT,
    }


__all__ = [
    "analyze_predictive",
    "forecast_qualitative",
    "forecast_statistical",
    "run_qualitative_ml",
]

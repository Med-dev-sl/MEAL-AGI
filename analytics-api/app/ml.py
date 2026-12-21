"""Lightweight, transparent machine-learning primitives for MEAL analytics.

The service intentionally uses pure ``numpy`` implementations instead of a large
ML runtime dependency. The models are still trained on project-scoped data:

* Time-series forecasting with backtested model selection across naive, linear
  trend, Holt linear exponential smoothing, and ridge-regularised AR(1) models.
* TF-IDF text representation with L2-normalised features.
* Multinomial logistic regression for qualitative category prediction, with a
  deterministic nearest-centroid fallback for small labelled samples.
* Deterministic k-means clustering of TF-IDF vectors for exploratory themes.

Nothing here stores raw text, calls an external service, or trains across
projects. Forecasts and predictions are decision-support estimates, not
guarantees, and must be reviewed by programme staff.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from datetime import date, datetime, timedelta
from statistics import NormalDist
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

_TOKEN_PATTERN = re.compile(r"[a-z][a-z'-]{2,}")

_DEFAULT_STOPWORDS = {
    "about", "above", "after", "again", "against", "also", "although", "among",
    "and", "another", "any", "are", "because", "been", "before", "being",
    "below", "between", "both", "but", "can", "could", "did", "does", "doing",
    "down", "during", "each", "few", "for", "from", "further", "had", "has",
    "have", "having", "her", "here", "hers", "herself", "him", "himself",
    "his", "how", "into", "its", "itself", "just", "more", "most", "much",
    "must", "myself", "need", "not", "now", "off", "once", "only", "other",
    "ought", "our", "ours", "ourselves", "out", "over", "own", "same", "she",
    "should", "some", "such", "than", "that", "the", "their", "theirs", "them",
    "themselves", "then", "there", "these", "they", "this", "those", "through",
    "too", "under", "until", "very", "was", "were", "what", "when", "where",
    "which", "while", "who", "whom", "why", "will", "with", "would", "you",
    "your", "yours", "yourself", "yourselves", "still", "well", "many", "may",
    "might", "per", "within", "without", "however", "therefore", "across",
    "around", "using", "used",
}

_MODEL_PREFERENCE = {
    "linear_trend": 0,
    "holt_linear": 1,
    "ar1_ridge": 2,
    "naive": 3,
}


def _num(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _round(value: Optional[float], digits: int = 4) -> Optional[float]:
    if value is None or not math.isfinite(value):
        return None
    return round(float(value), digits)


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


def _aggregate_points(points: Sequence[Any]) -> List[Dict[str, Any]]:
    buckets: Dict[date, List[float]] = {}
    for point in points:
        if isinstance(point, dict):
            point_date = _parse_date(point.get("date"))
            value = _num(point.get("value"))
        else:
            try:
                point_date = _parse_date(point[0])
                value = _num(point[1])
            except (TypeError, IndexError, KeyError):
                continue
        if point_date is None or value is None:
            continue
        buckets.setdefault(point_date, []).append(value)
    return [
        {"date": point_date, "value": float(np.mean(values))}
        for point_date, values in sorted(buckets.items())
    ]


def _cadence_days(dates: Sequence[date]) -> int:
    diffs = [
        (dates[index] - dates[index - 1]).days
        for index in range(1, len(dates))
        if (dates[index] - dates[index - 1]).days > 0
    ]
    if not diffs:
        return 30
    return max(1, min(366, int(round(float(np.median(diffs))))))


def _error_metrics(actual: np.ndarray, predicted: np.ndarray) -> Dict[str, Any]:
    if len(actual) == 0 or len(predicted) == 0:
        return {"mae": None, "rmse": None, "mape_pct": None}
    count = min(len(actual), len(predicted))
    actual = actual[:count]
    predicted = predicted[:count]
    errors = actual - predicted
    mae = float(np.mean(np.abs(errors)))
    rmse = float(np.sqrt(np.mean(errors**2)))
    mask = np.abs(actual) > 1e-9
    mape = (
        float(np.mean(np.abs(errors[mask] / actual[mask])) * 100)
        if bool(np.any(mask))
        else None
    )
    return {
        "mae": _round(mae, 4),
        "rmse": _round(rmse, 4),
        "mape_pct": _round(mape, 2),
    }


def _naive_model(
    t: np.ndarray, y: np.ndarray, future_t: np.ndarray, period_days: int
) -> Dict[str, Any]:
    fitted = np.empty_like(y)
    fitted[0] = y[0]
    if len(y) > 1:
        fitted[1:] = y[:-1]
    return {
        "name": "naive",
        "predictions": np.full(len(future_t), float(y[-1])),
        "fitted": fitted,
        "params": {"last_value": float(y[-1])},
    }


def _linear_model(
    t: np.ndarray, y: np.ndarray, future_t: np.ndarray, period_days: int
) -> Dict[str, Any]:
    if len(y) < 2 or float(np.var(t)) <= 1e-12:
        return _naive_model(t, y, future_t, period_days)
    coefficients = np.polyfit(t, y, 1)
    return {
        "name": "linear_trend",
        "predictions": np.polyval(coefficients, future_t),
        "fitted": np.polyval(coefficients, t),
        "params": {
            "slope_per_day": _round(float(coefficients[0]), 8),
            "intercept": _round(float(coefficients[1]), 6),
        },
    }


def _holt_model(
    t: np.ndarray, y: np.ndarray, future_t: np.ndarray, period_days: int
) -> Dict[str, Any]:
    if len(y) < 2:
        return _naive_model(t, y, future_t, period_days)
    best: Optional[Dict[str, Any]] = None
    for alpha in (0.15, 0.3, 0.5, 0.7, 0.9):
        for beta in (0.02, 0.08, 0.18, 0.35):
            level = float(y[0])
            trend = float(y[1] - y[0])
            fitted = np.empty_like(y)
            fitted[0] = level
            sse = 0.0
            for index in range(1, len(y)):
                one_step = level + trend
                fitted[index] = one_step
                error = float(y[index] - one_step)
                sse += error**2
                new_level = alpha * float(y[index]) + (1.0 - alpha) * one_step
                new_trend = beta * (new_level - level) + (1.0 - beta) * trend
                level, trend = new_level, new_trend
            candidate = {
                "name": "holt_linear",
                "predictions": None,
                "fitted": fitted,
                "params": {"alpha": alpha, "beta": beta},
                "_sse": sse,
                "_level": level,
                "_trend": trend,
            }
            if best is None or sse < best["_sse"]:
                best = candidate
    assert best is not None
    steps = np.maximum(
        1.0, (future_t - float(t[-1])) / max(float(period_days), 1.0)
    )
    best["predictions"] = best["_level"] + best["_trend"] * steps
    best.pop("_sse", None)
    best.pop("_level", None)
    best.pop("_trend", None)
    return best


def _ridge_fit(X: np.ndarray, y: np.ndarray, alpha: float = 0.25) -> Dict[str, Any]:
    """Fit y = intercept + X @ weights with an unpenalised intercept."""
    means = X.mean(axis=0)
    scales = X.std(axis=0)
    scales[scales < 1e-9] = 1.0
    Z = (X - means) / scales
    y_mean = float(y.mean())
    centered = y - y_mean
    gram = Z.T @ Z
    penalty = alpha * np.eye(gram.shape[0])
    try:
        weights = np.linalg.solve(gram + penalty, Z.T @ centered)
    except np.linalg.LinAlgError:
        weights = np.linalg.pinv(gram + penalty) @ (Z.T @ centered)
    return {
        "means": means,
        "scales": scales,
        "weights": weights,
        "intercept": y_mean,
    }


def _ridge_predict(model: Dict[str, Any], X: np.ndarray) -> np.ndarray:
    Z = (X - model["means"]) / model["scales"]
    return model["intercept"] + Z @ model["weights"]


def _ar1_model(
    t: np.ndarray, y: np.ndarray, future_t: np.ndarray, period_days: int
) -> Dict[str, Any]:
    if len(y) < 5:
        return _naive_model(t, y, future_t, period_days)
    X = y[:-1].reshape(-1, 1)
    target = y[1:]
    model = _ridge_fit(X, target, alpha=0.3)
    fitted = np.empty_like(y)
    fitted[0] = y[0]
    fitted[1:] = _ridge_predict(model, X)
    predictions = []
    previous = float(y[-1])
    steps = max(1, len(future_t))
    for _ in range(steps):
        previous = float(_ridge_predict(model, np.array([[previous]]))[0])
        predictions.append(previous)
    return {
        "name": "ar1_ridge",
        "predictions": np.array(predictions, dtype=float),
        "fitted": fitted,
        "params": {
            "lag_coefficient": _round(float(model["weights"][0]), 6),
            "intercept": _round(float(model["intercept"]), 6),
        },
    }


def _candidate_models() -> List[Callable[..., Dict[str, Any]]]:
    return [_linear_model, _holt_model, _ar1_model, _naive_model]


def _future_dates(
    last_date: date,
    *,
    period_days: int,
    horizon: int,
    explicit: Optional[Sequence[Any]],
) -> List[date]:
    if explicit:
        parsed = [_parse_date(item) for item in explicit]
        values = [item for item in parsed if item is not None and item > last_date]
        if values:
            return values[:horizon]
    return [last_date + timedelta(days=period_days * step) for step in range(1, horizon + 1)]


def _confidence_label(
    *, points: int, evaluation: str, relative_rmse: Optional[float]
) -> str:
    if relative_rmse is None:
        return "low"
    if points >= 8 and evaluation == "backtest" and relative_rmse <= 0.15:
        return "high"
    if points >= 5 and relative_rmse <= 0.35:
        return "medium"
    return "low"


def fit_forecast(
    points: Sequence[Any],
    *,
    horizon: int = 3,
    period_days: Optional[int] = None,
    confidence_level: float = 0.95,
    future_dates: Optional[Sequence[Any]] = None,
    target_date: Optional[Any] = None,
    bounds: Tuple[Optional[float], Optional[float]] = (None, None),
    min_points: int = 3,
) -> Dict[str, Any]:
    """Fit and backtest time-series models, then project future values.

    ``points`` may contain dicts with ``date``/``value`` or ``(date, value)``
    tuples. Missing values are ignored. Forecasts include approximate
    residual-based prediction intervals and a model-selection trace.
    """
    aggregated = _aggregate_points(points)
    horizon = max(1, min(int(horizon), 24))
    confidence_level = max(0.5, min(float(confidence_level), 0.99))
    z_value = NormalDist().inv_cdf((1.0 + confidence_level) / 2.0)
    warnings: List[str] = []

    if len(aggregated) < max(2, min_points):
        return {
            "status": "insufficient_data",
            "method": "numpy_time_series_ml",
            "model": None,
            "horizon": horizon,
            "period_days": period_days,
            "confidence_level": _round(confidence_level, 2),
            "confidence": "low",
            "points_used": len(aggregated),
            "last_date": aggregated[-1]["date"].isoformat() if aggregated else None,
            "last_value": _round(aggregated[-1]["value"], 4) if aggregated else None,
            "forecast": [],
            "target_projection": None,
            "metrics": {"mae": None, "rmse": None, "mape_pct": None, "evaluation": None},
            "candidates": [],
            "detail": (
                f"At least {max(2, min_points)} measured time points are required "
                "for a forecast."
            ),
            "caveat": "Forecasts are model-based estimates, not guarantees.",
            "warnings": warnings,
        }

    dates = [item["date"] for item in aggregated]
    y = np.array([item["value"] for item in aggregated], dtype=float)
    first_date = dates[0]
    t = np.array([(item - first_date).days for item in dates], dtype=float)
    cadence = max(1, int(period_days)) if period_days else _cadence_days(dates)
    future = _future_dates(
        dates[-1], period_days=cadence, horizon=horizon, explicit=future_dates
    )
    future_t = np.array([(item - first_date).days for item in future], dtype=float)
    target = _parse_date(target_date)
    target_t: Optional[float] = None
    if target is not None and target > dates[-1]:
        target_t = float((target - first_date).days)

    # Backtest on a held-out tail when enough points exist. Candidate models
    # are trained only on the training slice to avoid evaluating on their own
    # training data.
    evaluation = "in_sample"
    selected_name: Optional[str] = None
    selected_metrics: Dict[str, Any] = {
        "mae": None,
        "rmse": None,
        "mape_pct": None,
    }
    candidate_rows: List[Dict[str, Any]] = []
    holdout = min(3, max(1, len(y) // 4)) if len(y) >= 5 else 0
    if holdout and len(y) - holdout >= 3:
        train_t, train_y = t[:-holdout], y[:-holdout]
        test_t, test_y = t[-holdout:], y[-holdout:]
        scored: List[Dict[str, Any]] = []
        for factory in _candidate_models():
            candidate = factory(train_t, train_y, test_t, cadence)
            predictions = np.asarray(candidate["predictions"], dtype=float)
            metrics = _error_metrics(test_y, predictions)
            scored.append(
                {
                    "model": candidate["name"],
                    "metrics": metrics,
                    "_mae": metrics["mae"]
                    if metrics["mae"] is not None
                    else float("inf"),
                    "_rmse": metrics["rmse"]
                    if metrics["rmse"] is not None
                    else float("inf"),
                }
            )
        if scored:
            scored.sort(
                key=lambda item: (
                    item["_mae"],
                    item["_rmse"],
                    _MODEL_PREFERENCE.get(item["model"], 99),
                )
            )
            selected = scored[0]
            selected_name = selected["model"]
            selected_metrics = selected["metrics"]
            evaluation = "backtest"
            for row in scored:
                candidate_rows.append(
                    {
                        "model": row["model"],
                        **row["metrics"],
                        "selected": row["model"] == selected_name,
                    }
                )
    else:
        # Small samples cannot support a meaningful holdout. Compare in-sample
        # fit but prefer simple models when the fit is not clearly better.
        scored = []
        for factory in _candidate_models():
            candidate = factory(t, y, future_t, cadence)
            fitted = np.asarray(candidate["fitted"], dtype=float)
            metrics = _error_metrics(y, fitted)
            scored.append(
                {
                    "model": candidate["name"],
                    "metrics": metrics,
                    "_rmse": metrics["rmse"]
                    if metrics["rmse"] is not None
                    else float("inf"),
                }
            )
        if scored:
            naive_rmse = next(
                (item["_rmse"] for item in scored if item["model"] == "naive"),
                float("inf"),
            )
            linear = next(
                (item for item in scored if item["model"] == "linear_trend"), None
            )
            if (
                linear is not None
                and len(y) >= 3
                and linear["_rmse"] <= naive_rmse * 0.98
            ):
                selected = linear
            else:
                selected = min(
                    scored,
                    key=lambda item: (
                        item["_rmse"],
                        _MODEL_PREFERENCE.get(item["model"], 99),
                    ),
                )
            selected_name = selected["model"]
            selected_metrics = selected["metrics"]
            for row in scored:
                candidate_rows.append(
                    {
                        "model": row["model"],
                        **row["metrics"],
                        "selected": row["model"] == selected_name,
                    }
                )

    if selected_name is None:
        selected_name = "naive"

    # Refit the selected model on all observations for the final projection.
    future_for_fit = future_t
    if target_t is not None:
        future_for_fit = np.append(future_t, target_t)
    selected_candidate: Optional[Dict[str, Any]] = None
    for factory in _candidate_models():
        candidate = factory(t, y, future_for_fit, cadence)
        if candidate["name"] == selected_name:
            selected_candidate = candidate
            break
    if selected_candidate is None:
        selected_candidate = _naive_model(t, y, future_for_fit, cadence)
        selected_name = "naive"

    predictions = np.asarray(selected_candidate["predictions"], dtype=float)
    future_predictions = predictions[: len(future_t)]
    target_prediction = (
        float(predictions[len(future_t)])
        if target_t is not None and len(predictions) > len(future_t)
        else None
    )

    fitted = np.asarray(selected_candidate["fitted"], dtype=float)
    residual_rmse = float(np.sqrt(np.mean((y - fitted) ** 2)))
    selected_rmse = selected_metrics.get("rmse")
    sigma = max(
        residual_rmse,
        float(selected_rmse) if isinstance(selected_rmse, (int, float)) else 0.0,
    )
    if sigma <= 1e-9:
        sigma = max(abs(float(np.mean(y))) * 0.08, 0.5)

    def clamp(value: float, *, lower_bound: Optional[float] = None, upper_bound: Optional[float] = None) -> float:
        result = value
        if lower_bound is not None:
            result = max(lower_bound, result)
        if upper_bound is not None:
            result = min(upper_bound, result)
        return result

    lower_bound, upper_bound = bounds
    if lower_bound is None and bool(np.all(y >= 0)):
        lower_bound = 0.0

    def interval_for(step: int) -> Tuple[float, float]:
        distance = max(1, step)
        margin = z_value * sigma * math.sqrt(1.0 + (distance - 1) * 0.6)
        return margin, distance

    forecast_rows: List[Dict[str, Any]] = []
    for index, (forecast_date, value) in enumerate(
        zip(future, future_predictions), start=1
    ):
        margin, _ = interval_for(index)
        raw_value = float(value)
        lower = raw_value - margin
        upper = raw_value + margin
        forecast_rows.append(
            {
                "date": forecast_date.isoformat(),
                "value": _round(clamp(raw_value, lower_bound=lower_bound, upper_bound=upper_bound), 4),
                "lower": _round(clamp(lower, lower_bound=lower_bound, upper_bound=upper_bound), 4),
                "upper": _round(clamp(upper, lower_bound=lower_bound, upper_bound=upper_bound), 4),
            }
        )

    target_projection = None
    if target_t is not None and target_prediction is not None:
        step = max(1, int(round((target - dates[-1]).days / cadence)))
        margin, _ = interval_for(step)
        raw_value = float(target_prediction)
        target_projection = {
            "date": target.isoformat(),
            "value": _round(clamp(raw_value, lower_bound=lower_bound, upper_bound=upper_bound), 4),
            "lower": _round(clamp(raw_value - margin, lower_bound=lower_bound, upper_bound=upper_bound), 4),
            "upper": _round(clamp(raw_value + margin, lower_bound=lower_bound, upper_bound=upper_bound), 4),
            "steps": step,
        }

    mean_abs_y = max(float(np.mean(np.abs(y))), 1e-9)
    relative_rmse = float(selected_metrics.get("rmse") or 0.0) / mean_abs_y
    confidence = _confidence_label(
        points=len(y), evaluation=evaluation, relative_rmse=relative_rmse
    )
    if len(y) < 5:
        warnings.append(
            f"Only {len(y)} measured point(s) were available; forecast confidence is low."
        )
    if evaluation == "in_sample":
        warnings.append(
            "Too few points were available for a holdout backtest; error metrics are in-sample."
        )
    if cadence and dates and len(set(dates)) >= 2:
        diffs = {(dates[index] - dates[index - 1]).days for index in range(1, len(dates))}
        if len(diffs) > 1:
            warnings.append(
                "Time points are irregularly spaced; the forecast uses an estimated "
                f"{cadence}-day cadence."
            )

    return {
        "status": "ok",
        "method": "numpy_time_series_ml",
        "model": selected_name,
        "horizon": horizon,
        "period_days": cadence,
        "confidence_level": _round(confidence_level, 2),
        "confidence": confidence,
        "points_used": len(y),
        "last_date": dates[-1].isoformat(),
        "last_value": _round(float(y[-1]), 4),
        "forecast": forecast_rows,
        "target_projection": target_projection,
        "metrics": {
            **selected_metrics,
            "evaluation": evaluation,
        },
        "candidates": candidate_rows,
        "detail": None,
        "caveat": (
            "Forecasts are model-based projections with approximate uncertainty. "
            "They are not guarantees and require review against programme context."
        ),
        "warnings": warnings,
    }


def _tokenize(text: str) -> List[str]:
    return _TOKEN_PATTERN.findall(str(text or "").lower())


def build_tfidf(
    documents: Sequence[Sequence[str]],
    *,
    max_features: int = 1200,
) -> Tuple[np.ndarray, List[str]]:
    if not documents:
        return np.zeros((0, 0), dtype=float), []
    document_frequency: Counter = Counter()
    for tokens in documents:
        document_frequency.update(set(tokens))
    terms = [
        term
        for term, _ in sorted(
            document_frequency.items(), key=lambda item: (-item[1], item[0])
        )
        if term
    ][: max(1, max_features)]
    if not terms:
        return np.zeros((len(documents), 0), dtype=float), []
    index = {term: position for position, term in enumerate(terms)}
    matrix = np.zeros((len(documents), len(terms)), dtype=float)
    total_documents = len(documents)
    for row_index, tokens in enumerate(documents):
        counts = Counter(tokens)
        length = max(1, sum(counts.values()))
        for term, count in counts.items():
            position = index.get(term)
            if position is None:
                continue
            tf = count / length
            idf = math.log((1.0 + total_documents) / (1.0 + document_frequency[term])) + 1.0
            matrix[row_index, position] = tf * idf
    norms = np.linalg.norm(matrix, axis=1, keepdims=True)
    norms[norms < 1e-12] = 1.0
    return matrix / norms, terms


def _softmax(scores: np.ndarray) -> np.ndarray:
    shifted = scores - np.max(scores, axis=1, keepdims=True)
    exponentials = np.exp(shifted)
    totals = np.sum(exponentials, axis=1, keepdims=True)
    totals[totals < 1e-12] = 1.0
    return exponentials / totals


def _train_logistic(
    X: np.ndarray,
    labels: np.ndarray,
    classes: List[str],
    *,
    iterations: int = 180,
    learning_rate: float = 0.6,
    l2: float = 0.03,
) -> Dict[str, Any]:
    n, features = X.shape
    augmented = np.hstack([np.ones((n, 1)), X])
    one_hot = np.zeros((n, len(classes)), dtype=float)
    for row, label in enumerate(labels):
        one_hot[row, label] = 1.0
    weights = np.zeros((features + 1, len(classes)), dtype=float)
    class_counts = np.maximum(one_hot.sum(axis=0), 1.0)
    class_weights = n / (len(classes) * class_counts)
    sample_weights = class_weights[labels]
    for _ in range(iterations):
        probabilities = _softmax(augmented @ weights)
        errors = (probabilities - one_hot) * sample_weights[:, None]
        gradient = augmented.T @ errors / n
        gradient[1:] += l2 * weights[1:]
        weights -= learning_rate * gradient
        if float(np.max(np.abs(gradient))) < 1e-6:
            break
    probabilities = _softmax(augmented @ weights)
    predictions = np.argmax(probabilities, axis=1)
    accuracy = float(np.mean(predictions == labels)) if n else 0.0
    return {
        "weights": weights,
        "classes": classes,
        "accuracy": accuracy,
        "probabilities": probabilities,
    }


def _predict_logistic(model: Dict[str, Any], X: np.ndarray) -> np.ndarray:
    augmented = np.hstack([np.ones((len(X), 1)), X])
    return _softmax(augmented @ model["weights"])


def _centroid_model(X: np.ndarray, labels: np.ndarray, classes: List[str]) -> Dict[str, Any]:
    centroids = []
    for class_index in range(len(classes)):
        members = X[labels == class_index]
        if len(members) == 0:
            centroids.append(np.zeros(X.shape[1], dtype=float))
            continue
        centroid = members.mean(axis=0)
        norm = float(np.linalg.norm(centroid))
        centroids.append(centroid / norm if norm > 1e-12 else centroid)
    matrix = np.vstack(centroids)
    probabilities = _softmax((X @ matrix.T) * 4.0)
    predictions = np.argmax(probabilities, axis=1)
    accuracy = float(np.mean(predictions == labels)) if len(labels) else 0.0
    return {
        "centroids": matrix,
        "classes": classes,
        "accuracy": accuracy,
        "probabilities": probabilities,
    }


def _predict_centroid(model: Dict[str, Any], X: np.ndarray) -> np.ndarray:
    return _softmax((X @ model["centroids"].T) * 4.0)


def _probability_rows(
    probabilities: np.ndarray, classes: List[str], *, limit: int = 3
) -> List[Dict[str, Any]]:
    rows = []
    for index in np.argsort(probabilities)[::-1][:limit]:
        rows.append(
            {
                "category": classes[int(index)],
                "probability": _round(float(probabilities[int(index)]), 4),
            }
        )
    return rows


def classify_qualitative_records(
    records: Sequence[Dict[str, Any]],
    *,
    tokenize_fn: Optional[Callable[[str], List[str]]] = None,
    stopwords: Optional[set] = None,
    max_features: int = 1200,
    max_predictions: int = 50,
) -> Dict[str, Any]:
    """Train a TF-IDF category classifier and predict missing categories."""
    tokenizer = tokenize_fn or _tokenize
    stop = stopwords if stopwords is not None else _DEFAULT_STOPWORDS
    prepared: List[Dict[str, Any]] = []
    for record in records:
        text = str(record.get("text") or "")
        tokens = [token for token in tokenizer(text) if token not in stop]
        if not tokens:
            continue
        raw_category = record.get("category")
        category = str(raw_category).strip() if raw_category is not None else ""
        key = category.lower()
        prepared.append(
            {
                "id": str(record.get("id") or ""),
                "tokens": tokens,
                "category": category,
                "key": key,
                "missing": not category or key in {"uncategorized", "unknown"},
            }
        )

    labeled = [item for item in prepared if not item["missing"]]
    unlabeled = [item for item in prepared if item["missing"]]
    classes: List[str] = []
    display: Dict[str, str] = {}
    for item in labeled:
        if item["key"] not in display:
            display[item["key"]] = item["category"][:80]
            classes.append(item["key"])
    classes.sort(key=lambda value: (-sum(1 for item in labeled if item["key"] == value), value))

    base = {
        "enabled": True,
        "status": "insufficient_labels",
        "method": None,
        "labeled_count": len(labeled),
        "unlabeled_count": len(unlabeled),
        "category_count": len(classes),
        "categories": [display[value] for value in classes],
        "training_accuracy": None,
        "predictions": [],
        "predictions_truncated": False,
        "requires_human_review": True,
        "detail": None,
        "caveat": (
            "Category predictions are statistical suggestions trained only on "
            "this project's labelled records; review them before use."
        ),
    }
    if not prepared:
        base["status"] = "no_records"
        base["detail"] = "No qualitative records with usable text were supplied."
        return base
    if len(classes) < 2 or len(labeled) < 2:
        base["detail"] = (
            "At least two categories and two labelled records are required to "
            "train a category classifier."
        )
        return base

    matrix, terms = build_tfidf(
        [item["tokens"] for item in prepared], max_features=max_features
    )
    if matrix.shape[1] == 0:
        base["detail"] = "No usable text features were available for classification."
        return base
    labeled_indexes = [index for index, item in enumerate(prepared) if not item["missing"]]
    unlabeled_indexes = [index for index, item in enumerate(prepared) if item["missing"]]
    label_lookup = {value: index for index, value in enumerate(classes)}
    labels = np.array(
        [label_lookup[prepared[index]["key"]] for index in labeled_indexes], dtype=int
    )
    train_X = matrix[labeled_indexes]

    model: Dict[str, Any]
    method: str
    if len(labeled) >= 4:
        try:
            model = _train_logistic(train_X, labels, classes)
            method = "tfidf_logistic_regression"
        except Exception:
            model = _centroid_model(train_X, labels, classes)
            method = "tfidf_centroid"
    else:
        model = _centroid_model(train_X, labels, classes)
        method = "tfidf_centroid"

    predictions: List[Dict[str, Any]] = []
    if unlabeled_indexes:
        probabilities = (
            _predict_logistic(model, matrix[unlabeled_indexes])
            if method == "tfidf_logistic_regression"
            else _predict_centroid(model, matrix[unlabeled_indexes])
        )
        for row_index, record_index in enumerate(unlabeled_indexes):
            row = probabilities[row_index]
            best = int(np.argmax(row))
            predictions.append(
                {
                    "record_id": prepared[record_index]["id"],
                    "predicted_category": display[classes[best]],
                    "confidence": _round(float(row[best]), 4),
                    "probabilities": _probability_rows(row, classes),
                    "requires_human_review": True,
                }
            )
    truncated = len(predictions) > max_predictions
    predictions = predictions[:max_predictions]

    base.update(
        {
            "status": "trained",
            "method": method,
            "training_accuracy": _round(float(model["accuracy"]), 4),
            "predictions": predictions,
            "predictions_truncated": truncated,
            "feature_count": int(matrix.shape[1]),
            "detail": (
                f"Trained on {len(labeled)} labelled record(s) across "
                f"{len(classes)} category/categories; predicted "
                f"{len(predictions)} unlabelled record(s)."
            ),
        }
    )
    if method == "tfidf_centroid":
        base["caveat"] = (
            "A small labelled sample was available, so a nearest-centroid "
            "classifier was used. Predictions are low-confidence suggestions "
            "requiring human review."
        )
    return base


def cluster_qualitative_records(
    records: Sequence[Dict[str, Any]],
    *,
    tokenize_fn: Optional[Callable[[str], List[str]]] = None,
    stopwords: Optional[set] = None,
    sentiment_fn: Optional[Callable[[str], Tuple[str, int]]] = None,
    max_features: int = 1200,
    max_clusters: int = 5,
) -> Dict[str, Any]:
    """Cluster sanitized qualitative records using deterministic TF-IDF k-means."""
    tokenizer = tokenize_fn or _tokenize
    stop = stopwords if stopwords is not None else _DEFAULT_STOPWORDS
    prepared = []
    for record in records:
        tokens = [
            token
            for token in tokenizer(str(record.get("text") or ""))
            if token not in stop
        ]
        if tokens:
            prepared.append({"record": record, "tokens": tokens})
    base = {
        "enabled": True,
        "status": "insufficient_data",
        "method": "tfidf_kmeans",
        "cluster_count": 0,
        "clusters": [],
        "detail": None,
        "requires_human_review": True,
        "caveat": (
            "Unsupervised clusters are exploratory groupings of sanitized text. "
            "They are not validated themes and require human interpretation."
        ),
    }
    if len(prepared) < 4:
        base["detail"] = "At least four qualitative records with text are required for clustering."
        return base
    matrix, terms = build_tfidf(
        [item["tokens"] for item in prepared], max_features=max_features
    )
    if matrix.shape[1] < 2:
        base["detail"] = "Not enough distinct text features were available for clustering."
        return base
    document_count = matrix.shape[0]
    cluster_count = min(max_clusters, max(2, int(round(math.sqrt(document_count)))))
    cluster_count = min(cluster_count, document_count)

    # Deterministic farthest-first initialisation, then cosine k-means.
    chosen = [0]
    while len(chosen) < cluster_count:
        similarities = matrix @ matrix[chosen].T
        nearest = np.max(similarities, axis=1)
        candidates = [index for index in range(document_count) if index not in chosen]
        next_index = min(candidates, key=lambda index: (nearest[index], index))
        chosen.append(next_index)
    centroids = matrix[chosen].copy()
    assignments = np.full(document_count, -1, dtype=int)
    for _ in range(30):
        similarities = matrix @ centroids.T
        new_assignments = np.argmax(similarities, axis=1)
        # Reassign a point to any empty cluster so every cluster is represented.
        for cluster_index in range(cluster_count):
            if not bool(np.any(new_assignments == cluster_index)):
                farthest = int(np.argmin(np.max(similarities, axis=1)))
                new_assignments[farthest] = cluster_index
        if bool(np.array_equal(new_assignments, assignments)):
            assignments = new_assignments
            break
        assignments = new_assignments
        for cluster_index in range(cluster_count):
            members = matrix[assignments == cluster_index]
            if len(members) == 0:
                continue
            centroid = members.mean(axis=0)
            norm = float(np.linalg.norm(centroid))
            centroids[cluster_index] = centroid / norm if norm > 1e-12 else centroid

    clusters: List[Dict[str, Any]] = []
    for cluster_index in range(cluster_count):
        indexes = [index for index in range(document_count) if assignments[index] == cluster_index]
        if not indexes:
            continue
        centroid = centroids[cluster_index]
        top_positions = np.argsort(centroid)[::-1][:8]
        top_terms = [
            terms[int(position)]
            for position in top_positions
            if float(centroid[int(position)]) > 0
        ][:5]
        scores: List[float] = []
        record_ids: List[str] = []
        dates: List[date] = []
        for index in indexes:
            record = prepared[index]["record"]
            record_ids.append(str(record.get("id") or ""))
            parsed = _parse_date(record.get("date"))
            if parsed is not None:
                dates.append(parsed)
            if sentiment_fn is not None:
                _, score = sentiment_fn(str(record.get("text") or ""))
                scores.append(float(score))
        clusters.append(
            {
                "cluster_id": f"cluster-{len(clusters) + 1}",
                "label": ", ".join(term.title() for term in top_terms[:3]) or "Unlabelled cluster",
                "top_terms": top_terms,
                "record_count": len(indexes),
                "record_ids": record_ids[:20],
                "mean_sentiment_score": _round(float(np.mean(scores)), 2)
                if scores
                else None,
                "date_start": min(dates).isoformat() if dates else None,
                "date_end": max(dates).isoformat() if dates else None,
            }
        )
    clusters.sort(key=lambda item: (-item["record_count"], item["label"].lower()))
    for index, cluster in enumerate(clusters, start=1):
        cluster["cluster_id"] = f"cluster-{index}"
    if len(clusters) < 2:
        base["detail"] = "The supplied records were too similar to form distinct clusters."
        base["clusters"] = clusters
        return base
    base.update(
        {
            "status": "ok",
            "cluster_count": len(clusters),
            "clusters": clusters,
            "feature_count": int(matrix.shape[1]),
            "detail": (
                f"Grouped {document_count} record(s) into {len(clusters)} exploratory "
                "TF-IDF cluster(s)."
            ),
        }
    )
    return base


__all__ = [
    "build_tfidf",
    "classify_qualitative_records",
    "cluster_qualitative_records",
    "fit_forecast",
]

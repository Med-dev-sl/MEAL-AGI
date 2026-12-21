"""Longitudinal project analysis memory.

The service does not train or fine-tune a model on NGO data. Instead it keeps
per-project analysis snapshots and computes transparent changes between runs,
so drafts can reference what changed and recurring themes across analyses.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional


def _number(value: Any) -> Optional[float]:
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _theme_map(result: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    themes = (result.get("qualitative") or {}).get("themes") or []
    mapping: Dict[str, Dict[str, Any]] = {}
    for theme in themes:
        if isinstance(theme, dict) and isinstance(theme.get("name"), str):
            key = theme["name"].strip().lower()
            if key:
                mapping[key] = theme
    return mapping


def _indicator_progress(result: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    indicators = (result.get("statistical") or {}).get("indicators") or []
    mapping: Dict[str, Dict[str, Any]] = {}
    for indicator in indicators:
        if not isinstance(indicator, dict):
            continue
        key = str(indicator.get("id") or indicator.get("title") or "").strip().lower()
        if key:
            mapping[key] = indicator
    return mapping


def _series_last_values(result: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    series = (result.get("statistical") or {}).get("series") or []
    mapping: Dict[str, Dict[str, Any]] = {}
    for item in series:
        if not isinstance(item, dict):
            continue
        key = f"{item.get('metric')}::{item.get('group')}".strip().lower()
        if key:
            mapping[key] = item
    return mapping


def _add_change(
    changes: List[Dict[str, Any]],
    *,
    metric: str,
    label: str,
    previous: Optional[float],
    current: Optional[float],
    unit: str,
    digits: int = 2,
) -> None:
    if previous is None or current is None:
        return
    delta = round(current - previous, digits)
    changes.append(
        {
            "metric": metric,
            "label": label,
            "previous": round(previous, digits),
            "current": round(current, digits),
            "delta": delta,
            "unit": unit,
        }
    )


def build_learning_memory(
    prior_results: List[Dict[str, Any]],
    current_result: Dict[str, Any],
) -> Dict[str, Any]:
    has_stats = isinstance(current_result.get("statistical"), dict)
    has_qual = isinstance(current_result.get("qualitative"), dict)
    current_stats = (
        current_result.get("statistical", {}).get("summary", {}) if has_stats else {}
    )
    current_qual = (
        current_result.get("qualitative", {}).get("summary", {}) if has_qual else {}
    )
    current_themes = _theme_map(current_result) if has_qual else {}

    comparable_prior = [
        result
        for result in prior_results
        if (has_stats and isinstance(result.get("statistical"), dict))
        or (has_qual and isinstance(result.get("qualitative"), dict))
    ]
    if not comparable_prior:
        return {
            "has_previous": False,
            "previous_analysis_id": None,
            "previous_created_at": None,
            "history_analyzed": len(prior_results),
            "changes": [],
            "indicator_changes": [],
            "series_changes": [],
            "recurring_themes": [],
            "new_themes": sorted(theme["name"] for theme in current_themes.values()),
            "dropped_themes": [],
            "historical_theme_counts": [],
            "observations": [
                "Baseline analysis stored for this project; future analyses will "
                "compare changes and recurring themes."
            ],
            "note": "No model training or fine-tuning is performed; this is project-scoped analysis memory.",
        }

    previous = comparable_prior[0]
    stats_prior = [
        result for result in prior_results if isinstance(result.get("statistical"), dict)
    ]
    qual_prior = [
        result for result in prior_results if isinstance(result.get("qualitative"), dict)
    ]
    previous_stats = (
        stats_prior[0].get("statistical", {}).get("summary", {}) if stats_prior else {}
    )
    previous_qual = (
        qual_prior[0].get("qualitative", {}).get("summary", {}) if qual_prior else {}
    )
    changes: List[Dict[str, Any]] = []

    if has_stats and stats_prior:
        _add_change(
            changes,
            metric="mean_indicator_progress_pct",
            label="Mean indicator progress",
            previous=_number(previous_stats.get("average_progress_pct")),
            current=_number(current_stats.get("average_progress_pct")),
            unit="percentage_points",
            digits=1,
        )
        _add_change(
            changes,
            metric="action_completion_rate_pct",
            label="Action completion rate",
            previous=_number(previous_stats.get("action_completion_rate_pct")),
            current=_number(current_stats.get("action_completion_rate_pct")),
            unit="percentage_points",
            digits=1,
        )
    if has_qual and qual_prior:
        _add_change(
            changes,
            metric="qualitative_record_count",
            label="Qualitative records analyzed",
            previous=_number(previous_qual.get("record_count")),
            current=_number(current_qual.get("record_count")),
            unit="records",
            digits=0,
        )
        _add_change(
            changes,
            metric="theme_count",
            label="Qualitative themes",
            previous=_number(previous_qual.get("theme_count")),
            current=_number(current_qual.get("theme_count")),
            unit="themes",
            digits=0,
        )

    current_indicators = _indicator_progress(current_result) if has_stats else {}
    previous_indicators = _indicator_progress(stats_prior[0]) if stats_prior else {}
    indicator_changes: List[Dict[str, Any]] = []
    for key, indicator in current_indicators.items():
        old = previous_indicators.get(key)
        if not old:
            continue
        old_progress = _number(old.get("progress_pct"))
        new_progress = _number(indicator.get("progress_pct"))
        if old_progress is None or new_progress is None:
            continue
        delta = round(new_progress - old_progress, 1)
        if abs(delta) < 0.1:
            continue
        indicator_changes.append(
            {
                "key": key,
                "label": indicator.get("title") or key,
                "previous_progress_pct": round(old_progress, 1),
                "current_progress_pct": round(new_progress, 1),
                "delta_percentage_points": delta,
                "unit": indicator.get("unit"),
            }
        )
    indicator_changes.sort(key=lambda item: abs(item["delta_percentage_points"]), reverse=True)
    indicator_changes = indicator_changes[:12]

    current_series = _series_last_values(current_result) if has_stats else {}
    previous_series = _series_last_values(stats_prior[0]) if stats_prior else {}
    series_changes: List[Dict[str, Any]] = []
    for key, item in current_series.items():
        old = previous_series.get(key)
        if not old:
            continue
        old_value = _number(old.get("last_value"))
        new_value = _number(item.get("last_value"))
        if old_value is None or new_value is None:
            continue
        delta = round(new_value - old_value, 2)
        if abs(delta) < 1e-9:
            continue
        series_changes.append(
            {
                "key": key,
                "metric": item.get("metric"),
                "group": item.get("group"),
                "previous_last_value": round(old_value, 2),
                "current_last_value": round(new_value, 2),
                "delta": delta,
                "unit": item.get("unit"),
            }
        )
    series_changes.sort(key=lambda item: abs(item["delta"]), reverse=True)
    series_changes = series_changes[:8]

    historical_counts: Dict[str, int] = {}
    display_names: Dict[str, str] = {}
    for result in qual_prior:
        for key, theme in _theme_map(result).items():
            historical_counts[key] = historical_counts.get(key, 0) + 1
            display_names[key] = theme["name"]

    recurring_themes = []
    historical_theme_counts = []
    for key, theme in current_themes.items():
        previous_occurrences = historical_counts.get(key, 0)
        historical_theme_counts.append(
            {
                "name": theme["name"],
                "previous_occurrences": previous_occurrences,
                "current_record_count": theme.get("record_count"),
            }
        )
        if previous_occurrences > 0:
            recurring_themes.append(
                {
                    "name": theme["name"],
                    "previous_occurrences": previous_occurrences,
                    "current_record_count": theme.get("record_count"),
                }
            )
    historical_theme_counts.sort(
        key=lambda item: (-item["previous_occurrences"], item["name"].lower())
    )
    recurring_themes.sort(
        key=lambda item: (-item["previous_occurrences"], item["name"].lower())
    )
    new_themes = sorted(
        theme["name"]
        for key, theme in current_themes.items()
        if historical_counts.get(key, 0) == 0
    ) if has_qual else []
    dropped_themes = (
        sorted(display_names[key] for key in historical_counts if key not in current_themes)
        if has_qual
        else []
    )

    observations: List[str] = []
    for change in changes:
        if abs(change["delta"]) < 1e-9:
            continue
        direction = "increased" if change["delta"] > 0 else "decreased"
        if change["unit"] == "percentage_points":
            observations.append(
                f"{change['label']} {direction} by "
                f"{abs(change['delta']):.1f} percentage points since the previous "
                f"analysis ({change['previous']} -> {change['current']})."
            )
        else:
            observations.append(
                f"{change['label']} {direction} from {change['previous']} to "
                f"{change['current']} since the previous analysis."
            )
    if indicator_changes:
        top = indicator_changes[0]
        direction = "up" if top["delta_percentage_points"] > 0 else "down"
        observations.append(
            f"Largest indicator movement: \"{top['label']}\" moved {direction} "
            f"{abs(top['delta_percentage_points']):.1f} percentage points "
            f"({top['previous_progress_pct']}% -> {top['current_progress_pct']}%)."
        )
    if new_themes:
        observations.append(
            f"{len(new_themes)} new qualitative theme(s) appeared since the previous analysis."
        )
    if recurring_themes:
        observations.append(
            f"{len(recurring_themes)} theme(s) recur from earlier analyses, including "
            f"\"{recurring_themes[0]['name']}\"."
        )
    if not observations:
        observations.append(
            "No material change was detected compared with the previous analysis snapshot."
        )

    return {
        "has_previous": True,
        "previous_analysis_id": previous.get("analysis_id"),
        "previous_created_at": previous.get("generated_at"),
        "history_analyzed": len(prior_results),
        "changes": changes,
        "indicator_changes": indicator_changes,
        "series_changes": series_changes,
        "recurring_themes": recurring_themes,
        "new_themes": new_themes,
        "dropped_themes": dropped_themes,
        "historical_theme_counts": historical_theme_counts,
        "observations": observations[:12],
        "note": "No model training or fine-tuning is performed; this is project-scoped analysis memory.",
    }

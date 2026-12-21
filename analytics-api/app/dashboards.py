"""Build a Tableau/Power BI-style, platform-neutral dashboard specification.

The specification contains KPI cards, chart-ready datasets, tables, notes, and
a responsive 12-column page layout. It is deterministic and derived only from
the project-scoped analysis result. A standalone HTML renderer lives in
``dashboard_html.py``.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

STATUS_LABELS = {
    "achieved": "Achieved",
    "on_track": "On track",
    "at_risk": "At risk",
    "off_track": "Off track",
    "not_measured": "Not measured",
    "not_assessable": "Not assessable",
}

ORIGIN_LABELS = {
    "ollama": "Ollama AI draft",
    "deterministic": "Deterministic baseline",
}


def _label(value: Any, fallback: str = "Unknown") -> str:
    text = str(value or "").strip()
    return text or fallback


def _unit_text(unit: Any) -> str:
    text = str(unit or "").strip()
    return f" ({text})" if text else ""


def _sample_points(points: List[Dict[str, Any]], limit: int = 200) -> List[Dict[str, Any]]:
    if len(points) <= limit:
        return points
    count = len(points)
    indexes = sorted({round(i * (count - 1) / (limit - 1)) for i in range(limit)})
    return [points[i] for i in indexes]


def _add_page(pages: List[Dict[str, Any]], page_id: str, title: str) -> None:
    pages.append({"id": page_id, "title": title})


def _widget(kind: str, widget_id: str, span: int = 12, **extra: Any) -> Dict[str, Any]:
    item: Dict[str, Any] = {
        "kind": kind,
        "id": widget_id,
        "span": max(1, min(12, int(span))),
    }
    item.update(extra)
    return item


def _kpi(
    kpi_id: str,
    label: str,
    value: Any,
    *,
    unit: Optional[str] = None,
    helper: Optional[str] = None,
    tone: str = "neutral",
) -> Dict[str, Any]:
    return {
        "id": kpi_id,
        "label": label,
        "value": value,
        "unit": unit,
        "helper": helper,
        "tone": tone,
    }


def _chart(
    chart_id: str,
    title: str,
    chart_type: str,
    data: List[Dict[str, Any]],
    *,
    subtitle: Optional[str] = None,
    orientation: Optional[str] = None,
    x_label: Optional[str] = None,
    y_label: Optional[str] = None,
    series_label: Optional[str] = None,
    value_format: str = "number",
    value_label: Optional[str] = None,
    x_labels: Optional[List[str]] = None,
    y_labels: Optional[List[str]] = None,
    empty_message: str = "No data available for this chart.",
) -> Dict[str, Any]:
    chart: Dict[str, Any] = {
        "id": chart_id,
        "title": title,
        "subtitle": subtitle,
        "type": chart_type,
        "orientation": orientation,
        "x_label": x_label,
        "y_label": y_label,
        "series_label": series_label,
        "value_format": value_format,
        "value_label": value_label,
        "data": data,
        "empty_message": empty_message,
    }
    if x_labels is not None:
        chart["x_labels"] = x_labels
    if y_labels is not None:
        chart["y_labels"] = y_labels
    return chart


def _note_widget(
    widget_id: str,
    title: str,
    items: List[str],
    *,
    kind: str = "info",
    empty_message: str = "No items to display.",
) -> Dict[str, Any]:
    return {
        "id": widget_id,
        "title": title,
        "kind": kind,
        "items": [str(item) for item in items if str(item).strip()],
        "empty_message": empty_message,
    }


def _table_widget(
    table_id: str,
    title: str,
    columns: List[Dict[str, str]],
    rows: List[Dict[str, Any]],
    *,
    subtitle: Optional[str] = None,
    empty_message: str = "No rows to display.",
) -> Dict[str, Any]:
    return {
        "id": table_id,
        "title": title,
        "subtitle": subtitle,
        "columns": columns,
        "rows": rows,
        "empty_message": empty_message,
    }


def _donut_data(rows: List[Dict[str, Any]], key: str = "category") -> List[Dict[str, Any]]:
    data = []
    for row in rows:
        count = row.get("count")
        if isinstance(count, int) and count > 0:
            data.append(
                {
                    "label": STATUS_LABELS.get(
                        str(row.get(key) or "").lower(),
                        _label(row.get(key)).replace("_", " ").title(),
                    ),
                    "value": count,
                }
            )
    return data


def _line_charts(series: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    charts: List[Dict[str, Any]] = []
    for index, item in enumerate(series[:8]):
        points = item.get("points") or []
        measured = [
            {"x": point.get("date"), "y": point.get("value")}
            for point in _sample_points(points)
            if point.get("date") is not None and point.get("value") is not None
        ]
        if not measured:
            continue
        metric = _label(item.get("metric"), "Metric")
        group = _label(item.get("group"), "All")
        title = metric if group == "All" else f"{metric} — {group}"
        parts: List[str] = []
        unit = _unit_text(item.get("unit"))
        if item.get("change") is not None:
            change = f"Change {item['change']:+.2f}"
            if item.get("change_pct") is not None:
                change += f" ({item['change_pct']:+.1f}%)"
            parts.append(change)
        if item.get("trend_direction"):
            parts.append(str(item["trend_direction"]).replace("_", " "))
        if len(points) > 200:
            parts.append(f"showing 200 of {len(points)} points")
        charts.append(
            _chart(
                f"series-line-{index + 1}",
                title,
                "line",
                measured,
                subtitle=" • ".join(parts) or None,
                x_label="Date",
                y_label=f"Value{unit}",
                value_format="number",
                empty_message="No measured time-series points are available.",
            )
        )
    return charts


def _build_privacy_notes(result: Dict[str, Any]) -> List[str]:
    notes: List[str] = []
    privacy = result.get("privacy") if isinstance(result.get("privacy"), dict) else {}
    statistical = privacy.get("statistical") if isinstance(privacy.get("statistical"), dict) else {}
    qualitative = privacy.get("qualitative") if isinstance(privacy.get("qualitative"), dict) else {}
    excluded_other = statistical.get("excluded_other_project")
    if isinstance(excluded_other, int) and excluded_other > 0:
        notes.append(
            f"{excluded_other} statistical record(s) from another project were excluded."
        )
    qual_excluded = qualitative.get("excluded") if isinstance(qualitative.get("excluded"), dict) else {}
    qual_other = qual_excluded.get("other_project")
    if isinstance(qual_other, int) and qual_other > 0:
        notes.append(f"{qual_other} qualitative record(s) from another project were excluded.")

    total_excluded = 0
    for key in ("restricted", "confidential", "restricted_source_type"):
        value = qual_excluded.get(key)
        if isinstance(value, int):
            total_excluded += value
    if total_excluded:
        notes.append(
            f"{total_excluded} restricted or confidential qualitative record(s) were excluded "
            "before analysis."
        )
    redactions = qualitative.get("redactions") if isinstance(qualitative.get("redactions"), dict) else {}
    redaction_count = sum(
        int(value) for value in redactions.values() if isinstance(value, (int, float))
    )
    if redaction_count:
        notes.append(
            f"De-identification replaced {redaction_count} direct identifier pattern(s) "
            "before qualitative analysis."
        )
    truncated = qualitative.get("truncated_records")
    if isinstance(truncated, int) and truncated > 0:
        notes.append(
            f"{truncated} qualitative record(s) were truncated to the configured text limit."
        )
    over_limit = qual_excluded.get("over_record_limit")
    if isinstance(over_limit, int) and over_limit > 0:
        notes.append(
            f"{over_limit} qualitative record(s) exceeded the per-analysis limit and were not analyzed."
        )
    return notes


def build_dashboard_spec(result: Dict[str, Any]) -> Dict[str, Any]:
    project = result.get("project") if isinstance(result.get("project"), dict) else {}
    project_name = _label(project.get("name"), _label(result.get("project_id"), "Project"))
    stats = result.get("statistical") if isinstance(result.get("statistical"), dict) else None
    qual = result.get("qualitative") if isinstance(result.get("qualitative"), dict) else None
    learning = result.get("learning") if isinstance(result.get("learning"), dict) else {}
    ai_brief = result.get("ai_brief") if isinstance(result.get("ai_brief"), dict) else {}
    predictive = (
        result.get("predictive") if isinstance(result.get("predictive"), dict) else {}
    )
    predictive_summary = (
        predictive.get("summary")
        if isinstance(predictive.get("summary"), dict)
        else {}
    )
    predictive_active = bool(
        predictive.get("enabled") and predictive_summary.get("has_output")
    )

    pages: List[Dict[str, Any]] = []
    page_widgets: Dict[str, List[Dict[str, Any]]] = {}
    _add_page(pages, "overview", "Overview")
    page_widgets["overview"] = []
    if stats is not None:
        _add_page(pages, "quantitative", "Quantitative")
        page_widgets["quantitative"] = []
    if qual is not None:
        _add_page(pages, "qualitative", "Qualitative")
        page_widgets["qualitative"] = []
    if predictive_active:
        _add_page(pages, "predictive", "Forecast & ML")
        page_widgets["predictive"] = []
    _add_page(pages, "learning", "Learning memory")
    page_widgets["learning"] = []

    kpis: List[Dict[str, Any]] = []
    charts: List[Dict[str, Any]] = []
    tables: List[Dict[str, Any]] = []
    notes: List[Dict[str, Any]] = []

    def add_chart(page: str, chart: Dict[str, Any], span: int = 6) -> None:
        charts.append(chart)
        page_widgets[page].append(_widget("chart", chart["id"], span))

    def add_table(page: str, table: Dict[str, Any], span: int = 12) -> None:
        tables.append(table)
        page_widgets[page].append(_widget("table", table["id"], span))

    def add_notes(page: str, note: Dict[str, Any], span: int = 6) -> None:
        notes.append(note)
        page_widgets[page].append(_widget("notes", note["id"], span))

    # ---- KPI cards -----------------------------------------------------
    stats_summary: Dict[str, Any] = {}
    if stats is not None:
        stats_summary = stats.get("summary") or {}
        if stats_summary.get("measurable_count"):
            kpis.append(
                _kpi(
                    "kpi-avg-progress",
                    "Average indicator progress",
                    stats_summary.get("average_progress_pct"),
                    unit="%",
                    helper=(
                        f"{stats_summary.get('measurable_count', 0)} of "
                        f"{stats_summary.get('indicator_count', 0)} indicator(s) measurable"
                    ),
                    tone="positive"
                    if (stats_summary.get("average_progress_pct") or 0) >= 80
                    else "warning"
                    if (stats_summary.get("average_progress_pct") or 0) >= 50
                    else "critical",
                )
            )
        if stats_summary.get("indicator_count"):
            status_counts = stats_summary.get("status_counts") or {}
            below = int(status_counts.get("at_risk", 0)) + int(
                status_counts.get("off_track", 0)
            )
            kpis.append(
                _kpi(
                    "kpi-indicators-at-risk",
                    "Indicators below 60% of target span",
                    below,
                    helper=(
                        f"{int(status_counts.get('achieved', 0))} achieved, "
                        f"{int(status_counts.get('not_measured', 0))} not measured"
                    ),
                    tone="critical" if below else "positive",
                )
            )
        if stats_summary.get("submission_count"):
            kpis.append(
                _kpi(
                    "kpi-submission-quality",
                    "Submissions accepted or reviewed",
                    stats_summary.get("submission_accepted_or_reviewed_rate_pct"),
                    unit="%",
                    helper=f"{stats_summary.get('submission_count', 0)} submission(s)",
                    tone="positive"
                    if (stats_summary.get("submission_accepted_or_reviewed_rate_pct") or 0) >= 80
                    else "warning",
                )
            )
        if stats_summary.get("action_count"):
            overdue = int(stats_summary.get("action_overdue_count") or 0)
            kpis.append(
                _kpi(
                    "kpi-action-completion",
                    "Action completion",
                    stats_summary.get("action_completion_rate_pct"),
                    unit="%",
                    helper=f"{overdue} open overdue action(s)",
                    tone="critical" if overdue else "positive",
                )
            )
    if qual is not None:
        qual_summary = qual.get("summary") or {}
        themes = qual.get("themes") or []
        if qual_summary.get("record_count") and themes:
            top_theme = themes[0]
            kpis.append(
                _kpi(
                    "kpi-leading-theme",
                    "Leading qualitative theme",
                    _label(top_theme.get("name"), "Theme"),
                    helper=(
                        f"{top_theme.get('record_count', 0)} cited record(s) • "
                        f"{ORIGIN_LABELS.get(str(top_theme.get('origin')), _label(top_theme.get('origin')))}"
                    ),
                    tone="neutral",
                )
            )

    if predictive_active:
        series_forecast_count = int(
            predictive_summary.get("series_forecast_count") or 0
        )
        indicator_forecast_count = int(
            predictive_summary.get("indicator_forecast_count") or 0
        )
        forecast_count = series_forecast_count + indicator_forecast_count
        if forecast_count:
            kpis.append(
                _kpi(
                    "kpi-forecast-count",
                    "Model-based forecasts",
                    forecast_count,
                    helper=(
                        f"{series_forecast_count} series • "
                        f"{indicator_forecast_count} indicator trajectory • "
                        "estimates requiring review"
                    ),
                    tone="neutral",
                )
            )
        emerging_count = int(predictive_summary.get("emerging_theme_count") or 0)
        if emerging_count:
            kpis.append(
                _kpi(
                    "kpi-emerging-themes",
                    "Emerging qualitative theme signals",
                    emerging_count,
                    helper="Signals to investigate, not confirmed trends",
                    tone="warning",
                )
            )

    if kpis:
        page_widgets["overview"].append(
            _widget(
                "kpis",
                "overview-kpis",
                12,
                kpi_ids=[item["id"] for item in kpis],
            )
        )

    # ---- Overview charts and notes ------------------------------------
    if stats is not None:
        indicators = stats.get("indicators") or []
        measured_indicators = [
            item for item in indicators if item.get("progress_pct") is not None
        ]
        if measured_indicators:
            add_chart(
                "overview",
                _chart(
                    "indicator-progress",
                    "Indicator progress toward target",
                    "bar",
                    [
                        {
                            "label": _label(item.get("title"), "Indicator"),
                            "value": item.get("progress_pct"),
                            "series": _label(item.get("status"), "unknown"),
                        }
                        for item in measured_indicators[:25]
                    ],
                    subtitle=(
                        "Progress across the baseline-to-target span; values above 100% "
                        "mean the target was exceeded."
                        + (
                            f" Showing 25 of {len(measured_indicators)} measurable indicators."
                            if len(measured_indicators) > 25
                            else ""
                        )
                    ),
                    orientation="horizontal",
                    x_label="Progress (%)",
                    y_label="Indicator",
                    series_label="Status",
                    value_format="percent",
                    value_label="Progress",
                ),
                span=7,
            )
        status_counts = stats_summary.get("status_counts") or {}
        status_rows = [
            {"category": key, "count": value}
            for key, value in status_counts.items()
            if isinstance(value, int) and value > 0
        ]
        if status_rows:
            add_chart(
                "overview",
                _chart(
                    "indicator-status",
                    "Indicator status distribution",
                    "donut",
                    _donut_data(status_rows),
                    subtitle="Derived from baseline, target, and latest measured values.",
                    value_format="integer",
                ),
                span=5,
            )

    if qual is not None:
        themes = qual.get("themes") or []
        if themes:
            add_chart(
                "overview",
                _chart(
                    "qualitative-themes",
                    "Qualitative themes by cited records",
                    "bar",
                    [
                        {
                            "label": _label(theme.get("name"), "Theme"),
                            "value": theme.get("record_count") or 0,
                            "series": _label(theme.get("origin"), "deterministic"),
                        }
                        for theme in themes[:12]
                    ],
                    subtitle=(
                        "Ollama themes are AI-assisted drafts grounded in cited records "
                        "and require human review."
                        if any(theme.get("origin") == "ollama" for theme in themes)
                        else "Deterministic category and keyword baseline."
                    ),
                    orientation="horizontal",
                    x_label="Cited records",
                    y_label="Theme",
                    series_label="Method",
                    value_format="integer",
                    value_label="Records",
                ),
                span=7,
            )
        qual_summary = qual.get("summary") or {}
        source_rows = qual_summary.get("source_type_counts") or []
        if source_rows:
            add_chart(
                "overview",
                _chart(
                    "qualitative-sources",
                    "Qualitative evidence sources",
                    "donut",
                    _donut_data(source_rows),
                    subtitle="Counts of approved, de-identified records supplied for this project.",
                    value_format="integer",
                ),
                span=5,
            )

    # ---- Overview notes ------------------------------------------------
    highlights: List[str] = []
    if stats is not None:
        highlights.extend(
            item.get("text", "")
            for item in (stats.get("insights") or [])
            if isinstance(item, dict)
        )
    if qual is not None:
        highlights.extend(
            item.get("text", "")
            for item in (qual.get("insights") or [])
            if isinstance(item, dict)
        )
    deduped_highlights: List[str] = []
    for item in highlights:
        if item and item not in deduped_highlights:
            deduped_highlights.append(item)
    if deduped_highlights:
        add_notes(
            "overview",
            _note_widget(
                "overview-highlights",
                "Key observations",
                deduped_highlights[:12],
                kind="insights",
            ),
            span=7,
        )

    warning_items: List[str] = []
    if stats is not None:
        warning_items.extend(str(item) for item in (stats.get("warnings") or []))
    if qual is not None:
        warning_items.extend(str(item) for item in (qual.get("warnings") or []))
    warning_items.extend(str(item) for item in (result.get("warnings") or []))
    warning_items.extend(_build_privacy_notes(result))
    warning_items.extend(
        [
            "Missing values are skipped and are never treated as zero.",
            "Correlation results describe association only and do not establish causation.",
            learning.get("note")
            or "No model training or fine-tuning is performed; this is project-scoped analysis memory.",
            "AI-assisted outputs are drafts requiring human review and cannot approve, publish, or send.",
        ]
    )
    deduped_warnings: List[str] = []
    for item in warning_items:
        if item and item not in deduped_warnings:
            deduped_warnings.append(item)
    add_notes(
        "overview",
        _note_widget(
            "overview-notes",
            "Data quality, privacy, and methodology",
            deduped_warnings[:20],
            kind="warnings",
        ),
        span=5 if deduped_highlights else 12,
    )

    if ai_brief.get("used"):
        brief_items: List[str] = []
        if ai_brief.get("headline"):
            brief_items.append(str(ai_brief["headline"]))
        if ai_brief.get("executive_summary"):
            brief_items.append(str(ai_brief["executive_summary"]))
        for finding in ai_brief.get("findings") or []:
            if not isinstance(finding, dict):
                continue
            text = finding.get("text")
            refs = finding.get("basis_refs") or []
            if text:
                basis = f" (Evidence: {', '.join(str(ref) for ref in refs)})" if refs else ""
                brief_items.append(f"{text}{basis}")
        for question in ai_brief.get("suggested_learning_questions") or []:
            brief_items.append(f"Suggested learning question: {question}")
        for caveat in ai_brief.get("caveats") or []:
            brief_items.append(f"Caveat: {caveat}")
        add_notes(
            "overview",
            _note_widget(
                "overview-ai-brief",
                "AI-assisted analysis brief — draft requiring human review",
                brief_items[:14],
                kind="ai",
            ),
            span=12,
        )

    # ---- Quantitative page --------------------------------------------
    if stats is not None:
        indicators = stats.get("indicators") or []
        series = stats.get("series") or []
        correlations = stats.get("correlations") or []
        correlation_columns = stats.get("correlation_columns") or []
        disaggregation = stats.get("disaggregation") or []
        submissions = stats.get("submission_quality") or {}
        actions = stats.get("action_status") or {}

        measured_indicators = [
            item for item in indicators if item.get("progress_pct") is not None
        ]
        if measured_indicators:
            add_chart(
                "quantitative",
                _chart(
                    "quant-indicator-progress",
                    "Indicator progress toward target",
                    "bar",
                    [
                        {
                            "label": _label(item.get("title"), "Indicator"),
                            "value": item.get("progress_pct"),
                            "series": _label(item.get("status"), "unknown"),
                        }
                        for item in measured_indicators[:25]
                    ],
                    subtitle=(
                        "Progress is normalised from baseline (0%) to target (100%)."
                        + (
                            f" Showing 25 of {len(measured_indicators)} measurable indicators."
                            if len(measured_indicators) > 25
                            else ""
                        )
                    ),
                    orientation="horizontal",
                    x_label="Progress (%)",
                    y_label="Indicator",
                    series_label="Status",
                    value_format="percent",
                    value_label="Progress",
                ),
                span=7,
            )
        if indicators:
            at_risk = int(stats_summary.get("status_counts", {}).get("at_risk", 0))
            off_track = int(stats_summary.get("status_counts", {}).get("off_track", 0))
            measured_count = len(measured_indicators)
            subtitle = (
                f"{measured_count} measurable • {at_risk} at risk • {off_track} off track"
            )
            add_table(
                "quantitative",
                _table_widget(
                    "quant-indicator-table",
                    "Indicator performance table",
                    [
                        {"key": "title", "label": "Indicator", "type": "text"},
                        {"key": "status", "label": "Status", "type": "text"},
                        {"key": "baseline", "label": "Baseline", "type": "number"},
                        {"key": "target", "label": "Target", "type": "number"},
                        {"key": "current_value", "label": "Current", "type": "number"},
                        {"key": "progress_pct", "label": "Progress", "type": "percent"},
                        {"key": "unit", "label": "Unit", "type": "text"},
                    ],
                    indicators[:100],
                    subtitle=subtitle,
                ),
                span=12,
            )

        for chart in _line_charts(series):
            add_chart("quantitative", chart, span=6)

        if correlations and len(correlation_columns) >= 2:
            top = correlations[0]
            scatter_points = top.get("points") or []
            if scatter_points:
                add_chart(
                    "quantitative",
                    _chart(
                        "quant-correlation-scatter",
                        f"{_label(top.get('metric_a'))} vs {_label(top.get('metric_b'))}",
                        "scatter",
                        [
                            {"x": point.get("x"), "y": point.get("y")}
                            for point in scatter_points
                            if point.get("x") is not None and point.get("y") is not None
                        ],
                        subtitle=(
                            f"r={top.get('r')} • n={top.get('n')} • "
                            f"{top.get('strength')} {top.get('direction')} association. "
                            "Association does not establish causation."
                        ),
                        x_label=_label(top.get("metric_a")),
                        y_label=_label(top.get("metric_b")),
                        value_format="number",
                    ),
                    span=6,
                )
            matrix_lookup: Dict[tuple, Optional[float]] = {}
            strength_by_metric: Dict[Any, float] = {}
            for item in correlations:
                key = (item.get("metric_a"), item.get("metric_b"))
                value = item.get("r")
                numeric = float(value) if isinstance(value, (int, float)) else None
                matrix_lookup[key] = numeric
                matrix_lookup[(key[1], key[0])] = numeric
                if numeric is not None:
                    for metric in key:
                        strength_by_metric[metric] = max(
                            strength_by_metric.get(metric, 0.0), abs(numeric)
                        )
            heatmap_columns = list(correlation_columns)
            heatmap_truncated = len(heatmap_columns) > 10
            if heatmap_truncated:
                position = {metric: index for index, metric in enumerate(heatmap_columns)}
                heatmap_columns = sorted(
                    sorted(
                        heatmap_columns,
                        key=lambda metric: (
                            -strength_by_metric.get(metric, 0.0),
                            position[metric],
                        ),
                    )[:10],
                    key=lambda metric: position[metric],
                )
            heatmap_data = []
            for row_metric in heatmap_columns:
                for col_metric in heatmap_columns:
                    if row_metric == col_metric:
                        value = 1.0
                    else:
                        value = matrix_lookup.get((row_metric, col_metric))
                    heatmap_data.append(
                        {"x": col_metric, "y": row_metric, "value": value}
                    )
            add_chart(
                "quantitative",
                _chart(
                    "quant-correlation-heatmap",
                    "Correlation matrix",
                    "heatmap",
                    heatmap_data,
                    subtitle=(
                        "Pearson correlation (r). Blank cells indicate insufficient paired observations."
                        + (
                            f" Showing the 10 strongest of {len(correlation_columns)} metrics."
                            if heatmap_truncated
                            else ""
                        )
                    ),
                    x_label="Metric",
                    y_label="Metric",
                    value_format="number",
                    x_labels=heatmap_columns,
                    y_labels=heatmap_columns,
                ),
                span=6,
            )
            add_table(
                "quantitative",
                _table_widget(
                    "quant-correlation-table",
                    "Correlation details",
                    [
                        {"key": "metric_a", "label": "Metric A", "type": "text"},
                        {"key": "metric_b", "label": "Metric B", "type": "text"},
                        {"key": "r", "label": "r", "type": "number"},
                        {"key": "n", "label": "n", "type": "integer"},
                        {"key": "strength", "label": "Strength", "type": "text"},
                        {"key": "direction", "label": "Direction", "type": "text"},
                    ],
                    correlations[:50],
                    subtitle="Correlation describes association and does not establish causation.",
                ),
                span=12,
            )

        dimension_groups: Dict[str, List[Dict[str, Any]]] = {}
        for cell in disaggregation:
            dimension_groups.setdefault(_label(cell.get("dimension")), []).append(cell)
        for index, (dimension, cells) in enumerate(sorted(dimension_groups.items())[:6]):
            add_chart(
                "quantitative",
                _chart(
                    f"quant-disaggregation-{index + 1}",
                    f"Disaggregation — {dimension}",
                    "bar",
                    [
                        {
                            "label": _label(cell.get("category")),
                            "value": cell.get("count"),
                            "detail": (
                                f"{cell.get('share_pct')}% of denominator"
                                if cell.get("share_pct") is not None
                                else None
                            ),
                        }
                        for cell in cells[:25]
                        if isinstance(cell.get("count"), int)
                    ],
                    subtitle="Cells below the small-cell suppression threshold are omitted.",
                    orientation="horizontal",
                    x_label="Count",
                    y_label="Category",
                    value_format="integer",
                    value_label="Count",
                ),
                span=6,
            )

        quality_data = _donut_data(submissions.get("quality_counts") or [])
        if quality_data:
            add_chart(
                "quantitative",
                _chart(
                    "quant-submission-quality",
                    "Submission quality status",
                    "donut",
                    quality_data,
                    subtitle=(
                        f"{submissions.get('total', 0)} submission(s) • "
                        f"{submissions.get('accepted_or_reviewed_rate_pct')}% accepted or reviewed"
                    ),
                    value_format="integer",
                ),
                span=6,
            )
        action_data = _donut_data(actions.get("status_counts") or [])
        if action_data:
            add_chart(
                "quantitative",
                _chart(
                    "quant-action-status",
                    "Follow-up action status",
                    "donut",
                    action_data,
                    subtitle=(
                        f"{actions.get('completed_count', 0)} completed • "
                        f"{actions.get('open_count', 0)} open • "
                        f"{actions.get('overdue_count', 0)} overdue"
                    ),
                    value_format="integer",
                ),
                span=6,
            )
        if not page_widgets["quantitative"]:
            add_notes(
                "quantitative",
                _note_widget(
                    "quant-empty",
                    "Quantitative data",
                    ["No approved quantitative records were supplied for this project."],
                    kind="info",
                ),
                span=12,
            )

    # ---- Qualitative page ---------------------------------------------
    if qual is not None:
        themes = qual.get("themes") or []
        if themes:
            add_chart(
                "qualitative",
                _chart(
                    "qual-themes",
                    "Themes by cited records",
                    "bar",
                    [
                        {
                            "label": _label(theme.get("name"), "Theme"),
                            "value": theme.get("record_count") or 0,
                            "series": _label(theme.get("origin"), "deterministic"),
                        }
                        for theme in themes[:12]
                    ],
                    subtitle="Theme counts are based on cited, de-identified records.",
                    orientation="horizontal",
                    x_label="Cited records",
                    y_label="Theme",
                    series_label="Method",
                    value_format="integer",
                    value_label="Records",
                ),
                span=7,
            )
        qual_summary = qual.get("summary") or {}
        source_data = _donut_data(qual_summary.get("source_type_counts") or [])
        if source_data:
            add_chart(
                "qualitative",
                _chart(
                    "qual-sources",
                    "Evidence sources",
                    "donut",
                    source_data,
                    subtitle="Approved, de-identified qualitative records by source type.",
                    value_format="integer",
                ),
                span=5,
            )
        sentiment = qual.get("sentiment") or {}
        sentiment_counts = sentiment.get("counts") or {}
        sentiment_data = [
            {
                "label": str(label).title(),
                "value": count,
            }
            for label, count in sentiment_counts.items()
            if isinstance(count, int) and count > 0
        ]
        if sentiment_data:
            add_chart(
                "qualitative",
                _chart(
                    "qual-sentiment",
                    "Lexicon sentiment labels",
                    "bar",
                    sentiment_data,
                    subtitle=sentiment.get("caveat"),
                    orientation="vertical",
                    x_label="Label",
                    y_label="Records",
                    value_format="integer",
                    value_label="Records",
                ),
                span=6,
            )
        keywords = qual.get("keywords") or []
        if keywords:
            add_chart(
                "qualitative",
                _chart(
                    "qual-keywords",
                    "Most frequent keywords",
                    "bar",
                    [
                        {
                            "label": _label(item.get("term"), "term"),
                            "value": item.get("count") or 0,
                            "detail": f"appears in {item.get('record_count', 0)} record(s)",
                        }
                        for item in keywords[:12]
                    ],
                    subtitle="Transparent token-frequency baseline after stop-word removal.",
                    orientation="horizontal",
                    x_label="Mentions",
                    y_label="Keyword",
                    value_format="integer",
                    value_label="Mentions",
                ),
                span=6,
            )
        if themes:
            add_table(
                "qualitative",
                _table_widget(
                    "qual-theme-table",
                    "Theme evidence table",
                    [
                        {"key": "name", "label": "Theme", "type": "text"},
                        {"key": "origin", "label": "Method", "type": "text"},
                        {"key": "record_count", "label": "Records", "type": "integer"},
                        {"key": "keywords", "label": "Keywords", "type": "list"},
                        {"key": "description", "label": "Description", "type": "text"},
                        {"key": "interpretation", "label": "Interpretation", "type": "text"},
                    ],
                    [
                        {
                            "name": theme.get("name"),
                            "origin": ORIGIN_LABELS.get(
                                str(theme.get("origin")), _label(theme.get("origin"))
                            ),
                            "record_count": theme.get("record_count"),
                            "keywords": theme.get("keywords") or [],
                            "description": theme.get("description"),
                            "interpretation": theme.get("interpretation") or "—",
                        }
                        for theme in themes[:20]
                    ],
                    subtitle="Review each theme against its source records before use in decisions.",
                ),
                span=12,
            )
        ai_qual = qual.get("ai") if isinstance(qual.get("ai"), dict) else {}
        ai_items: List[str] = []
        if qual.get("ai_summary"):
            ai_items.append(str(qual["ai_summary"]))
        for caveat in qual.get("ai_caveats") or []:
            ai_items.append(f"Caveat: {caveat}")
        if ai_qual.get("used"):
            ai_items.append(
                "AI-assisted theme synthesis used a bounded, sanitized subset of approved records."
            )
        if ai_items:
            add_notes(
                "qualitative",
                _note_widget(
                    "qual-ai-summary",
                    "AI-assisted qualitative synthesis — draft requiring human review",
                    ai_items[:12],
                    kind="ai",
                ),
                span=12,
            )
        if not page_widgets["qualitative"]:
            add_notes(
                "qualitative",
                _note_widget(
                    "qual-empty",
                    "Qualitative data",
                    ["No approved qualitative records were supplied for this project."],
                    kind="info",
                ),
                span=12,
            )

    # ---- Forecast & ML page -------------------------------------------
    if predictive_active:
        pred_stats = (
            predictive.get("statistical")
            if isinstance(predictive.get("statistical"), dict)
            else {}
        )
        pred_qual = (
            predictive.get("qualitative")
            if isinstance(predictive.get("qualitative"), dict)
            else {}
        )
        pred_ml = (
            predictive.get("ml")
            if isinstance(predictive.get("ml"), dict)
            else {}
        )

        # Series forecasts: observed history plus projected values and bounds.
        for index, item in enumerate(
            (pred_stats.get("series_forecasts") or [])[:4]
        ):
            data: List[Dict[str, Any]] = []
            for point in item.get("history") or []:
                if point.get("date") is not None and point.get("value") is not None:
                    data.append(
                        {
                            "x": point.get("date"),
                            "y": point.get("value"),
                            "series": "Observed",
                        }
                    )
            forecast_rows = item.get("forecast") or []
            for point in forecast_rows:
                if point.get("date") is None or point.get("value") is None:
                    continue
                data.append(
                    {
                        "x": point.get("date"),
                        "y": point.get("value"),
                        "series": "Forecast",
                    }
                )
                if point.get("lower") is not None:
                    data.append(
                        {
                            "x": point.get("date"),
                            "y": point.get("lower"),
                            "series": "Lower bound",
                        }
                    )
                if point.get("upper") is not None:
                    data.append(
                        {
                            "x": point.get("date"),
                            "y": point.get("upper"),
                            "series": "Upper bound",
                        }
                    )
            if not data:
                continue
            metric = _label(item.get("metric"), "Metric")
            group = _label(item.get("group"), "All")
            title = (
                f"Forecast — {metric}"
                if group == "All"
                else f"Forecast — {metric} ({group})"
            )
            metrics = item.get("metrics") or {}
            subtitle_parts = [
                f"Model: {_label(item.get('model'), 'unknown')}",
                f"confidence: {_label(item.get('confidence'), 'low')}",
                f"evaluation: {_label(metrics.get('evaluation'), 'unknown')}",
            ]
            if metrics.get("rmse") is not None:
                subtitle_parts.append(f"RMSE: {metrics.get('rmse')}")
            if metrics.get("mape_pct") is not None:
                subtitle_parts.append(f"MAPE: {metrics.get('mape_pct')}%")
            subtitle_parts.append(
                f"{round(float(item.get('confidence_level') or 0.95) * 100)}% interval"
            )
            add_chart(
                "predictive",
                _chart(
                    f"pred-series-{index + 1}",
                    title,
                    "line",
                    data,
                    subtitle=" • ".join(subtitle_parts),
                    x_label="Date",
                    y_label=f"Value{_unit_text(item.get('unit'))}",
                    value_format="number",
                    empty_message="No forecast points are available.",
                ),
                span=6,
            )

        # Indicator trajectory forecasts.
        indicator_forecasts = [
            item
            for item in (pred_stats.get("indicator_forecasts") or [])
            if isinstance(item, dict) and item.get("status") == "ok"
        ]
        projected_rows = [
            {
                "label": _label(item.get("title"), "Indicator"),
                "value": item.get("projected_progress_pct"),
                "series": _label(item.get("projected_status"), "unknown"),
                "detail": (
                    f"Target probability: {item.get('target_probability_pct')}%"
                    if item.get("target_probability_pct") is not None
                    else None
                ),
            }
            for item in indicator_forecasts
            if item.get("projected_progress_pct") is not None
        ]
        if projected_rows:
            add_chart(
                "predictive",
                _chart(
                    "pred-indicator-progress",
                    "Projected indicator progress at forecast horizon",
                    "bar",
                    projected_rows[:25],
                    subtitle=(
                        "Model-based projection of baseline-to-target progress. "
                        "Estimates require review against programme context."
                    ),
                    orientation="horizontal",
                    x_label="Projected progress (%)",
                    y_label="Indicator",
                    series_label="Projected status",
                    value_format="percent",
                    value_label="Projected progress",
                ),
                span=7,
            )
        if indicator_forecasts:
            indicator_rows = []
            for item in indicator_forecasts[:100]:
                forecast_rows = item.get("forecast") or []
                latest_value = (
                    forecast_rows[-1].get("value") if forecast_rows else None
                )
                indicator_rows.append(
                    {
                        "title": item.get("title"),
                        "current_progress_pct": item.get("current_progress_pct"),
                        "projected_progress_pct": item.get("projected_progress_pct"),
                        "projected_status": STATUS_LABELS.get(
                            str(item.get("projected_status") or ""),
                            _label(item.get("projected_status"), "—"),
                        ),
                        "latest_forecast_value": latest_value,
                        "target": item.get("target"),
                        "target_probability_pct": item.get("target_probability_pct"),
                        "target_date": item.get("target_date"),
                        "estimated_target_date": item.get("estimated_target_date"),
                        "model": item.get("model"),
                        "confidence": item.get("confidence"),
                        "rmse": (item.get("metrics") or {}).get("rmse"),
                    }
                )
            add_table(
                "predictive",
                _table_widget(
                    "pred-indicator-table",
                    "Indicator trajectory forecasts",
                    [
                        {"key": "title", "label": "Indicator", "type": "text"},
                        {
                            "key": "current_progress_pct",
                            "label": "Current %",
                            "type": "percent",
                        },
                        {
                            "key": "projected_progress_pct",
                            "label": "Projected %",
                            "type": "percent",
                        },
                        {
                            "key": "projected_status",
                            "label": "Projected status",
                            "type": "text",
                        },
                        {
                            "key": "latest_forecast_value",
                            "label": "Latest forecast",
                            "type": "number",
                        },
                        {"key": "target", "label": "Target", "type": "number"},
                        {
                            "key": "target_probability_pct",
                            "label": "Target probability",
                            "type": "percent",
                        },
                        {"key": "target_date", "label": "Target date", "type": "text"},
                        {
                            "key": "estimated_target_date",
                            "label": "Est. target date",
                            "type": "text",
                        },
                        {"key": "model", "label": "Model", "type": "text"},
                        {"key": "confidence", "label": "Confidence", "type": "text"},
                        {"key": "rmse", "label": "RMSE", "type": "number"},
                    ],
                    indicator_rows,
                    subtitle=(
                        "Probabilities are model-based estimates and do not "
                        "guarantee target achievement."
                    ),
                ),
                span=12,
            )

        # Qualitative temporal forecasts.
        buckets = pred_qual.get("buckets") or []
        volume_forecast = (
            pred_qual.get("volume_forecast")
            if isinstance(pred_qual.get("volume_forecast"), dict)
            else {}
        )
        if volume_forecast.get("status") == "ok":
            data = [
                {
                    "x": bucket.get("date"),
                    "y": bucket.get("record_count"),
                    "series": "Observed",
                }
                for bucket in buckets
                if bucket.get("date") is not None
            ]
            for point in volume_forecast.get("forecast") or []:
                for key, label in (
                    ("value", "Forecast"),
                    ("lower", "Lower bound"),
                    ("upper", "Upper bound"),
                ):
                    if point.get(key) is not None:
                        data.append(
                            {
                                "x": point.get("date"),
                                "y": point.get(key),
                                "series": label,
                            }
                        )
            if data:
                add_chart(
                    "predictive",
                    _chart(
                        "pred-qual-volume",
                        "Qualitative record volume forecast",
                        "line",
                        data,
                        subtitle=(
                            f"{_label(pred_qual.get('cadence'), 'time')} buckets • "
                            f"model: {_label(volume_forecast.get('model'), 'unknown')} • "
                            f"confidence: {_label(volume_forecast.get('confidence'), 'low')} • "
                            "projected counts, not observed volumes"
                        ),
                        x_label="Period",
                        y_label="Records (observed / projected)",
                        value_format="number",
                    ),
                    span=6,
                )

        sentiment_forecast = (
            pred_qual.get("sentiment_forecast")
            if isinstance(pred_qual.get("sentiment_forecast"), dict)
            else {}
        )
        if sentiment_forecast.get("status") == "ok":
            data = [
                {
                    "x": bucket.get("date"),
                    "y": bucket.get("sentiment_mean_score"),
                    "series": "Observed",
                }
                for bucket in buckets
                if bucket.get("record_count")
                and bucket.get("sentiment_mean_score") is not None
            ]
            for point in sentiment_forecast.get("forecast") or []:
                for key, label in (
                    ("value", "Forecast"),
                    ("lower", "Lower bound"),
                    ("upper", "Upper bound"),
                ):
                    if point.get(key) is not None:
                        data.append(
                            {
                                "x": point.get("date"),
                                "y": point.get(key),
                                "series": label,
                            }
                        )
            if data:
                add_chart(
                    "predictive",
                    _chart(
                        "pred-qual-sentiment",
                        "Qualitative sentiment score forecast",
                        "line",
                        data,
                        subtitle=(
                            "Lexicon score per observed bucket and projected horizon • "
                            f"confidence: {_label(sentiment_forecast.get('confidence'), 'low')}"
                        ),
                        x_label="Period",
                        y_label="Mean lexicon sentiment score",
                        value_format="number",
                    ),
                    span=6,
                )

        negative_forecast = (
            pred_qual.get("negative_share_forecast")
            if isinstance(pred_qual.get("negative_share_forecast"), dict)
            else {}
        )
        if negative_forecast.get("status") == "ok":
            data = []
            for bucket in buckets:
                count = bucket.get("record_count")
                if isinstance(count, (int, float)) and count > 0:
                    data.append(
                        {
                            "x": bucket.get("date"),
                            "y": round(
                                float(bucket.get("negative_count") or 0)
                                / float(count)
                                * 100,
                                2,
                            ),
                            "series": "Observed",
                        }
                    )
            for point in negative_forecast.get("forecast") or []:
                for key, label in (
                    ("value", "Forecast"),
                    ("lower", "Lower bound"),
                    ("upper", "Upper bound"),
                ):
                    if point.get(key) is not None:
                        data.append(
                            {
                                "x": point.get("date"),
                                "y": round(float(point.get(key)) * 100, 2),
                                "series": label,
                            }
                        )
            if data:
                add_chart(
                    "predictive",
                    _chart(
                        "pred-qual-negative-share",
                        "Negative-sentiment share forecast",
                        "line",
                        data,
                        subtitle=(
                            "Share of qualitative records with negative lexicon sentiment • "
                            f"confidence: {_label(negative_forecast.get('confidence'), 'low')}"
                        ),
                        x_label="Period",
                        y_label="Negative-sentiment share (%)",
                        value_format="percent",
                    ),
                    span=6,
                )

        theme_forecasts = pred_qual.get("theme_forecasts") or []
        if theme_forecasts:
            add_table(
                "predictive",
                _table_widget(
                    "pred-qual-theme-table",
                    "Qualitative theme trajectories",
                    [
                        {"key": "theme", "label": "Theme", "type": "text"},
                        {"key": "trend", "label": "Signal", "type": "text"},
                        {"key": "total_count", "label": "Total", "type": "integer"},
                        {"key": "recent_count", "label": "Recent", "type": "integer"},
                        {"key": "earlier_count", "label": "Earlier", "type": "integer"},
                        {"key": "change_pct", "label": "Change %", "type": "number"},
                        {
                            "key": "next_forecast_value",
                            "label": "Next forecast",
                            "type": "number",
                        },
                        {"key": "confidence", "label": "Confidence", "type": "text"},
                        {"key": "model", "label": "Model", "type": "text"},
                    ],
                    [
                        {
                            "theme": item.get("theme"),
                            "trend": item.get("trend"),
                            "total_count": item.get("total_count"),
                            "recent_count": item.get("recent_count"),
                            "earlier_count": item.get("earlier_count"),
                            "change_pct": item.get("change_pct"),
                            "next_forecast_value": item.get("next_forecast_value"),
                            "confidence": item.get("confidence"),
                            "model": item.get("model"),
                        }
                        for item in theme_forecasts[:12]
                    ],
                    subtitle=(
                        "Theme trajectories extrapolate the supplied approved, "
                        "de-identified record mix and do not represent population prevalence."
                    ),
                ),
                span=12,
            )

        emerging_themes = pred_qual.get("emerging_themes") or []
        if emerging_themes:
            add_notes(
                "predictive",
                _note_widget(
                    "pred-emerging-themes",
                    "Emerging or rising qualitative themes — signals for review",
                    [
                        f"{_label(item.get('theme'), 'Theme')}: "
                        f"{_label(item.get('rationale'), item.get('status'))}"
                        for item in emerging_themes[:8]
                    ],
                    kind="insights",
                ),
                span=6,
            )

        # Machine-learning outputs on sanitized qualitative records.
        classifier = (
            pred_ml.get("category_classifier")
            if isinstance(pred_ml.get("category_classifier"), dict)
            else {}
        )
        if classifier.get("status") == "trained":
            predictions = classifier.get("predictions") or []
            if predictions:
                add_table(
                    "predictive",
                    _table_widget(
                        "pred-ml-category-table",
                        "Predicted qualitative categories — suggestions requiring review",
                        [
                            {"key": "record_id", "label": "Record", "type": "text"},
                            {
                                "key": "predicted_category",
                                "label": "Predicted category",
                                "type": "text",
                            },
                            {
                                "key": "confidence_pct",
                                "label": "Confidence",
                                "type": "percent",
                            },
                            {
                                "key": "probabilities_text",
                                "label": "Top probabilities",
                                "type": "text",
                            },
                        ],
                        [
                            {
                                "record_id": item.get("record_id"),
                                "predicted_category": item.get("predicted_category"),
                                "confidence_pct": round(
                                    float(item.get("confidence") or 0) * 100, 1
                                ),
                                "probabilities_text": "; ".join(
                                    f"{row.get('category')}: "
                                    f"{round(float(row.get('probability') or 0) * 100, 1)}%"
                                    for row in (item.get("probabilities") or [])
                                ),
                            }
                            for item in predictions[:50]
                        ],
                        subtitle=(
                            f"TF-IDF classifier trained only on this project's labelled "
                            f"records ({classifier.get('training_accuracy')} training-set accuracy)."
                        ),
                    ),
                    span=12,
                )

        clusters = (
            pred_ml.get("topic_clusters")
            if isinstance(pred_ml.get("topic_clusters"), dict)
            else {}
        )
        if clusters.get("status") == "ok" and clusters.get("clusters"):
            add_table(
                "predictive",
                _table_widget(
                    "pred-ml-cluster-table",
                    "Exploratory qualitative topic clusters",
                    [
                        {"key": "cluster_id", "label": "Cluster", "type": "text"},
                        {"key": "label", "label": "Label", "type": "text"},
                        {"key": "record_count", "label": "Records", "type": "integer"},
                        {"key": "top_terms", "label": "Top terms", "type": "list"},
                        {
                            "key": "mean_sentiment_score",
                            "label": "Mean sentiment",
                            "type": "number",
                        },
                        {"key": "date_start", "label": "Start", "type": "text"},
                        {"key": "date_end", "label": "End", "type": "text"},
                    ],
                    clusters.get("clusters")[:20],
                    subtitle=(
                        "Unsupervised TF-IDF k-means groupings are exploratory and "
                        "require human interpretation."
                    ),
                ),
                span=12,
            )

        # Predictive observations and methodology notes.
        pred_observations = [
            str(item)
            for item in (predictive.get("observations") or [])
            if str(item).strip()
        ]
        if pred_observations:
            add_notes(
                "predictive",
                _note_widget(
                    "pred-observations",
                    "Forecast observations",
                    pred_observations[:14],
                    kind="insights",
                ),
                span=6 if emerging_themes else 12,
            )
        method_items: List[str] = [
            str(
                predictive.get("label")
                or "Forecasts and ML outputs require human review."
            )
        ]
        method_items.append(
            "Time-series forecasts compare linear trend, Holt linear exponential "
            "smoothing, ridge AR(1), and naive baselines using a holdout backtest "
            "when enough points are available."
        )
        method_items.append(
            "Forecast intervals are approximate residual-based intervals; "
            "uncertainty grows with the forecast horizon."
        )
        method_items.append(
            "Machine-learning models are trained in-memory on this project's "
            "sanitized records only; no raw text is stored and no cross-project "
            "training occurs."
        )
        component_status = predictive.get("component_status") or {}
        method_items.append(
            "Component status: statistical="
            f"{_label(component_status.get('statistical'), 'unknown')}, "
            f"qualitative={_label(component_status.get('qualitative'), 'unknown')}, "
            f"ml={_label(component_status.get('ml'), 'unknown')}."
        )
        if classifier.get("status") == "trained":
            accuracy = classifier.get("training_accuracy")
            accuracy_text = (
                f"{round(float(accuracy) * 100, 1)}%"
                if isinstance(accuracy, (int, float))
                else "unavailable"
            )
            method_items.append(
                f"Category classifier: {_label(classifier.get('method'), 'unknown')} "
                f"with training-set accuracy {accuracy_text}; predictions are statistical "
                "suggestions, not verified labels."
            )
        if clusters.get("status") == "ok":
            method_items.append(
                f"Exploratory topic clusters: {clusters.get('cluster_count')} cluster(s) "
                "from sanitized text; clusters are not validated themes."
            )
        for warning in (predictive.get("warnings") or [])[:10]:
            if str(warning).strip() and str(warning) not in method_items:
                method_items.append(str(warning))
        if predictive.get("caveat"):
            method_items.append(str(predictive["caveat"]))
        add_notes(
            "predictive",
            _note_widget(
                "pred-methodology",
                "Forecast and ML methodology, uncertainty, and human review",
                method_items[:18],
                kind="warnings",
            ),
            span=6 if pred_observations and emerging_themes else 12,
        )

    # ---- Learning memory page -----------------------------------------
    learning_items: List[str] = []
    for item in learning.get("observations") or []:
        if isinstance(item, str) and item.strip():
            learning_items.append(item)
    if learning.get("note"):
        learning_items.append(str(learning["note"]))
    add_notes(
        "learning",
        _note_widget(
            "learning-observations",
            "What changed since the previous analysis",
            learning_items[:14],
            kind="learning",
            empty_message="No previous analysis snapshot is available yet.",
        ),
        span=7,
    )
    theme_items: List[str] = []
    for item in (learning.get("recurring_themes") or [])[:8]:
        theme_items.append(
            f"Recurring theme: {item.get('name')} "
            f"(seen in {item.get('previous_occurrences')} earlier analysis snapshot(s))."
        )
    for name in (learning.get("new_themes") or [])[:8]:
        if learning.get("has_previous"):
            theme_items.append(f"New theme in this analysis: {name}")
        else:
            theme_items.append(f"Theme recorded in baseline analysis: {name}")
    for name in (learning.get("dropped_themes") or [])[:8]:
        theme_items.append(f"Theme not present in this analysis: {name}")
    if not theme_items:
        theme_items.append("No qualitative themes are available for comparison yet.")
    add_notes(
        "learning",
        _note_widget(
            "learning-themes",
            "Recurring, new, and dropped themes",
            theme_items[:18],
            kind="learning",
        ),
        span=5,
    )
    changes = learning.get("changes") or []
    if changes:
        add_table(
            "learning",
            _table_widget(
                "learning-metric-table",
                "Metric changes since the previous analysis",
                [
                    {"key": "label", "label": "Metric", "type": "text"},
                    {"key": "previous", "label": "Previous", "type": "number"},
                    {"key": "current", "label": "Current", "type": "number"},
                    {"key": "delta", "label": "Change", "type": "number"},
                    {"key": "unit", "label": "Unit", "type": "text"},
                ],
                changes[:20],
            ),
            span=6,
        )
    indicator_changes = learning.get("indicator_changes") or []
    if indicator_changes:
        add_table(
            "learning",
            _table_widget(
                "learning-indicator-table",
                "Indicator progress changes",
                [
                    {"key": "label", "label": "Indicator", "type": "text"},
                    {
                        "key": "previous_progress_pct",
                        "label": "Previous %",
                        "type": "percent",
                    },
                    {
                        "key": "current_progress_pct",
                        "label": "Current %",
                        "type": "percent",
                    },
                    {
                        "key": "delta_percentage_points",
                        "label": "Change (pp)",
                        "type": "number",
                    },
                ],
                indicator_changes[:20],
            ),
            span=6,
        )
    series_changes = learning.get("series_changes") or []
    if series_changes:
        add_table(
            "learning",
            _table_widget(
                "learning-series-table",
                "Time-series latest value changes",
                [
                    {"key": "metric", "label": "Metric", "type": "text"},
                    {"key": "group", "label": "Group", "type": "text"},
                    {"key": "previous_last_value", "label": "Previous", "type": "number"},
                    {"key": "current_last_value", "label": "Current", "type": "number"},
                    {"key": "delta", "label": "Change", "type": "number"},
                    {"key": "unit", "label": "Unit", "type": "text"},
                ],
                series_changes[:20],
            ),
            span=12,
        )

    subtitle_parts = [
        _label(project.get("country")) if project.get("country") else None,
        _label(project.get("sector")) if project.get("sector") else None,
        _label(project.get("status")) if project.get("status") else None,
    ]
    subtitle = " • ".join(part for part in subtitle_parts if part) or "Project analysis"

    return {
        "spec_version": "1.0.0",
        "title": f"{project_name} — analysis dashboard",
        "subtitle": subtitle,
        "generated_at": result.get("generated_at"),
        "analysis_id": result.get("analysis_id"),
        "project": {
            "id": result.get("project_id"),
            "name": project_name,
            "country": project.get("country"),
            "sector": project.get("sector"),
            "status": project.get("status"),
        },
        "pages": pages,
        "kpis": kpis,
        "charts": charts,
        "tables": tables,
        "notes": notes,
        "layout": {
            "columns": 12,
            "pages": [
                {
                    "id": page["id"],
                    "title": page["title"],
                    "widgets": page_widgets[page["id"]],
                }
                for page in pages
            ],
        },
    }

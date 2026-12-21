from __future__ import annotations

import json
import re

from app.dashboard_html import render_dashboard_html
from app.dashboards import build_dashboard_spec


def _empty_sections():
    return {
        "analysis_id": "analysis-1",
        "generated_at": "2026-02-01T10:00:00Z",
        "project_id": "project-1",
        "project": {"name": "Empty project"},
        "statistical": {
            "summary": {
                "indicator_count": 0,
                "measurable_count": 0,
                "average_progress_pct": None,
                "status_counts": {},
                "submission_count": 0,
                "action_count": 0,
                "disaggregation_cells_suppressed": 0,
            },
            "indicators": [],
            "series": [],
            "correlations": [],
            "correlation_columns": [],
            "submission_quality": {"total": 0, "quality_counts": [], "status_counts": []},
            "action_status": {"total": 0, "status_counts": []},
            "disaggregation": [],
            "warnings": ["No statistical records were supplied for this project."],
            "insights": [],
        },
        "qualitative": {
            "summary": {
                "record_count": 0,
                "source_type_counts": [],
                "theme_count": 0,
                "sentiment_counts": {
                    "positive": 0,
                    "negative": 0,
                    "mixed": 0,
                    "neutral": 0,
                },
            },
            "themes": [],
            "keywords": [],
            "sentiment": {
                "counts": {
                    "positive": 0,
                    "negative": 0,
                    "mixed": 0,
                    "neutral": 0,
                },
                "caveat": "Lexicon heuristic.",
            },
            "ai": {"used": False, "status": "no_records"},
            "warnings": ["No approved qualitative records were supplied for this project."],
            "insights": [],
        },
        "learning": {
            "has_previous": False,
            "observations": [],
            "note": "No model training or fine-tuning is performed.",
        },
        "ai_brief": {"used": False, "status": "no_data"},
        "warnings": [],
        "privacy": {"project_scoped": True},
    }


def test_empty_sections_still_produce_usable_pages_and_notes():
    spec = build_dashboard_spec(_empty_sections())
    assert [page["id"] for page in spec["pages"]] == [
        "overview",
        "quantitative",
        "qualitative",
        "learning",
    ]
    assert spec["kpis"] == []
    assert spec["charts"] == []
    note_ids = {note["id"] for note in spec["notes"]}
    assert "overview-notes" in note_ids
    assert "quant-empty" in note_ids
    assert "qual-empty" in note_ids
    assert "learning-observations" in note_ids
    for page in spec["layout"]["pages"]:
        assert page["widgets"], f"Page {page['id']} should not be empty"
        for widget in page["widgets"]:
            assert 1 <= widget["span"] <= 12


def test_html_is_standalone_offline_and_round_trips_embedded_json():
    spec = build_dashboard_spec(_empty_sections())
    spec["title"] = "Safe </script><script>alert(1)</script> dashboard"
    document = render_dashboard_html(spec, language="en")
    assert "<title>Safe &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt; dashboard</title>" in document
    assert "http-equiv=\"Content-Security-Policy\"" in document
    assert "src=\"http" not in document
    assert "https://" not in document
    assert "</script><script>alert(1)</script>" not in document
    match = re.search(
        r'<script type="application/json" id="dashboard-data">(.*?)</script>',
        document,
        re.DOTALL,
    )
    assert match is not None
    embedded = json.loads(match.group(1))
    assert embedded["title"] == "Safe </script><script>alert(1)</script> dashboard"
    assert embedded["pages"] == spec["pages"]

from __future__ import annotations

import json
import re
from datetime import date

from fastapi.testclient import TestClient

from app.config import Settings
from app.dashboards import build_dashboard_spec
from app.ml import fit_forecast
from app.predictive import (
    analyze_predictive,
    forecast_qualitative,
    forecast_statistical,
    run_qualitative_ml,
)
from app.stats import analyze_statistical
from app.storage import AnalysisStore

from app.main import create_app

API_KEY = "test-analytics-key-1234567890"
HEADERS = {"X-API-Key": API_KEY}


def _settings() -> Settings:
    return Settings(
        api_key=API_KEY,
        db_path=":memory:",
        ollama_enabled=False,
        max_snapshots_per_project=10,
        max_qualitative_records=200,
    )


def _monthly_points(start_value: float = 10.0, step: float = 5.0, count: int = 8):
    return [
        {
            "date": f"2026-{month:02d}-01",
            "value": start_value + (month - 1) * step,
        }
        for month in range(1, count + 1)
    ]


def _monthly_series(metric: str = "Attendance", *, step: float = 5.0, count: int = 8):
    return [
        {
            "projectId": "proj-1",
            "metric": metric,
            "date": f"2026-{month:02d}-01",
            "value": 10 + (month - 1) * step,
            "group": "All",
            "unit": "people",
        }
        for month in range(1, count + 1)
    ]


def _indicator_with_history() -> dict:
    return {
        "id": "i1",
        "projectId": "proj-1",
        "title": "Households with improved water access",
        "unit": "%",
        "baseline": 0,
        "target": 100,
        "currentValue": 65,
        "targetDate": "2026-12-01",
        "history": [
            {"date": f"2026-{month:02d}-01", "value": 10 + (month - 1) * 8}
            for month in range(1, 8)
        ],
    }


def _qualitative_records():
    records = []
    for month in range(1, 9):
        for index in range(3):
            positive = index < 2
            category = (
                "Access"
                if positive
                else ("Training" if month % 2 == 0 else "")
            )
            text = (
                "Water access improved and is reliable for households."
                if positive
                else "Training sessions were useful and accessible for staff; "
                "water access remains delayed."
            )
            if month == 8 and index == 2:
                text = "Emergency preparedness and flood readiness were raised by staff."
                category = "Preparedness"
            records.append(
                {
                    "id": f"q-{month}-{index}",
                    "projectId": "proj-1",
                    "sourceType": "learning_review",
                    "date": f"2026-{month:02d}-15",
                    "category": category,
                    "text": text,
                }
            )
    return records


def test_fit_forecast_trend_intervals_and_target_projection():
    result = fit_forecast(
        _monthly_points(),
        horizon=3,
        period_days=30,
        target_date="2026-12-01",
        confidence_level=0.9,
    )
    assert result["status"] == "ok"
    assert result["method"] == "numpy_time_series_ml"
    assert result["model"] in {"linear_trend", "holt_linear", "ar1_ridge", "naive"}
    assert result["points_used"] == 8
    assert result["confidence"] in {"high", "medium", "low"}
    assert result["metrics"]["evaluation"] == "backtest"
    assert result["metrics"]["mae"] is not None
    assert result["metrics"]["rmse"] is not None
    assert len(result["forecast"]) == 3
    values = []
    for row in result["forecast"]:
        assert date.fromisoformat(row["date"]) > date(2026, 8, 1)
        assert row["lower"] <= row["value"] <= row["upper"]
        values.append(row["value"])
    assert values == sorted(values), "linear rising series should project upward"
    assert result["target_projection"] is not None
    target = result["target_projection"]
    assert target["date"] == "2026-12-01"
    assert target["lower"] <= target["value"] <= target["upper"]
    assert any(row["selected"] for row in result["candidates"])
    assert "not guarantees" in result["caveat"].lower()


def test_fit_forecast_insufficient_and_nonnegative_bounds():
    insufficient = fit_forecast([{"date": "2026-01-01", "value": 10}], horizon=2)
    assert insufficient["status"] == "insufficient_data"
    assert insufficient["forecast"] == []
    assert "At least" in insufficient["detail"]

    falling = fit_forecast(
        [
            {"date": "2026-01-01", "value": 30},
            {"date": "2026-02-01", "value": 15},
            {"date": "2026-03-01", "value": 4},
            {"date": "2026-04-01", "value": 1},
            {"date": "2026-05-01", "value": 0},
        ],
        horizon=3,
        period_days=30,
    )
    assert falling["status"] == "ok"
    assert all(row["value"] >= 0 for row in falling["forecast"])
    assert all(row["lower"] >= 0 for row in falling["forecast"])


def test_forecast_statistical_series_and_indicator_trajectory():
    indicator = {
        "id": "i1",
        "project_id": "proj-1",
        "title": "Households with improved water access",
        "unit": "%",
        "baseline": 0,
        "target": 100,
        "current_value": 65,
        "target_date": date(2026, 12, 1),
        "history": [
            {"date": date(2026, month, 1), "value": 10 + (month - 1) * 8}
            for month in range(1, 8)
        ],
    }
    series = [
        {
            "project_id": "proj-1",
            "metric": "Attendance",
            "date": f"2026-{month:02d}-01",
            "value": 10 + (month - 1) * 5,
            "group": "All",
            "unit": "people",
        }
        for month in range(1, 9)
    ]
    statistical = analyze_statistical(
        indicators=[indicator],
        series=series,
        observations=[],
        submissions=[],
        actions=[],
        disaggregations=[],
    )
    statistical["indicators"][0]["history"] = indicator["history"]
    statistical["indicators"][0]["target_date"] = "2026-12-01"

    result = forecast_statistical(
        statistical,
        indicators=[indicator],
        project={"end_date": "2026-12-31"},
        horizon=3,
    )
    assert result["status"] == "ok"
    assert result["summary"]["series_forecast_count"] == 1
    assert result["summary"]["indicator_forecast_count"] == 1
    series_forecast = result["series_forecasts"][0]
    assert series_forecast["metric"] == "Attendance"
    assert len(series_forecast["history"]) == 8
    assert len(series_forecast["forecast"]) == 3
    assert series_forecast["forecast"][0]["value"] > 40

    indicator_forecast = result["indicator_forecasts"][0]
    assert indicator_forecast["status"] == "ok"
    assert indicator_forecast["direction"] == "increase"
    assert indicator_forecast["projected_progress_pct"] is not None
    assert 0 <= indicator_forecast["target_probability_pct"] <= 100
    assert indicator_forecast["probability_horizon_date"] == "2026-12-01"
    assert indicator_forecast["estimated_target_date"] is not None
    assert len(indicator_forecast["history"]) == 7
    assert result["observations"]


def test_forecast_statistical_insufficient_history():
    statistical = analyze_statistical(
        indicators=[
            {
                "id": "i1",
                "title": "Unmeasured indicator",
                "baseline": 0,
                "target": 100,
            }
        ],
        series=[
            {
                "metric": "Attendance",
                "date": "2026-01-01",
                "value": 10,
            },
            {
                "metric": "Attendance",
                "date": "2026-02-01",
                "value": 20,
            },
        ],
        observations=[],
        submissions=[],
        actions=[],
        disaggregations=[],
    )
    result = forecast_statistical(statistical, indicators=[{"id": "i1", "title": "Unmeasured indicator"}])
    assert result["status"] == "insufficient_data"
    assert result["series_forecasts"] == []
    assert result["indicator_forecasts"][0]["status"] == "insufficient_history"
    assert result["warnings"]


def test_forecast_qualitative_volume_sentiment_and_emerging_themes():
    records = _qualitative_records()
    records.append(
        {
            "id": "undated",
            "date": None,
            "category": "Access",
            "text": "Undated note about water access.",
        }
    )
    result = forecast_qualitative(records, horizon=3)
    assert result["status"] == "ok"
    assert result["cadence"] == "month"
    assert result["bucket_count"] == 8
    assert result["summary"]["dated_record_count"] == len(records) - 1
    assert result["summary"]["undated_record_count"] == 1
    assert any("no usable date" in warning for warning in result["warnings"])

    volume = result["volume_forecast"]
    assert volume["status"] == "ok"
    assert volume["metric"] == "qualitative_record_count"
    assert len(volume["forecast"]) == 3
    assert all(row["value"] >= 0 for row in volume["forecast"])
    assert all(row["lower"] <= row["value"] <= row["upper"] for row in volume["forecast"])

    sentiment = result["sentiment_forecast"]
    assert sentiment["status"] == "ok"
    assert len(sentiment["forecast"]) == 3
    negative = result["negative_share_forecast"]
    assert negative["status"] == "ok"
    assert all(0 <= row["value"] <= 1 for row in negative["forecast"])

    themes = {item["theme"]: item for item in result["theme_forecasts"]}
    assert "Access" in themes
    emerging = {item["theme"]: item for item in result["emerging_themes"]}
    assert "Preparedness" in emerging
    assert emerging["Preparedness"]["status"] == "emerging"
    assert "Access" not in emerging
    assert result["observations"]
    assert "not represent population prevalence" in result["caveat"].lower()


def test_classifier_and_kmeans_clusters_on_sanitized_records():
    records = [
        {"id": "a1", "text": "Water access improved and is reliable for households.", "category": "Access"},
        {"id": "a2", "text": "Safe water access and reliable taps improved.", "category": "Access"},
        {"id": "t1", "text": "Training workshop was useful and accessible for staff.", "category": "Training"},
        {"id": "t2", "text": "Useful training sessions improved staff facilitation skills.", "category": "Training"},
        {"id": "u1", "text": "Reliable water access improved for households.", "category": "Unknown"},
        {"id": "u2", "text": "Training workshop useful for staff skills.", "category": None},
        {"id": "u3", "text": "Water taps reliable and access improved.", "category": ""},
    ]
    result = run_qualitative_ml(records)
    assert result["enabled"] is True
    assert result["status"] == "ok"
    classifier = result["category_classifier"]
    assert classifier["status"] == "trained"
    assert classifier["method"] in {"tfidf_logistic_regression", "tfidf_centroid"}
    assert len(classifier["predictions"]) == 3
    predictions = {item["record_id"]: item for item in classifier["predictions"]}
    assert predictions["u1"]["predicted_category"] == "Access"
    assert predictions["u2"]["predicted_category"] == "Training"
    for item in classifier["predictions"]:
        assert 0 <= item["confidence"] <= 1
        assert item["requires_human_review"] is True
        assert item["probabilities"]

    clusters = result["topic_clusters"]
    assert clusters["status"] == "ok"
    assert clusters["cluster_count"] >= 2
    assert sum(item["record_count"] for item in clusters["clusters"]) >= 4
    for cluster in clusters["clusters"]:
        assert cluster["top_terms"]
        assert cluster["record_ids"]
        assert cluster["cluster_id"].startswith("cluster-")
        assert cluster["mean_sentiment_score"] is not None
    assert any(model["name"] == "tfidf_kmeans" for model in result["models"])

    too_small = run_qualitative_ml(
        [
            {"id": "1", "text": "Water access.", "category": "Access"},
            {"id": "2", "text": "Training useful.", "category": None},
            {"id": "3", "text": "Water access reliable.", "category": None},
        ]
    )
    assert too_small["category_classifier"]["status"] == "insufficient_labels"
    assert too_small["topic_clusters"]["status"] == "insufficient_data"

    disabled = run_qualitative_ml(records, enabled=False)
    assert disabled["status"] == "disabled"
    assert disabled["category_classifier"]["status"] == "disabled"
    assert disabled["topic_clusters"]["status"] == "disabled"


def test_analyze_predictive_assembles_and_respects_disable_flag():
    indicator = _indicator_with_history()
    statistical = analyze_statistical(
        indicators=[
            {
                "id": "i1",
                "title": indicator["title"],
                "unit": "%",
                "baseline": 0,
                "target": 100,
                "current_value": 65,
                "history": indicator["history"],
                "target_date": "2026-12-01",
            }
        ],
        series=[
            {
                "metric": "Attendance",
                "date": item["date"],
                "value": item["value"],
            }
            for item in _monthly_points()
        ],
        observations=[],
        submissions=[],
        actions=[],
        disaggregations=[],
    )
    records = _qualitative_records()
    payload = analyze_predictive(
        statistical=statistical,
        indicators=[_indicator_with_history()],
        records=records,
        project={"end_date": "2026-12-31"},
        horizon=3,
        confidence_level=0.95,
    )
    assert payload["enabled"] is True
    assert payload["status"] == "ok"
    assert payload["requires_human_review"] is True
    assert payload["summary"]["has_output"] is True
    assert payload["summary"]["series_forecast_count"] == 1
    assert payload["summary"]["indicator_forecast_count"] == 1
    assert payload["summary"]["qualitative_forecast_ready"] is True
    assert payload["summary"]["ml_status"] == "ok"
    assert len(payload["models"]) >= 4
    assert payload["observations"]
    assert "not guarantees" in payload["caveat"].lower()

    disabled = analyze_predictive(
        statistical=statistical,
        indicators=[],
        records=records,
        enabled=False,
    )
    assert disabled["status"] == "disabled"
    assert disabled["summary"]["has_output"] is False
    assert disabled["ml"]["status"] == "disabled"

    statistical_only = analyze_predictive(
        statistical=statistical,
        indicators=[_indicator_with_history()],
        records=[],
        include_qualitative=False,
    )
    assert statistical_only["qualitative"]["status"] == "not_included"
    assert statistical_only["ml"]["status"] == "not_included"
    assert statistical_only["summary"]["series_forecast_count"] == 1


def _api_payload(*, include_predictions: bool = True, include_ml: bool = True) -> dict:
    records = _qualitative_records()
    records.append(
        {
            "id": "restricted-1",
            "projectId": "proj-1",
            "sourceType": "safeguarding",
            "date": "2026-08-15",
            "text": "SafeguardingNarrative must never be used in forecasts or ML.",
            "category": "RestrictedTopicToken",
        }
    )
    records.append(
        {
            "id": "other-1",
            "projectId": "proj-other",
            "sourceType": "learning_review",
            "date": "2026-08-15",
            "text": "AnotherProjectToken must never be used in forecasts or ML.",
            "category": "OtherProjectTopicToken",
        }
    )
    records.append(
        {
            "id": "redact-1",
            "projectId": "proj-1",
            "sourceType": "learning_review",
            "date": "2026-08-20",
            "category": "",
            "text": "Contact person@example.org about water access and reliable training.",
        }
    )
    return {
        "organizationId": "org-1",
        "projectId": "proj-1",
        "project": {
            "name": "Clean Water",
            "country": "Kenya",
            "sector": "WASH",
            "status": "active",
            "endDate": "2026-12-31",
        },
        "indicators": [
            _indicator_with_history(),
            {
                "id": "i-other",
                "projectId": "proj-other",
                "title": "Other project indicator",
                "baseline": 0,
                "target": 100,
                "currentValue": 10,
                "history": [
                    {"date": "2026-01-01", "value": 1},
                    {"date": "2026-02-01", "value": 2},
                    {"date": "2026-03-01", "value": 3},
                ],
            },
        ],
        "series": _monthly_series(),
        "observations": [],
        "submissions": [],
        "actions": [],
        "disaggregations": [],
        "qualitativeRecords": records,
        "options": {
            "useAi": False,
            "includePredictions": include_predictions,
            "includeMl": include_ml,
            "forecastHorizon": 3,
            "forecastConfidenceLevel": 0.9,
            "saveAnalysis": True,
        },
    }


def test_forecast_api_endpoint_returns_private_predictive_dashboard_and_snapshot():
    store = AnalysisStore(":memory:")
    app = create_app(_settings(), store=store)
    try:
        with TestClient(app) as client:
            response = client.post("/v1/forecast", json=_api_payload(), headers=HEADERS)
            assert response.status_code == 200, response.text
            body = response.json()
            assert body["predictive"]["status"] == "ok"
            summary = body["predictive"]["summary"]
            assert summary["has_output"] is True
            assert summary["series_forecast_count"] == 1
            assert summary["indicator_forecast_count"] == 1
            assert summary["qualitative_forecast_ready"] is True
            assert summary["ml_status"] == "ok"
            assert body["predictive"]["horizon"] == 3
            assert body["predictive"]["confidence_level"] == 0.9
            assert body["predictive"]["requires_human_review"] is True

            # Privacy filtering happens before forecasting, ML, and AI evidence.
            assert "SafeguardingNarrative" not in response.text
            assert "AnotherProjectToken" not in response.text
            assert "person@example.org" not in response.text
            assert "RestrictedTopicToken" not in response.text
            assert "OtherProjectTopicToken" not in response.text
            assert "Other project indicator" not in response.text

            indicator_forecasts = body["predictive"]["statistical"]["indicator_forecasts"]
            assert [item["indicator_id"] for item in indicator_forecasts] == ["i1"]
            classifier = body["predictive"]["ml"]["category_classifier"]
            assert classifier["status"] == "trained"
            predicted_ids = {
                item["record_id"] for item in classifier["predictions"]
            }
            assert "restricted-1" not in predicted_ids
            assert "other-1" not in predicted_ids
            assert "redact-1" in predicted_ids

            dashboard = body["dashboard"]
            page_ids = [page["id"] for page in dashboard["pages"]]
            assert page_ids == [
                "overview",
                "quantitative",
                "qualitative",
                "predictive",
                "learning",
            ]
            chart_ids = {chart["id"] for chart in dashboard["charts"]}
            table_ids = {table["id"] for table in dashboard["tables"]}
            note_ids = {note["id"] for note in dashboard["notes"]}
            assert "pred-series-1" in chart_ids
            assert "pred-indicator-progress" in chart_ids
            assert "pred-qual-volume" in chart_ids
            assert "pred-qual-sentiment" in chart_ids
            assert "pred-qual-negative-share" in chart_ids
            assert "pred-qual-theme-table" in table_ids
            assert "pred-ml-category-table" in table_ids
            assert "pred-ml-cluster-table" in table_ids
            assert "pred-methodology" in note_ids
            for page in dashboard["layout"]["pages"]:
                assert page["widgets"]
                for widget in page["widgets"]:
                    assert 1 <= widget["span"] <= 12
                    if widget["kind"] == "chart":
                        assert widget["id"] in chart_ids
                    elif widget["kind"] == "table":
                        assert widget["id"] in table_ids
                    elif widget["kind"] == "notes":
                        assert widget["id"] in note_ids
            kpi_ids = {item["id"] for item in dashboard["kpis"]}
            assert "kpi-forecast-count" in kpi_ids

            html = client.post("/v1/analyze/html", json=_api_payload(), headers=HEADERS)
            assert html.status_code == 200
            match = re.search(
                r'<script type="application/json" id="dashboard-data">(.*?)</script>',
                html.text,
                re.DOTALL,
            )
            assert match is not None
            embedded_dashboard = json.loads(match.group(1))
            assert any(
                page["title"] == "Forecast & ML"
                for page in embedded_dashboard["pages"]
            )
            assert "SafeguardingNarrative" not in html.text

            listing = client.get(
                "/v1/projects/proj-1/analyses",
                params={"organization_id": "org-1"},
                headers=HEADERS,
            )
            assert listing.status_code == 200
            listed = listing.json()["analyses"][0]["summary"]
            assert listed["has_forecasts"] is True
            assert listed["series_forecast_count"] == 1
            assert listed["indicator_forecast_count"] == 1
            assert listed["ml_status"] == "ok"

            analysis_id = body["analysis_id"]
            detail = client.get(
                f"/v1/projects/proj-1/analyses/{analysis_id}",
                params={"organization_id": "org-1"},
                headers=HEADERS,
            )
            assert detail.status_code == 200
            assert "SafeguardingNarrative" not in detail.text
            assert "person@example.org" not in detail.text

            # Disabling predictions yields a disabled predictive section and no page.
            disabled_response = client.post(
                "/v1/forecast",
                json=_api_payload(include_predictions=False),
                headers=HEADERS,
            )
            assert disabled_response.status_code == 200
            disabled = disabled_response.json()
            assert disabled["predictive"]["status"] == "disabled"
            assert all(
                page["id"] != "predictive"
                for page in disabled["dashboard"]["pages"]
            )

            # Disabling only ML keeps deterministic forecasts active.
            no_ml_response = client.post(
                "/v1/forecast",
                json=_api_payload(include_ml=False),
                headers=HEADERS,
            )
            assert no_ml_response.status_code == 200
            no_ml = no_ml_response.json()
            assert no_ml["predictive"]["ml"]["status"] == "disabled"
            assert no_ml["predictive"]["status"] == "ok"
            assert no_ml["predictive"]["summary"]["series_forecast_count"] == 1
    finally:
        store.close()


def test_dashboard_omits_predictive_page_without_outputs():
    spec = build_dashboard_spec(
        {
            "analysis_id": "analysis-1",
            "project_id": "project-1",
            "project": {"name": "Project"},
            "statistical": {
                "summary": {"indicator_count": 0, "measurable_count": 0},
                "indicators": [],
                "series": [],
                "correlations": [],
                "correlation_columns": [],
                "submission_quality": {},
                "action_status": {},
                "disaggregation": [],
                "warnings": [],
                "insights": [],
            },
            "qualitative": {
                "summary": {"record_count": 0},
                "themes": [],
                "keywords": [],
                "sentiment": {"counts": {}},
                "ai": {"used": False},
                "warnings": [],
                "insights": [],
            },
            "learning": {"has_previous": False, "observations": []},
            "predictive": {
                "enabled": True,
                "status": "insufficient_data",
                "summary": {"has_output": False},
                "observations": [],
                "warnings": [],
            },
            "ai_brief": {"used": False},
            "warnings": [],
        }
    )
    assert [page["id"] for page in spec["pages"]] == [
        "overview",
        "quantitative",
        "qualitative",
        "learning",
    ]

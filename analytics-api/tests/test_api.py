from __future__ import annotations

import json

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.ollama import OllamaClient, OllamaResult
from app.storage import AnalysisStore

API_KEY = "test-analytics-key-1234567890"
HEADERS = {"X-API-Key": API_KEY}


class ScriptedOllama(OllamaClient):
    def __init__(self, settings: Settings, responses=None, models=None):
        super().__init__(settings)
        self.responses = list(responses or [])
        self.models = list(models or [])
        self.calls = []

    async def list_models(self):
        return list(self.models)

    async def chat_json(self, messages, *, model=None):
        self.calls.append(messages)
        item = self.responses.pop(0)
        if isinstance(item, OllamaResult):
            return item
        return OllamaResult(
            content=json.dumps(item),
            prompt_tokens=20,
            response_tokens=10,
        )


def _settings(*, ollama_enabled: bool = False, max_snapshots: int = 50) -> Settings:
    return Settings(
        api_key=API_KEY,
        db_path=":memory:",
        ollama_enabled=ollama_enabled,
        max_snapshots_per_project=max_snapshots,
        max_qualitative_records=200,
    )


def _payload(progress: float = 75.0, *, project_name: str = "Clean Water", use_ai: bool = False):
    return {
        "organizationId": "org-1",
        "projectId": "proj-1",
        "project": {
            "name": project_name,
            "country": "Kenya",
            "sector": "WASH",
            "status": "active",
        },
        "indicators": [
            {
                "id": "i1",
                "projectId": "proj-1",
                "title": "Households with improved water access",
                "unit": "%",
                "baseline": 0,
                "target": 100,
                "currentValue": progress,
                "lastMeasuredOn": "2026-02-01",
            },
            {
                "id": "i2",
                "projectId": "proj-other",
                "title": "Other project indicator",
                "baseline": 0,
                "target": 100,
                "currentValue": 10,
            },
        ],
        "series": [
            {
                "projectId": "proj-1",
                "metric": "Attendance",
                "date": "2026-01-01",
                "value": 10,
                "group": "All",
                "unit": "people",
            },
            {
                "projectId": "proj-1",
                "metric": "Attendance",
                "date": "2026-02-01",
                "value": 20,
                "group": "All",
                "unit": "people",
            },
        ],
        "observations": [
            {"projectId": "proj-1", "values": {"A": 1, "B": 2}},
            {"projectId": "proj-1", "values": {"A": 2, "B": 4}},
            {"projectId": "proj-1", "values": {"A": 3, "B": 6}},
            {"projectId": "proj-1", "values": {"A": 4, "B": 8}},
        ],
        "submissions": [
            {"projectId": "proj-1", "status": "approved", "qualityStatus": "accepted"},
            {"projectId": "proj-1", "status": "submitted", "qualityStatus": "submitted"},
        ],
        "actions": [
            {"projectId": "proj-1", "status": "completed", "dueDate": "2026-01-01"},
            {"projectId": "proj-1", "status": "open", "dueDate": "2020-01-01"},
        ],
        "disaggregations": [
            {
                "projectId": "proj-1",
                "dimension": "sex",
                "category": "female",
                "count": 6,
                "denominator": 12,
            },
            {
                "projectId": "proj-1",
                "dimension": "sex",
                "category": "male",
                "count": 2,
                "denominator": 12,
            },
        ],
        "qualitativeRecords": [
            {
                "id": "q1",
                "projectId": "proj-1",
                "sourceType": "learning_review",
                "date": "2026-02-01",
                "category": "Access",
                "text": "Water access improved and is reliable. Contact jane@example.org for details.",
            },
            {
                "id": "q2",
                "projectId": "proj-1",
                "sourceType": "safeguarding",
                "text": "Restricted safeguarding narrative must never be used.",
            },
            {
                "id": "q3",
                "projectId": "proj-other",
                "sourceType": "learning_review",
                "text": "Another project narrative must never be used.",
            },
        ],
        "options": {
            "useAi": use_ai,
            "topThemes": 5,
            "smallCellThreshold": 5,
            "saveAnalysis": True,
        },
    }


def _client(settings: Settings, ollama=None):
    store = AnalysisStore(":memory:")
    app = create_app(settings, store=store, ollama=ollama)
    return store, TestClient(app)


def test_health_and_authentication_fail_closed():
    store, client = _client(_settings())
    try:
        with client:
            health = client.get("/health")
            assert health.status_code == 200
            assert health.json()["status"] == "ok"
            assert API_KEY not in health.text
            assert "base_url" not in health.text

            assert client.get("/v1/status").status_code == 401
            assert client.get("/v1/status", headers={"X-API-Key": "wrong"}).status_code == 401
            missing = client.post("/v1/analyze", json=_payload())
            assert missing.status_code == 401
            assert API_KEY not in missing.text
            assert client.get("/v1/status", headers=HEADERS).status_code == 200
            bearer = client.get(
                "/v1/status", headers={"Authorization": f"Bearer {API_KEY}"}
            )
            assert bearer.status_code == 200
            assert bearer.json()["ollama"]["status"] == "disabled"
            assert bearer.headers["x-content-type-options"] == "nosniff"
            assert bearer.headers["cache-control"] == "no-store"
    finally:
        store.close()


def test_full_analysis_persists_memory_scopes_records_and_renders_dashboard():
    store, client = _client(_settings())
    try:
        with client:
            response = client.post("/v1/analyze", json=_payload(), headers=HEADERS)
            assert response.status_code == 200, response.text
            body = response.json()
            analysis_id = body["analysis_id"]
            assert body["stored"] is True
            assert body["mode"] == "full"
            assert body["organization_id"] == "org-1"
            assert body["project_id"] == "proj-1"
            assert body["project"]["name"] == "Clean Water"
            assert body["ai_used"] is False

            stats = body["statistical"]
            assert stats["summary"]["indicator_count"] == 1
            assert stats["summary"]["measurable_count"] == 1
            assert stats["summary"]["average_progress_pct"] == 75.0
            assert stats["indicators"][0]["status"] == "on_track"
            assert stats["summary"]["disaggregation_cells_suppressed"] == 1
            assert [cell["category"] for cell in stats["disaggregation"]] == ["female"]
            assert stats["summary"]["action_overdue_count"] == 1
            assert stats["correlations"][0]["metric_a"] == "A"
            assert len(stats["correlations"][0]["points"]) == 4

            privacy = body["privacy"]
            assert privacy["statistical"]["excluded_other_project"] == 1
            assert privacy["qualitative"]["input_count"] == 3
            assert privacy["qualitative"]["selected_count"] == 1
            assert privacy["qualitative"]["excluded"]["restricted_source_type"] == 1
            assert privacy["qualitative"]["excluded"]["other_project"] == 1
            assert privacy["qualitative"]["redactions"]["email"] == 1

            qual = body["qualitative"]
            assert qual["summary"]["record_count"] == 1
            assert qual["ai"]["used"] is False
            assert qual["ai"]["status"] == "disabled_by_request"
            assert body["ai_brief"]["used"] is False
            assert body["learning"]["has_previous"] is False
            assert "jane@example.org" not in response.text
            assert "Restricted safeguarding narrative" not in response.text
            assert "Another project narrative" not in response.text

            dashboard = body["dashboard"]
            assert [page["title"] for page in dashboard["pages"]] == [
                "Overview",
                "Quantitative",
                "Qualitative",
                "Learning memory",
            ]
            chart_types = {chart["type"] for chart in dashboard["charts"]}
            assert {"bar", "donut", "line", "scatter", "heatmap"} <= chart_types
            chart_ids = {chart["id"] for chart in dashboard["charts"]}
            assert "indicator-progress" in chart_ids
            assert "quant-correlation-heatmap" in chart_ids
            assert "qualitative-themes" in chart_ids
            table_ids = {table["id"] for table in dashboard["tables"]}
            note_ids = {note["id"] for note in dashboard["notes"]}
            layout_ids = set()
            for page in dashboard["layout"]["pages"]:
                for widget in page["widgets"]:
                    if widget["kind"] == "chart":
                        assert widget["id"] in chart_ids
                        layout_ids.add(widget["id"])
                    elif widget["kind"] == "table":
                        assert widget["id"] in table_ids
                        layout_ids.add(widget["id"])
                    elif widget["kind"] == "notes":
                        assert widget["id"] in note_ids
                        layout_ids.add(widget["id"])
            assert "indicator-progress" in layout_ids
            # Suppressed small cells never appear in chart data.
            progress_chart = next(c for c in dashboard["charts"] if c["id"] == "indicator-progress")
            assert all(item["value"] != 10 for item in progress_chart["data"])

            listing = client.get(
                "/v1/projects/proj-1/analyses",
                params={"organization_id": "org-1"},
                headers=HEADERS,
            )
            assert listing.status_code == 200
            assert listing.json()["count"] == 1
            assert listing.json()["analyses"][0]["id"] == analysis_id
            assert listing.json()["analyses"][0]["summary"]["chart_count"] == len(
                dashboard["charts"]
            )

            detail = client.get(
                f"/v1/projects/proj-1/analyses/{analysis_id}",
                params={"organization_id": "org-1"},
                headers=HEADERS,
            )
            assert detail.status_code == 200
            assert detail.json()["result"]["analysis_id"] == analysis_id

            html = client.get(
                f"/v1/projects/proj-1/analyses/{analysis_id}/dashboard/html",
                params={"organization_id": "org-1"},
                headers=HEADERS,
            )
            assert html.status_code == 200
            assert html.headers["content-type"].startswith("text/html")
            assert "Clean Water" in html.text
            assert "dashboard-data" in html.text
            assert "default-src 'none'" in html.headers["content-security-policy"]

            # A second run compares against the first snapshot.
            second_response = client.post(
                "/v1/analyze", json=_payload(progress=95.0), headers=HEADERS
            )
            assert second_response.status_code == 200
            second = second_response.json()
            assert second["learning"]["has_previous"] is True
            assert second["learning"]["history_analyzed"] == 1
            assert second["learning"]["indicator_changes"][0]["delta_percentage_points"] == 20.0

            histories = client.get(
                "/v1/projects/proj-1/analyses",
                params={"organization_id": "org-1"},
                headers=HEADERS,
            ).json()
            assert histories["count"] == 2
            assert histories["analyses"][0]["id"] == second["analysis_id"]

            # Snapshot visibility and deletion are tenant-scoped.
            assert (
                client.get(
                    "/v1/projects/proj-1/analyses",
                    params={"organization_id": "org-2"},
                    headers=HEADERS,
                ).json()["count"]
                == 0
            )
            assert (
                client.get(
                    f"/v1/projects/proj-1/analyses/{analysis_id}",
                    params={"organization_id": "org-2"},
                    headers=HEADERS,
                ).status_code
                == 404
            )
            assert (
                client.delete(
                    f"/v1/projects/proj-1/analyses/{analysis_id}",
                    params={"organization_id": "org-2"},
                    headers=HEADERS,
                ).status_code
                == 404
            )
            deleted = client.delete(
                f"/v1/projects/proj-1/analyses/{analysis_id}",
                params={"organization_id": "org-1"},
                headers=HEADERS,
            )
            assert deleted.status_code == 200
            all_deleted = client.delete(
                "/v1/projects/proj-1/analyses",
                params={"organization_id": "org-1"},
                headers=HEADERS,
            )
            assert all_deleted.status_code == 200
            assert all_deleted.json()["deleted_count"] == 1
            assert (
                client.get(
                    "/v1/projects/proj-1/analyses",
                    params={"organization_id": "org-1"},
                    headers=HEADERS,
                ).json()["count"]
                == 0
            )
    finally:
        store.close()


def test_partial_endpoints_and_save_flag_and_html_analysis():
    store, client = _client(_settings())
    try:
        with client:
            stats_payload = _payload()
            stats_payload["options"]["saveAnalysis"] = True
            stats_only = client.post(
                "/v1/analyze/statistical", json=stats_payload, headers=HEADERS
            )
            assert stats_only.status_code == 200, stats_only.text
            stats_body = stats_only.json()
            assert stats_body["mode"] == "statistical"
            assert "statistical" in stats_body
            assert "qualitative" not in stats_body
            assert stats_body["stored"] is True
            assert any(page["id"] == "quantitative" for page in stats_body["dashboard"]["pages"])
            assert all(
                page["id"] != "qualitative" for page in stats_body["dashboard"]["pages"]
            )

            qual_payload = {
                "organizationId": "org-1",
                "projectId": "proj-2",
                "project": {"name": "Qualitative project"},
                "records": [
                    {
                        "projectId": "proj-2",
                        "sourceType": "learning_review",
                        "date": "2026-02-01",
                        "text": "Training was useful and accessible.",
                        "category": "Training",
                    }
                ],
                "options": {"useAi": False, "saveAnalysis": True},
            }
            qual_only = client.post(
                "/v1/analyze/qualitative", json=qual_payload, headers=HEADERS
            )
            assert qual_only.status_code == 200, qual_only.text
            qual_body = qual_only.json()
            assert qual_body["mode"] == "qualitative"
            assert "qualitative" in qual_body
            assert "statistical" not in qual_body
            assert qual_body["stored"] is True

            unsaved_payload = _payload()
            unsaved_payload["options"]["saveAnalysis"] = False
            unsaved = client.post(
                "/v1/analyze", json=unsaved_payload, headers=HEADERS
            )
            assert unsaved.status_code == 200, unsaved.text
            assert unsaved.json()["stored"] is False
            listing = client.get(
                "/v1/projects/proj-1/analyses",
                params={"organization_id": "org-1"},
                headers=HEADERS,
            ).json()
            # Only the statistical-only snapshot for proj-1 was saved.
            assert listing["count"] == 1

            html = client.post("/v1/analyze/html", json=_payload(), headers=HEADERS)
            assert html.status_code == 200
            assert html.headers["content-type"].startswith("text/html")
            assert html.headers["content-security-policy"].startswith("default-src 'none'")
            assert "dashboard-data" in html.text
    finally:
        store.close()


def test_html_analysis_escapes_untrusted_strings():
    store, client = _client(_settings())
    try:
        with client:
            payload = _payload(project_name="</script><script>alert(1)</script>")
            payload["qualitativeRecords"][0]["text"] = "Evidence </script><img src=x onerror=alert(2)>"
            response = client.post("/v1/analyze/html", json=payload, headers=HEADERS)
            assert response.status_code == 200
            assert "</script><script>alert(1)</script>" not in response.text
            assert "\\u003c/script\\u003e" in response.text
            assert "<img src=x onerror=alert(2)>" not in response.text
            assert "&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;" in response.text
    finally:
        store.close()


def test_validation_errors_do_not_echo_submitted_values():
    store, client = _client(_settings())
    try:
        with client:
            bad = _payload()
            bad["organizationId"] = ""
            bad["project"]["name"] = "TOPSECRET_VALUE_SHOULD_NOT_ECHO"
            bad["options"]["language"] = "not a valid language!"
            response = client.post("/v1/analyze", json=bad, headers=HEADERS)
            assert response.status_code == 422
            assert "TOPSECRET_VALUE_SHOULD_NOT_ECHO" not in response.text
            assert "not a valid language!" not in response.text
            body = response.json()
            assert body["detail"] == "Request validation failed."
            assert body["errors"]
            assert all("input" not in item for item in body["errors"])
    finally:
        store.close()


def test_ollama_brief_and_qualitative_ai_flow():
    settings = _settings(ollama_enabled=True)
    ollama = ScriptedOllama(
        settings,
        responses=[
            {
                "themes": [
                    {
                        "name": "Water reliability",
                        "description": "Records describe improved and reliable water access.",
                        "keywords": ["water", "reliable"],
                        "source_refs": ["R1"],
                        "interpretation": "Validate with programme staff.",
                    }
                ],
                "overall_summary": "Approved records point to improved water reliability.",
                "caveats": ["Only one record was available."],
            },
            {
                "headline": "Water access is progressing with positive qualitative signals",
                "executive_summary": "Indicator progress is on track and approved records describe reliable water access.",
                "findings": [
                    {
                        "text": "The water access indicator is at 75% of its target span.",
                        "basis_refs": ["indicator:i1", "theme:1"],
                    },
                    {
                        "text": "This finding has an invalid reference and must be dropped.",
                        "basis_refs": ["unknown:999"],
                    },
                ],
                "caveats": ["Qualitative evidence is based on one record."],
                "suggested_learning_questions": [
                    "What explains the remaining gap to target?"
                ],
            },
        ],
        models=[settings.ollama_model],
    )
    store, client = _client(settings, ollama)
    try:
        with client:
            status = client.get("/v1/status", headers=HEADERS)
            assert status.status_code == 200
            assert status.json()["ollama"]["status"] == "ok"
            assert status.json()["ollama"]["model_available"] is True

            payload = _payload(use_ai=True)
            response = client.post("/v1/analyze", json=payload, headers=HEADERS)
            assert response.status_code == 200, response.text
            body = response.json()
            assert body["ai_used"] is True
            assert body["qualitative"]["ai"]["used"] is True
            assert body["qualitative"]["themes"][0]["name"] == "Water reliability"
            brief = body["ai_brief"]
            assert brief["used"] is True
            assert brief["status"] == "ok"
            assert brief["requires_human_review"] is True
            assert len(brief["findings"]) == 1
            assert brief["findings"][0]["basis_refs"] == ["indicator:i1", "theme:1"]
            assert len(ollama.calls) == 2
            joined = json.dumps(ollama.calls)
            assert "jane@example.org" not in joined
            assert "Restricted safeguarding narrative" not in joined
            assert any(note["id"] == "overview-ai-brief" for note in body["dashboard"]["notes"])
    finally:
        store.close()

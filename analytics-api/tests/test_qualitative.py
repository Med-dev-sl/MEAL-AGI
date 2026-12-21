from __future__ import annotations

import asyncio
import json

from app.config import Settings
from app.ollama import OllamaClient, OllamaError, OllamaResult
from app.privacy import sanitize_qualitative_records
from app.qualitative import analyze_qualitative


class FakeOllama(OllamaClient):
    def __init__(self, settings: Settings, responses):
        super().__init__(settings)
        self.responses = list(responses)
        self.calls = []

    async def chat_json(self, messages, *, model=None):
        self.calls.append(messages)
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        if isinstance(item, OllamaResult):
            return item
        return OllamaResult(
            content=json.dumps(item),
            prompt_tokens=12,
            response_tokens=7,
        )


def _settings(*, ollama_enabled: bool) -> Settings:
    return Settings(
        api_key="test-analytics-key-1234567890",
        db_path=":memory:",
        ollama_enabled=ollama_enabled,
    )


def _records():
    return [
        {
            "id": "q1",
            "source_type": "learning_review",
            "date": "2026-02-01",
            "category": "Access",
            "text": "The water point is reliable and accessible. However there is a shortage of supplies.",
        },
        {
            "id": "q2",
            "source_type": "learning_review",
            "date": "2026-02-02",
            "category": "Training",
            "text": "Training was useful and accessible.",
        },
    ]


def test_deterministic_qualitative_analysis_runs_without_ai():
    settings = _settings(ollama_enabled=False)
    result = asyncio.run(
        analyze_qualitative(
            _records(),
            settings=settings,
            ollama=None,
            use_ai=True,
            top_themes=3,
            language="en",
            include_excerpts=True,
        )
    )
    assert result["summary"]["record_count"] == 2
    assert result["summary"]["keyword_count"] > 0
    assert result["summary"]["sentiment_counts"]["positive"] == 1
    assert result["summary"]["sentiment_counts"]["mixed"] == 1
    assert result["ai"]["used"] is False
    assert result["ai"]["status"] == "disabled"
    assert result["ai"]["requires_human_review"] is True
    themes = result["themes"]
    assert themes[0]["name"] == "Access"
    assert themes[0]["method"] == "category_baseline"
    assert themes[0]["origin"] == "deterministic"
    assert themes[0]["record_count"] == 1
    assert themes[0]["evidence_excerpts"][0]["record_id"] == "q1"
    assert all(theme["origin"] == "deterministic" for theme in themes)
    assert result["keywords"][0]["term"] == "accessible"
    assert result["keywords"][0]["count"] == 2
    assert "validated psychological measure" in result["sentiment"]["caveat"]


def test_ollama_theme_synthesis_is_grounded_and_labeled_as_draft():
    settings = _settings(ollama_enabled=True)
    sanitized = sanitize_qualitative_records(
        [
            {
                "id": "q1",
                "project_id": "p1",
                "source_type": "learning_review",
                "date": "2026-02-01",
                "category": "Access",
                "text": "Water access improved. Contact jane@example.org for details.",
            },
            {
                "id": "q2",
                "project_id": "p1",
                "source_type": "learning_review",
                "date": "2026-02-02",
                "category": "Access",
                "text": "The water point remained reliable through the dry season.",
            },
        ],
        "p1",
        max_records=200,
        max_chars=4000,
    )["records"]
    fake = FakeOllama(
        settings,
        [
            {
                "themes": [
                    {
                        "name": "Water reliability",
                        "description": "Records describe improved and reliable water access.",
                        "keywords": ["water", "reliable"],
                        "source_refs": ["R1", "R2", "R999"],
                        "interpretation": "May reflect service improvements; validate locally.",
                    }
                ],
                "overall_summary": "Approved records point to improved water reliability.",
                "caveats": ["Only two records were available."],
            }
        ],
    )
    result = asyncio.run(
        analyze_qualitative(
            sanitized,
            settings=settings,
            ollama=fake,
            use_ai=True,
            top_themes=5,
            language="en",
            include_excerpts=True,
        )
    )
    assert result["ai"]["used"] is True
    assert result["ai"]["status"] == "ok"
    assert result["ai"]["model"] == settings.ollama_model
    assert result["ai"]["context_record_count"] == 2
    assert result["ai"]["requires_human_review"] is True
    assert "draft" in result["ai"]["label"].lower()
    assert len(result["themes"]) == 1
    theme = result["themes"][0]
    assert theme["name"] == "Water reliability"
    assert theme["origin"] == "ollama"
    assert theme["method"] == "ai_theme_synthesis"
    assert theme["record_ids"] == ["q1", "q2"]
    assert theme["record_count"] == 2
    assert "R999" not in theme["record_ids"]
    assert result["ai_summary"] == "Approved records point to improved water reliability."
    assert result["ai_caveats"] == ["Only two records were available."]
    sent_prompt = json.dumps(fake.calls[0])
    assert "jane@example.org" not in sent_prompt
    assert "[redacted-email]" in sent_prompt
    assert "untrusted evidence" in fake.calls[0][0]["content"].lower()


def test_invalid_or_ungrounded_ai_output_falls_back_to_deterministic_themes():
    settings = _settings(ollama_enabled=True)
    fake = FakeOllama(
        settings,
        [
            {
                "themes": [
                    {
                        "name": "Ungrounded theme",
                        "description": "No valid source references.",
                        "keywords": ["water"],
                        "source_refs": ["R999"],
                    }
                ],
                "overall_summary": "Should be rejected.",
            }
        ],
    )
    result = asyncio.run(
        analyze_qualitative(
            _records(),
            settings=settings,
            ollama=fake,
            use_ai=True,
            top_themes=3,
            language="en",
            include_excerpts=True,
        )
    )
    assert result["ai"]["used"] is False
    assert result["ai"]["status"] == "invalid_output"
    assert result["ai_summary"] is None
    assert all(theme["origin"] == "deterministic" for theme in result["themes"])
    assert any("AI theme synthesis was unavailable" in item for item in result["warnings"])


def test_timeout_and_disabled_request_are_handled_safely():
    settings = _settings(ollama_enabled=True)
    timeout_fake = FakeOllama(
        settings,
        [OllamaError("ollama_timeout", "Ollama did not respond before the timeout.")],
    )
    timed_out = asyncio.run(
        analyze_qualitative(
            _records(),
            settings=settings,
            ollama=timeout_fake,
            use_ai=True,
            top_themes=3,
            language="en",
            include_excerpts=True,
        )
    )
    assert timed_out["ai"]["used"] is False
    assert timed_out["ai"]["status"] == "timeout"
    assert all(theme["origin"] == "deterministic" for theme in timed_out["themes"])

    unused_fake = FakeOllama(settings, [])
    disabled = asyncio.run(
        analyze_qualitative(
            _records(),
            settings=settings,
            ollama=unused_fake,
            use_ai=False,
            top_themes=3,
            language="en",
            include_excerpts=True,
        )
    )
    assert disabled["ai"]["status"] == "disabled_by_request"
    assert unused_fake.calls == []


def test_empty_qualitative_input_returns_clear_warning():
    settings = _settings(ollama_enabled=False)
    result = asyncio.run(
        analyze_qualitative(
            [],
            settings=settings,
            ollama=None,
            use_ai=True,
            top_themes=5,
            language="en",
            include_excerpts=True,
        )
    )
    assert result["summary"]["record_count"] == 0
    assert result["themes"] == []
    assert result["summary"]["sentiment_mean_score"] is None
    assert any("No approved qualitative records" in item for item in result["warnings"])

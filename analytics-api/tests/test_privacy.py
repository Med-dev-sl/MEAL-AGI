from __future__ import annotations

from app.privacy import filter_project_records, redact_text, sanitize_qualitative_records


def test_redact_text_removes_common_direct_identifiers():
    text, counts, truncated = redact_text(
        "Email jane.doe@example.org, call +1 555 123 4567, "
        "visit https://example.org/case and ping @jane_doe."
    )
    assert truncated is False
    assert "jane.doe@example.org" not in text
    assert "555 123 4567" not in text
    assert "https://example.org/case" not in text
    assert "@jane_doe" not in text
    assert "[redacted-email]" in text
    assert "[redacted-phone-or-id]" in text
    assert "[redacted-url]" in text
    assert "[redacted-handle]" in text
    assert counts["email"] == 1
    assert counts["url"] == 1
    assert counts["handle"] == 1
    assert counts["phone_or_id"] >= 1


def test_redact_text_truncates_and_preserves_short_years():
    text, _, truncated = redact_text("In 2024 the team met in Nairobi. " + "x" * 200, max_chars=50)
    assert truncated is True
    assert len(text) <= 50
    assert "2024" in text


def test_filter_project_records_is_scoped_and_counts_exclusions():
    records = [
        {"project_id": "p1", "value": 1},
        {"project_id": "p2", "value": 2},
        {"project_id": None, "value": 3},
        {"value": 4},
    ]
    included, excluded = filter_project_records(records, "p1")
    assert [item["value"] for item in included] == [1, 3, 4]
    assert excluded == 1


def test_sanitize_qualitative_records_filters_restricted_and_redacts():
    records = [
        {
            "id": "q1",
            "project_id": "p1",
            "source_type": "learning_review",
            "source_date": "2026-02-01",
            "text": "Water access improved. Contact jane@example.org for details.",
            "category": "WASH",
            "tags": ["access", "jane@example.org"],
        },
        {
            "id": "q2",
            "project_id": "p1",
            "source_type": "safeguarding",
            "text": "Restricted case narrative should never be analyzed.",
        },
        {
            "id": "q3",
            "project_id": "p1",
            "source_type": "feedback",
            "text": "Marked restricted.",
            "restricted": True,
        },
        {
            "id": "q4",
            "project_id": "p1",
            "source_type": "feedback",
            "text": "Marked confidential.",
            "confidential": True,
        },
        {
            "id": "q5",
            "project_id": "p2",
            "source_type": "feedback",
            "text": "Another project.",
        },
        {
            "id": "q6",
            "project_id": "p1",
            "source_type": "feedback",
            "text": "   ",
        },
        {
            "id": "q7",
            "project_id": "p1",
            "source_type": "feedback",
            "text": "A" * 300,
        },
        {
            "id": "q8",
            "project_id": "p1",
            "source_type": "feedback",
            "text": "Extra approved feedback over the limit.",
        },
    ]
    result = sanitize_qualitative_records(
        records,
        "p1",
        max_records=2,
        max_chars=100,
    )
    assert result["input_count"] == 8
    assert result["selected_count"] == 2
    assert result["excluded"] == {
        "other_project": 1,
        "restricted": 1,
        "confidential": 1,
        "restricted_source_type": 1,
        "empty_after_redaction": 1,
        "over_record_limit": 1,
    }
    assert result["truncated_records"] == 1
    selected = result["records"]
    assert selected[0]["id"] == "q1"
    assert selected[0]["project_id"] == "p1"
    assert selected[0]["date"] == "2026-02-01"
    assert "jane@example.org" not in selected[0]["text"]
    assert "[redacted-email]" in selected[0]["text"]
    assert "jane@example.org" not in " ".join(selected[0]["tags"])
    assert len(selected[1]["text"]) <= 100
    assert result["redactions"]["email"] >= 1

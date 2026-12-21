"""Privacy filtering and de-identification for analytics inputs.

Only approved, de-identified narrative summaries and structured aggregate
records should be supplied to this service. This module enforces defense in
depth: project scoping, restricted/confidential exclusions, pattern redaction
before any AI call, and hard record/text limits.
"""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Dict, Iterable, List, Tuple

_RESTRICTED_SOURCE_TYPES = {
    "restricted_feedback",
    "restricted",
    "safeguarding",
    "case_management",
    "authentication",
}

_URL_PATTERN = re.compile(r"(?:https?://|www\.)[^\s<>\"']+", re.IGNORECASE)
_EMAIL_PATTERN = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_HANDLE_PATTERN = re.compile(r"(?<!\w)@[A-Za-z0-9_]{2,}")
_PHONE_OR_ID_PATTERN = re.compile(r"\+?\d[\d\s().-]{7,}\d")


class _Redactor:
    def __init__(self) -> None:
        self.counts: Dict[str, int] = {
            "email": 0,
            "url": 0,
            "handle": 0,
            "phone_or_id": 0,
        }

    def _phone_replacement(self, match: re.Match[str]) -> str:
        raw = match.group(0)
        digits = re.sub(r"\D", "", raw)
        # Dates and short years are not phone numbers or long identifiers.
        if len(digits) < 9:
            return raw
        self.counts["phone_or_id"] += 1
        return "[redacted-phone-or-id]"

    def redact(self, value: Any) -> str:
        text = "" if value is None else str(value)
        text = _URL_PATTERN.sub(self._url_replacement, text)
        text = _EMAIL_PATTERN.sub(self._email_replacement, text)
        text = _HANDLE_PATTERN.sub(self._handle_replacement, text)
        text = _PHONE_OR_ID_PATTERN.sub(self._phone_replacement, text)
        # Remove non-printable control characters while preserving new lines.
        text = "".join(
            char for char in text if char in "\n\t" or ord(char) >= 32
        )
        text = re.sub(r"[ \t]+", " ", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
        return text.strip()

    def _url_replacement(self, match: re.Match[str]) -> str:
        self.counts["url"] += 1
        return "[redacted-url]"

    def _email_replacement(self, match: re.Match[str]) -> str:
        self.counts["email"] += 1
        return "[redacted-email]"

    def _handle_replacement(self, match: re.Match[str]) -> str:
        self.counts["handle"] += 1
        return "[redacted-handle]"


def redact_text(value: Any, *, max_chars: int = 4000) -> Tuple[str, Dict[str, int], bool]:
    redactor = _Redactor()
    text = redactor.redact(value)
    truncated = len(text) > max_chars
    if truncated:
        text = text[:max_chars].rstrip()
    return text, redactor.counts, truncated


def filter_project_records(
    records: Iterable[Dict[str, Any]],
    project_id: str,
) -> Tuple[List[Dict[str, Any]], int]:
    """Keep records for the request project and count excluded records."""
    included: List[Dict[str, Any]] = []
    excluded = 0
    for record in records:
        record_project = record.get("project_id")
        if record_project is not None and str(record_project) != project_id:
            excluded += 1
            continue
        included.append(record)
    return included, excluded


def _iso_date(value: Any) -> Any:
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    return value


def sanitize_qualitative_records(
    records: Iterable[Dict[str, Any]],
    project_id: str,
    *,
    max_records: int,
    max_chars: int,
) -> Dict[str, Any]:
    selected: List[Dict[str, Any]] = []
    excluded: Dict[str, int] = {
        "other_project": 0,
        "restricted": 0,
        "confidential": 0,
        "restricted_source_type": 0,
        "empty_after_redaction": 0,
        "over_record_limit": 0,
    }
    redactions: Dict[str, int] = {
        "email": 0,
        "url": 0,
        "handle": 0,
        "phone_or_id": 0,
    }
    truncated_records = 0

    for index, record in enumerate(records, start=1):
        record_project = record.get("project_id")
        if record_project is not None and str(record_project) != project_id:
            excluded["other_project"] += 1
            continue
        if record.get("restricted") is True:
            excluded["restricted"] += 1
            continue
        if record.get("confidential") is True:
            excluded["confidential"] += 1
            continue
        source_type = str(record.get("source_type") or "other").strip().lower()
        if source_type in _RESTRICTED_SOURCE_TYPES:
            excluded["restricted_source_type"] += 1
            continue
        if len(selected) >= max_records:
            excluded["over_record_limit"] += 1
            continue

        redactor = _Redactor()
        text = redactor.redact(record.get("text"))
        truncated = len(text) > max_chars
        if truncated:
            text = text[:max_chars].rstrip()
        if not text:
            excluded["empty_after_redaction"] += 1
            continue
        for key, count in redactor.counts.items():
            redactions[key] += count
        if truncated:
            truncated_records += 1

        category = record.get("category")
        if category is not None:
            category = _Redactor().redact(category)[:120] or None
        record_id = record.get("id")
        if not record_id:
            record_id = f"record_{index}"
        tags = []
        for tag in record.get("tags") or []:
            cleaned = _Redactor().redact(tag)[:60]
            if cleaned:
                tags.append(cleaned)

        selected.append(
            {
                "id": str(record_id),
                "project_id": project_id,
                "source_type": source_type[:60],
                "date": _iso_date(record.get("source_date")),
                "text": text,
                "category": category,
                "tags": tags[:10],
                "language": record.get("language"),
            }
        )

    return {
        "records": selected,
        "excluded": excluded,
        "redactions": redactions,
        "truncated_records": truncated_records,
        "input_count": sum(excluded.values()) + len(selected),
        "selected_count": len(selected),
    }


def merge_redaction_counts(*counts: Dict[str, int]) -> Dict[str, int]:
    merged: Dict[str, int] = {}
    for item in counts:
        for key, value in item.items():
            merged[key] = merged.get(key, 0) + int(value or 0)
    return merged

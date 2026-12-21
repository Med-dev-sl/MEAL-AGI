"""Environment-backed configuration for the analytics API.

The service fails closed: an API key is required and Ollama endpoint URLs are
validated before use. Secret values are never included in responses or logs.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping, Optional
from urllib.parse import urlparse

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[1] / ".env")

_TRUE_VALUES = {"1", "true", "yes", "on"}
_FALSE_VALUES = {"0", "false", "no", "off"}


class SettingsError(ValueError):
    """Raised when required configuration is missing or unsafe."""


def _read_bool(env: Mapping[str, str], key: str, default: bool) -> bool:
    raw = env.get(key)
    if raw is None or not str(raw).strip():
        return default
    value = str(raw).strip().lower()
    if value in _TRUE_VALUES:
        return True
    if value in _FALSE_VALUES:
        return False
    raise SettingsError(f"{key} must be true or false.")


def _read_int(env: Mapping[str, str], key: str, default: int, minimum: int, maximum: int) -> int:
    raw = env.get(key)
    if raw is None or not str(raw).strip():
        return default
    try:
        value = int(str(raw).strip())
    except ValueError as error:
        raise SettingsError(f"{key} must be an integer.") from error
    if value < minimum or value > maximum:
        raise SettingsError(f"{key} must be between {minimum} and {maximum}.")
    return value


def _read_float(
    env: Mapping[str, str],
    key: str,
    default: float,
    minimum: float,
    maximum: float,
) -> float:
    raw = env.get(key)
    if raw is None or not str(raw).strip():
        return default
    try:
        value = float(str(raw).strip())
    except ValueError as error:
        raise SettingsError(f"{key} must be a number.") from error
    if value < minimum or value > maximum:
        raise SettingsError(f"{key} must be between {minimum} and {maximum}.")
    return value


@dataclass(frozen=True)
class Settings:
    api_key: str
    db_path: str = "./data/analytics.db"
    ollama_enabled: bool = True
    ollama_base_url: str = "http://localhost:11434"
    ollama_model: str = "qwen2.5:0.5b"
    ollama_timeout_seconds: float = 60.0
    ollama_context_window: int = 8192
    ollama_output_tokens: int = 1024
    small_cell_threshold: int = 5
    max_qualitative_records: int = 200
    max_text_chars_per_record: int = 4000
    max_snapshots_per_project: int = 50
    enable_docs: bool = False

    def __post_init__(self) -> None:
        self._validate()

    def _validate(self) -> None:
        if not isinstance(self.api_key, str) or len(self.api_key.strip()) < 16:
            raise SettingsError(
                "ANALYTICS_API_KEY must contain at least 16 characters. "
                "Set it in the environment or .env before starting the service."
            )
        if self.api_key.strip() == "replace-with-at-least-16-random-characters":
            raise SettingsError(
                "ANALYTICS_API_KEY must be changed from the example placeholder value."
            )
        if not self.db_path or not self.db_path.strip():
            raise SettingsError("ANALYTICS_DB_PATH must not be empty.")
        parsed = urlparse(self.ollama_base_url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise SettingsError("OLLAMA_BASE_URL must be an http or https URL.")
        if parsed.username or parsed.password:
            raise SettingsError("OLLAMA_BASE_URL must not contain embedded credentials.")
        if not self.ollama_model.strip():
            raise SettingsError("OLLAMA_MODEL must not be empty.")
        if self.ollama_timeout_seconds < 1 or self.ollama_timeout_seconds > 600:
            raise SettingsError("OLLAMA_TIMEOUT_SECONDS must be between 1 and 600.")
        if self.ollama_context_window < 512 or self.ollama_context_window > 131072:
            raise SettingsError("OLLAMA_CONTEXT_WINDOW must be between 512 and 131072.")
        if self.ollama_output_tokens < 64 or self.ollama_output_tokens > 32768:
            raise SettingsError("OLLAMA_OUTPUT_TOKENS must be between 64 and 32768.")
        if self.small_cell_threshold < 2 or self.small_cell_threshold > 100:
            raise SettingsError("SMALL_CELL_THRESHOLD must be between 2 and 100.")
        if self.max_qualitative_records < 1 or self.max_qualitative_records > 1000:
            raise SettingsError("MAX_QUALITATIVE_RECORDS must be between 1 and 1000.")
        if self.max_text_chars_per_record < 100 or self.max_text_chars_per_record > 20000:
            raise SettingsError("MAX_TEXT_CHARS_PER_RECORD must be between 100 and 20000.")
        if self.max_snapshots_per_project < 1 or self.max_snapshots_per_project > 500:
            raise SettingsError("ANALYTICS_MAX_SNAPSHOTS_PER_PROJECT must be between 1 and 500.")

    @classmethod
    def from_env(
        cls,
        environ: Optional[Mapping[str, str]] = None,
        *,
        require_api_key: bool = True,
    ) -> "Settings":
        env = os.environ if environ is None else environ
        api_key = (env.get("ANALYTICS_API_KEY") or "").strip()
        if not require_api_key and len(api_key) < 16:
            api_key = "local-development-placeholder-key"

        return cls(
            api_key=api_key,
            db_path=(env.get("ANALYTICS_DB_PATH") or "./data/analytics.db").strip(),
            ollama_enabled=_read_bool(env, "OLLAMA_ENABLED", True),
            ollama_base_url=(
                env.get("OLLAMA_BASE_URL") or "http://localhost:11434"
            ).strip().rstrip("/"),
            ollama_model=(env.get("OLLAMA_MODEL") or "qwen2.5:0.5b").strip(),
            ollama_timeout_seconds=_read_float(
                env, "OLLAMA_TIMEOUT_SECONDS", 60.0, 1.0, 600.0
            ),
            ollama_context_window=_read_int(
                env, "OLLAMA_CONTEXT_WINDOW", 8192, 512, 131072
            ),
            ollama_output_tokens=_read_int(
                env, "OLLAMA_OUTPUT_TOKENS", 1024, 64, 32768
            ),
            small_cell_threshold=_read_int(env, "SMALL_CELL_THRESHOLD", 5, 2, 100),
            max_qualitative_records=_read_int(
                env, "MAX_QUALITATIVE_RECORDS", 200, 1, 1000
            ),
            max_text_chars_per_record=_read_int(
                env, "MAX_TEXT_CHARS_PER_RECORD", 4000, 100, 20000
            ),
            max_snapshots_per_project=_read_int(
                env, "ANALYTICS_MAX_SNAPSHOTS_PER_PROJECT", 50, 1, 500
            ),
            enable_docs=_read_bool(env, "ANALYTICS_ENABLE_DOCS", False),
        )

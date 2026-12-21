from __future__ import annotations

import pytest

from app.config import Settings, SettingsError


def test_settings_require_real_api_key_and_reject_example_placeholder():
    with pytest.raises(SettingsError):
        Settings(api_key="short")
    with pytest.raises(SettingsError):
        Settings(api_key="replace-with-at-least-16-random-characters")
    with pytest.raises(SettingsError):
        Settings(
            api_key="test-analytics-key-1234567890",
            ollama_base_url="http://user:pass@localhost:11434",
        )
    with pytest.raises(SettingsError):
        Settings(
            api_key="test-analytics-key-1234567890",
            ollama_base_url="file:///tmp/ollama",
        )


def test_settings_from_env_applies_bounds_and_defaults():
    settings = Settings.from_env(
        {
            "ANALYTICS_API_KEY": "env-analytics-key-1234567890",
            "ANALYTICS_DB_PATH": ":memory:",
            "OLLAMA_ENABLED": "false",
            "OLLAMA_MODEL": "qwen2.5:0.5b",
            "SMALL_CELL_THRESHOLD": "7",
            "ANALYTICS_ENABLE_DOCS": "true",
        }
    )
    assert settings.ollama_enabled is False
    assert settings.small_cell_threshold == 7
    assert settings.enable_docs is True
    assert settings.max_qualitative_records == 200

    with pytest.raises(SettingsError):
        Settings.from_env(
            {
                "ANALYTICS_API_KEY": "env-analytics-key-1234567890",
                "SMALL_CELL_THRESHOLD": "1",
            }
        )
    with pytest.raises(SettingsError):
        Settings.from_env(
            {
                "ANALYTICS_API_KEY": "env-analytics-key-1234567890",
                "OLLAMA_ENABLED": "maybe",
            }
        )

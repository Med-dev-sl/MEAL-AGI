"""Minimal async Ollama client.

Messages and model output are treated as untrusted data. The client never logs
prompt text or model output and returns bounded, safe error messages.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional

import httpx

from .config import Settings


class OllamaError(Exception):
    """Safe Ollama error with a machine-readable code."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class OllamaResult:
    content: str
    prompt_tokens: int = 0
    response_tokens: int = 0


class OllamaClient:
    def __init__(
        self,
        settings: Settings,
        *,
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ) -> None:
        self.settings = settings
        self._transport = transport

    @property
    def enabled(self) -> bool:
        return self.settings.ollama_enabled

    @property
    def model(self) -> str:
        return self.settings.ollama_model

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            timeout=httpx.Timeout(self.settings.ollama_timeout_seconds),
            transport=self._transport,
        )

    async def list_models(self) -> List[str]:
        if not self.enabled:
            return []
        url = f"{self.settings.ollama_base_url}/api/tags"
        try:
            async with self._client() as client:
                response = await client.get(url)
        except httpx.TimeoutException as error:
            raise OllamaError(
                "ollama_timeout", "Ollama did not respond before the timeout."
            ) from error
        except httpx.HTTPError as error:
            raise OllamaError(
                "ollama_unreachable", "Ollama could not be reached."
            ) from error
        if response.status_code != 200:
            raise OllamaError(
                "ollama_http_error",
                f"Ollama model-list request returned HTTP {response.status_code}.",
            )
        try:
            payload = response.json()
        except ValueError as error:
            raise OllamaError(
                "ollama_invalid_response", "Ollama returned an unreadable model list."
            ) from error
        models = payload.get("models") if isinstance(payload, dict) else None
        if not isinstance(models, list):
            raise OllamaError(
                "ollama_invalid_response", "Ollama returned an invalid model list."
            )
        names = []
        for item in models:
            if isinstance(item, dict) and isinstance(item.get("name"), str):
                names.append(item["name"])
        return sorted(set(names))

    async def chat_json(
        self,
        messages: List[Dict[str, str]],
        *,
        model: Optional[str] = None,
    ) -> OllamaResult:
        if not self.enabled:
            raise OllamaError("ollama_disabled", "Ollama is disabled for this service.")
        url = f"{self.settings.ollama_base_url}/api/chat"
        request_body: Dict[str, Any] = {
            "model": model or self.settings.ollama_model,
            "messages": messages,
            "stream": False,
            "format": "json",
            "options": {
                "temperature": 0.1,
                "num_ctx": self.settings.ollama_context_window,
                "num_predict": self.settings.ollama_output_tokens,
            },
        }
        try:
            async with self._client() as client:
                response = await client.post(url, json=request_body)
        except httpx.TimeoutException as error:
            raise OllamaError(
                "ollama_timeout", "Ollama did not respond before the timeout."
            ) from error
        except httpx.HTTPError as error:
            raise OllamaError(
                "ollama_unreachable", "Ollama could not be reached."
            ) from error
        if response.status_code != 200:
            raise OllamaError(
                "ollama_http_error",
                f"Ollama inference request returned HTTP {response.status_code}.",
            )
        try:
            payload = response.json()
        except ValueError as error:
            raise OllamaError(
                "ollama_invalid_response", "Ollama returned an unreadable inference response."
            ) from error
        message = payload.get("message") if isinstance(payload, dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str):
            raise OllamaError(
                "ollama_invalid_response", "Ollama returned an invalid inference response."
            )
        return OllamaResult(
            content=content,
            prompt_tokens=_safe_count(payload.get("prompt_eval_count")),
            response_tokens=_safe_count(payload.get("eval_count")),
        )


def _safe_count(value: Any) -> int:
    if isinstance(value, int) and value >= 0:
        return value
    return 0

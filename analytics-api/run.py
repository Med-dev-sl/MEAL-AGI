"""Local and container entry point for the analytics API."""

from __future__ import annotations

import os

import uvicorn

from app.main import create_app


def main() -> None:
    host = os.getenv("ANALYTICS_HOST", "0.0.0.0").strip() or "0.0.0.0"
    raw_port = os.getenv("ANALYTICS_PORT", "8100").strip()
    try:
        port = int(raw_port)
    except ValueError as error:
        raise SystemExit("ANALYTICS_PORT must be an integer.") from error
    if port < 1 or port > 65535:
        raise SystemExit("ANALYTICS_PORT must be between 1 and 65535.")
    log_level = os.getenv("ANALYTICS_LOG_LEVEL", "info").strip().lower() or "info"
    uvicorn.run(
        create_app(),
        host=host,
        port=port,
        log_level=log_level,
        # Avoid access-log entries containing organization/project ids and query strings.
        access_log=False,
        server_header=False,
    )


if __name__ == "__main__":
    main()

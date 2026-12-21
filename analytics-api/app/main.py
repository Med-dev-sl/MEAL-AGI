"""FastAPI application for the MEAL project analytics service.

All ``/v1`` routes require the internal ``X-API-Key`` (or bearer) credential.
The service is designed to run behind the main Node API; tenant access control,
provider/model approval, and organization opt-in are enforced by that caller.
"""

from __future__ import annotations

import hmac
from contextlib import asynccontextmanager
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Path, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse

from . import __version__
from .config import Settings
from .dashboard_html import render_dashboard_html
from .ollama import OllamaClient, OllamaError
from .schemas import AnalyzeRequest, QualitativeRequest, StatisticalRequest
from .service import analyze_project
from .storage import AnalysisStore

MAX_REQUEST_BYTES = 4 * 1024 * 1024
_DASHBOARD_CSP = (
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
    "base-uri 'none'; form-action 'none'"
)


class _BodyTooLarge(Exception):
    pass


class _BodyLimitMiddleware:
    def __init__(self, app: Any, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        headers = {key.lower(): value for key, value in (scope.get("headers") or [])}
        declared = headers.get(b"content-length")
        if declared is not None:
            try:
                if int(declared) > self.max_bytes:
                    await _send_json(
                        send, 413, {"detail": "Request body is too large."}
                    )
                    return
            except ValueError:
                pass

        received = 0

        async def limited_receive() -> Dict[str, Any]:
            nonlocal received
            message = await receive()
            if message.get("type") == "http.request":
                received += len(message.get("body") or b"")
                if received > self.max_bytes:
                    raise _BodyTooLarge()
            return message

        try:
            await self.app(scope, limited_receive, send)
        except _BodyTooLarge:
            await _send_json(send, 413, {"detail": "Request body is too large."})


async def _send_json(send: Any, status_code: int, payload: Dict[str, Any]) -> None:
    body = JSONResponse(status_code=status_code, content=payload).body
    await send(
        {
            "type": "http.response.start",
            "status": status_code,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode("ascii")),
                (b"x-content-type-options", b"nosniff"),
                (b"cache-control", b"no-store"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


def create_app(
    settings: Optional[Settings] = None,
    *,
    store: Optional[AnalysisStore] = None,
    ollama: Optional[OllamaClient] = None,
) -> FastAPI:
    resolved_settings = settings or Settings.from_env()
    owns_store = store is None
    resolved_store = store or AnalysisStore(resolved_settings.db_path)
    resolved_ollama = ollama or OllamaClient(resolved_settings)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        try:
            yield
        finally:
            if owns_store:
                resolved_store.close()

    docs_enabled = bool(resolved_settings.enable_docs)
    app = FastAPI(
        title="MEAL Project Analytics API",
        version=__version__,
        docs_url="/docs" if docs_enabled else None,
        redoc_url="/redoc" if docs_enabled else None,
        openapi_url="/openapi.json" if docs_enabled else None,
        lifespan=lifespan,
    )
    app.state.settings = resolved_settings
    app.state.store = resolved_store
    app.state.ollama = resolved_ollama
    app.add_middleware(_BodyLimitMiddleware, max_bytes=MAX_REQUEST_BYTES)

    @app.middleware("http")
    async def security_headers(request: Request, call_next: Any):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(_: Request, exc: RequestValidationError):
        # Never echo submitted values back in validation errors.
        errors = []
        for error in exc.errors():
            location = error.get("loc") or ()
            errors.append(
                {
                    "loc": [str(part) for part in location],
                    "msg": str(error.get("msg") or "Invalid value."),
                    "type": str(error.get("type") or "validation_error"),
                }
            )
        return JSONResponse(
            status_code=422,
            content={"detail": "Request validation failed.", "errors": errors},
        )

    @app.exception_handler(Exception)
    async def unhandled_error_handler(_: Request, __: Exception):
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal analysis error."},
        )

    def require_api_key(
        x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
        authorization: Optional[str] = Header(default=None),
    ) -> None:
        candidate = (x_api_key or "").strip()
        if not candidate and authorization:
            scheme, _, credentials = authorization.partition(" ")
            if scheme.lower() == "bearer":
                candidate = credentials.strip()
        if not candidate or not hmac.compare_digest(candidate, resolved_settings.api_key):
            raise HTTPException(
                status_code=401,
                detail="Invalid or missing API key.",
                headers={"WWW-Authenticate": "Bearer"},
            )

    @app.get("/health")
    async def health() -> Dict[str, Any]:
        return {
            "status": "ok",
            "service": "meal-analytics-api",
            "version": __version__,
            "ollama": {
                "enabled": bool(resolved_settings.ollama_enabled),
                "model": resolved_settings.ollama_model,
            },
        }

    router = APIRouter(prefix="/v1", dependencies=[Depends(require_api_key)])

    @router.get("/status")
    async def status() -> Dict[str, Any]:
        state = resolved_ollama
        ollama_status: Dict[str, Any] = {
            "enabled": bool(resolved_settings.ollama_enabled),
            "reachable": None,
            "model": resolved_settings.ollama_model,
            "model_available": None,
            "detail": None,
            "status": "disabled",
        }
        if resolved_settings.ollama_enabled:
            try:
                models = await state.list_models()
                ollama_status.update(
                    {
                        "reachable": True,
                        "model_available": resolved_settings.ollama_model in models,
                        "status": "ok"
                        if resolved_settings.ollama_model in models
                        else "model_missing",
                    }
                )
            except OllamaError as error:
                ollama_status.update(
                    {
                        "reachable": False,
                        "model_available": False,
                        "detail": error.message,
                        "status": "unavailable",
                    }
                )
        return {
            "service": {"name": "meal-analytics-api", "version": __version__},
            "ollama": ollama_status,
            "storage": {
                "project_scoped": True,
                "max_snapshots_per_project": resolved_settings.max_snapshots_per_project,
            },
        }

    @router.post("/analyze")
    async def analyze_full(request: Request, payload: AnalyzeRequest) -> Dict[str, Any]:
        return await analyze_project(
            payload,
            settings=resolved_settings,
            ollama=resolved_ollama,
            store=request.app.state.store,
            mode="full",
            persist=True,
        )

    @router.post("/analyze/statistical")
    async def analyze_statistical_only(
        request: Request, payload: StatisticalRequest
    ) -> Dict[str, Any]:
        return await analyze_project(
            payload,
            settings=resolved_settings,
            ollama=resolved_ollama,
            store=request.app.state.store,
            mode="statistical",
            persist=True,
        )

    @router.post("/analyze/qualitative")
    async def analyze_qualitative_only(
        request: Request, payload: QualitativeRequest
    ) -> Dict[str, Any]:
        return await analyze_project(
            payload,
            settings=resolved_settings,
            ollama=resolved_ollama,
            store=request.app.state.store,
            mode="qualitative",
            persist=True,
        )

    @router.post("/forecast")
    async def forecast(request: Request, payload: AnalyzeRequest) -> Dict[str, Any]:
        """Run full analysis with predictive/forecast and ML outputs."""
        return await analyze_project(
            payload,
            settings=resolved_settings,
            ollama=resolved_ollama,
            store=request.app.state.store,
            mode="full",
            persist=True,
        )

    @router.post("/analyze/html", response_class=HTMLResponse)
    async def analyze_html(request: Request, payload: AnalyzeRequest):
        result = await analyze_project(
            payload,
            settings=resolved_settings,
            ollama=resolved_ollama,
            store=request.app.state.store,
            mode="full",
            persist=False,
        )
        document = render_dashboard_html(
            result["dashboard"], language=payload.options.language
        )
        return HTMLResponse(
            content=document,
            headers={
                "Content-Disposition": 'inline; filename="project-analysis-dashboard.html"',
                "Content-Security-Policy": _DASHBOARD_CSP,
            },
        )

    @router.get("/projects/{project_id}/analyses")
    async def list_project_analyses(
        request: Request,
        project_id: str = Path(min_length=1, max_length=128),
        organization_id: str = Query(min_length=1, max_length=128),
        limit: int = Query(default=20, ge=1, le=100),
        offset: int = Query(default=0, ge=0, le=100000),
    ) -> Dict[str, Any]:
        analyses = request.app.state.store.list_analyses(
            organization_id,
            project_id,
            limit=limit,
            offset=offset,
        )
        return {
            "organization_id": organization_id,
            "project_id": project_id,
            "analyses": analyses,
            "count": len(analyses),
        }

    @router.get("/projects/{project_id}/analyses/{analysis_id}")
    async def get_project_analysis(
        request: Request,
        project_id: str = Path(min_length=1, max_length=128),
        analysis_id: str = Path(min_length=1, max_length=128),
        organization_id: str = Query(min_length=1, max_length=128),
    ) -> Dict[str, Any]:
        record = request.app.state.store.get_analysis(
            organization_id, project_id, analysis_id
        )
        if record is None:
            raise HTTPException(status_code=404, detail="Analysis snapshot was not found.")
        return record

    @router.get(
        "/projects/{project_id}/analyses/{analysis_id}/dashboard/html",
        response_class=HTMLResponse,
    )
    async def get_project_analysis_html(
        request: Request,
        project_id: str = Path(min_length=1, max_length=128),
        analysis_id: str = Path(min_length=1, max_length=128),
        organization_id: str = Query(min_length=1, max_length=128),
    ):
        record = request.app.state.store.get_analysis(
            organization_id, project_id, analysis_id
        )
        if record is None or not isinstance(record.get("result"), dict):
            raise HTTPException(status_code=404, detail="Analysis snapshot was not found.")
        stored_result = record["result"]
        dashboard = stored_result.get("dashboard")
        if not isinstance(dashboard, dict):
            raise HTTPException(
                status_code=404,
                detail="Dashboard was not found for this analysis snapshot.",
            )
        language = stored_result.get("language")
        document = render_dashboard_html(
            dashboard,
            language=language if isinstance(language, str) and language else "en",
        )
        return HTMLResponse(
            content=document,
            headers={
                "Content-Disposition": 'inline; filename="project-analysis-dashboard.html"',
                "Content-Security-Policy": _DASHBOARD_CSP,
            },
        )

    @router.delete("/projects/{project_id}/analyses/{analysis_id}")
    async def delete_project_analysis(
        request: Request,
        project_id: str = Path(min_length=1, max_length=128),
        analysis_id: str = Path(min_length=1, max_length=128),
        organization_id: str = Query(min_length=1, max_length=128),
    ) -> Dict[str, Any]:
        deleted = request.app.state.store.delete_analysis(
            organization_id, project_id, analysis_id
        )
        if not deleted:
            raise HTTPException(status_code=404, detail="Analysis snapshot was not found.")
        return {
            "deleted": True,
            "id": analysis_id,
            "project_id": project_id,
            "organization_id": organization_id,
        }

    @router.delete("/projects/{project_id}/analyses")
    async def delete_all_project_analyses(
        request: Request,
        project_id: str = Path(min_length=1, max_length=128),
        organization_id: str = Query(min_length=1, max_length=128),
    ) -> Dict[str, Any]:
        deleted_count = request.app.state.store.delete_project_analyses(
            organization_id, project_id
        )
        return {
            "deleted": True,
            "project_id": project_id,
            "organization_id": organization_id,
            "deleted_count": deleted_count,
        }

    app.include_router(router)
    return app

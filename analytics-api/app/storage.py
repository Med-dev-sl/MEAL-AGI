"""SQLite-backed project analysis memory.

Only derived, project-scoped analysis results are stored. Raw source records,
qualitative excerpts beyond dashboard-ready outputs, and secrets are not
persisted here. Every query is scoped by both organization and project.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional


class AnalysisStore:
    def __init__(self, path: str) -> None:
        self.path = path
        if path != ":memory:":
            resolved = Path(path).expanduser()
            resolved.parent.mkdir(parents=True, exist_ok=True)
            self.path = str(resolved)
        self._lock = threading.Lock()
        self._connection = sqlite3.connect(
            self.path,
            timeout=10,
            check_same_thread=False,
        )
        self._connection.row_factory = sqlite3.Row
        with self._lock:
            if self.path != ":memory:":
                try:
                    self._connection.execute("PRAGMA journal_mode=WAL")
                except sqlite3.DatabaseError:
                    pass
            self._connection.execute("PRAGMA foreign_keys=ON")
            self._connection.execute(
                """
                CREATE TABLE IF NOT EXISTS analyses (
                    id TEXT PRIMARY KEY,
                    organization_id TEXT NOT NULL,
                    project_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    project_name TEXT,
                    mode TEXT NOT NULL,
                    ai_used INTEGER NOT NULL DEFAULT 0,
                    summary_json TEXT NOT NULL,
                    result_json TEXT NOT NULL
                )
                """
            )
            self._connection.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_analyses_project_created
                ON analyses (organization_id, project_id, created_at DESC)
                """
            )
            self._connection.commit()

    def close(self) -> None:
        with self._lock:
            self._connection.close()

    @staticmethod
    def _json(value: Any) -> str:
        return json.dumps(
            value,
            ensure_ascii=False,
            separators=(",", ":"),
            allow_nan=False,
        )

    @staticmethod
    def _metadata(row: sqlite3.Row, *, include_result: bool = False) -> Dict[str, Any]:
        try:
            summary = json.loads(row["summary_json"])
        except (TypeError, ValueError):
            summary = {}
        item: Dict[str, Any] = {
            "id": row["id"],
            "organization_id": row["organization_id"],
            "project_id": row["project_id"],
            "created_at": row["created_at"],
            "project_name": row["project_name"],
            "mode": row["mode"],
            "ai_used": bool(row["ai_used"]),
            "summary": summary if isinstance(summary, dict) else {},
        }
        if include_result:
            try:
                item["result"] = json.loads(row["result_json"])
            except (TypeError, ValueError):
                item["result"] = None
        return item

    def save(self, result: Dict[str, Any], *, max_snapshots_per_project: int) -> Dict[str, Any]:
        analysis_id = str(result["analysis_id"])
        organization_id = str(result["organization_id"])
        project_id = str(result["project_id"])
        created_at = str(result["generated_at"])
        project_name = (result.get("project") or {}).get("name")
        mode = str(result.get("mode") or "full")
        ai_used = bool(result.get("ai_used"))
        summary = result.get("snapshot_summary") or {}
        summary_text = self._json(summary)
        result_text = self._json(result)

        with self._lock:
            try:
                self._connection.execute("BEGIN IMMEDIATE")
                self._connection.execute(
                    """
                    INSERT INTO analyses (
                        id, organization_id, project_id, created_at,
                        project_name, mode, ai_used, summary_json, result_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        analysis_id,
                        organization_id,
                        project_id,
                        created_at,
                        project_name,
                        mode,
                        1 if ai_used else 0,
                        summary_text,
                        result_text,
                    ),
                )
                self._connection.execute(
                    """
                    DELETE FROM analyses
                    WHERE organization_id = ? AND project_id = ?
                      AND id NOT IN (
                          SELECT id FROM analyses
                          WHERE organization_id = ? AND project_id = ?
                          ORDER BY created_at DESC, rowid DESC
                          LIMIT ?
                      )
                    """,
                    (
                        organization_id,
                        project_id,
                        organization_id,
                        project_id,
                        max_snapshots_per_project,
                    ),
                )
                self._connection.commit()
            except Exception:
                self._connection.rollback()
                raise

        return {
            "id": analysis_id,
            "organization_id": organization_id,
            "project_id": project_id,
            "created_at": created_at,
            "project_name": project_name,
            "mode": mode,
            "ai_used": ai_used,
            "summary": summary,
        }

    def list_analyses(
        self,
        organization_id: str,
        project_id: str,
        *,
        limit: int = 20,
        offset: int = 0,
    ) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._connection.execute(
                """
                SELECT id, organization_id, project_id, created_at,
                       project_name, mode, ai_used, summary_json, result_json
                FROM analyses
                WHERE organization_id = ? AND project_id = ?
                ORDER BY created_at DESC, rowid DESC
                LIMIT ? OFFSET ?
                """,
                (organization_id, project_id, limit, offset),
            ).fetchall()
        return [self._metadata(row) for row in rows]

    def get_analysis(
        self,
        organization_id: str,
        project_id: str,
        analysis_id: str,
    ) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._connection.execute(
                """
                SELECT id, organization_id, project_id, created_at,
                       project_name, mode, ai_used, summary_json, result_json
                FROM analyses
                WHERE organization_id = ? AND project_id = ? AND id = ?
                """,
                (organization_id, project_id, analysis_id),
            ).fetchone()
        if row is None:
            return None
        return self._metadata(row, include_result=True)

    def get_recent_results(
        self,
        organization_id: str,
        project_id: str,
        *,
        limit: int = 10,
    ) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._connection.execute(
                """
                SELECT result_json
                FROM analyses
                WHERE organization_id = ? AND project_id = ?
                ORDER BY created_at DESC, rowid DESC
                LIMIT ?
                """,
                (organization_id, project_id, limit),
            ).fetchall()
        results: List[Dict[str, Any]] = []
        for row in rows:
            try:
                parsed = json.loads(row["result_json"])
            except (TypeError, ValueError):
                continue
            if isinstance(parsed, dict):
                results.append(parsed)
        return results

    def delete_analysis(
        self,
        organization_id: str,
        project_id: str,
        analysis_id: str,
    ) -> bool:
        with self._lock:
            cursor = self._connection.execute(
                """
                DELETE FROM analyses
                WHERE organization_id = ? AND project_id = ? AND id = ?
                """,
                (organization_id, project_id, analysis_id),
            )
            self._connection.commit()
            return cursor.rowcount > 0

    def delete_project_analyses(self, organization_id: str, project_id: str) -> int:
        with self._lock:
            cursor = self._connection.execute(
                """
                DELETE FROM analyses
                WHERE organization_id = ? AND project_id = ?
                """,
                (organization_id, project_id),
            )
            self._connection.commit()
            return int(cursor.rowcount or 0)

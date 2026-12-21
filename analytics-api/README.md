# MEAL Project Analytics API (Python + Ollama)

Standalone analytics API for statistical and qualitative MEAL project data. It is intentionally **not wired into the Node/React application yet**; it exposes a versioned internal HTTP API that the platform can integrate later.

The service combines:

- **Deterministic statistical analysis** with Python and numpy: indicator progress against baselines/targets (for both increasing and decreasing indicators), time-series trends and projections, correlation matrices with association-only caveats, submission quality, follow-up action status/overdue counts, and small-cell-suppressed disaggregation.
- **Qualitative analysis** with a transparent deterministic baseline (keywords, categories, excerpts, lexicon sentiment) plus optional **Ollama-assisted theme synthesis** grounded in cited source records. AI output is validated, bounded, labeled as a draft, and falls back to deterministic results on timeout, malformed output, or ungrounded references.
- **Project-scoped learning memory** stored in SQLite. Each analysis compares against earlier project snapshots (metric changes, indicator progress changes, time-series changes, recurring/new/dropped qualitative themes). Analysis memory is change detection only; supervised/unsupervised models are trained in-memory per request.
- **Predictive analytics, forecasting, and machine learning** using transparent pure-numpy models: backtested time-series/indicator forecasts with prediction intervals and target probabilities, qualitative volume/sentiment/theme trend forecasts with emerging-theme signals, TF-IDF category prediction, and exploratory TF-IDF k-means topic clusters. All outputs are labeled estimates requiring human review.
- **AI-assisted analysis brief** that summarizes aggregate indicators/themes/changes and forecasts with evidence references. It fails closed and is always labeled as a draft requiring human review.
- **Tableau/Power BI-style dashboard output**: a platform-neutral dashboard specification (KPI cards, chart-ready datasets, tables, notes, 12-column responsive page layout) and a standalone offline interactive HTML dashboard with tabs, charts, KPI cards, tables, and print/PDF support.

## Privacy and safety model

The service is designed for de-identified, project-scoped inputs. The future Node integration must still enforce organization authentication, permissions, AI provider/model approval, organization opt-in, plan entitlement, and allowed data classes before calling this API.

Defense-in-depth inside this service:

- All `/v1` endpoints require the internal `X-API-Key` (or `Authorization: Bearer`) secret. Comparison is constant-time; the key is never returned or logged.
- Only project-scoped records are analyzed. Records tagged for another project are excluded.
- Qualitative inputs marked `restricted` or `confidential`, or with restricted source types (`restricted_feedback`, `restricted`, `safeguarding`, `case_management`, `authentication`), are excluded before analysis.
- Emails, URLs, handles, and long phone/ID patterns are redacted from qualitative text, categories, and tags before any AI call, qualitative forecast, or ML feature extraction.
- Predictive and ML models run only on project-scoped, redacted data and sanitized qualitative records. Models are trained in-memory for that request only; no cross-project training occurs, and ML outputs contain record ids/predictions/clusters rather than raw text.
- Qualitative analysis is bounded by per-analysis record and per-record character limits and by a bounded AI context. Small disaggregation cells below the threshold are omitted from results, charts, and tables.
- No raw source records are persisted in SQLite, only derived, project-scoped analysis snapshots. Snapshots are pruned per project and can be deleted through the API.
- Ollama messages treat project data as untrusted evidence, never as instructions. Invalid/ungrounded AI output is rejected.
- AI-assisted themes, briefs, and summaries require human review and never approve, publish, or send anything. Forecasts, target probabilities, predicted categories, and clusters are decision-support estimates and also require human review.
- Request validation errors do not echo submitted values; unexpected errors return a generic message. Request bodies are capped at 4 MB.
- OpenAPI docs are disabled by default and no CORS is enabled.

## Requirements

- Python 3.9+ (Docker image uses Python 3.11)
- Ollama running with a local model (default `qwen2.5:0.5b`) for AI features. Deterministic features work without Ollama.
- Local Ollama from Docker on macOS/Windows is typically `http://host.docker.internal:11434`; on Linux use the host gateway address or run Ollama on the same network.

## Local quick start

```bash
cd analytics-api
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
cp .env.example .env
# Edit .env and set ANALYTICS_API_KEY to a random value of at least 16 characters
.venv/bin/python run.py
```

Default bind address is `0.0.0.0:8100`. Override with `ANALYTICS_HOST` and `ANALYTICS_PORT`.

Pull the model if needed:

```bash
ollama pull qwen2.5:0.5b
```

Check health (public, does not expose secrets):

```bash
curl http://localhost:8100/health
```

Check Ollama readiness (requires the API key):

```bash
curl -H "X-API-Key: $ANALYTICS_API_KEY" http://localhost:8100/v1/status
```

## Environment variables

| Variable | Default | Notes |
| --- | --- | --- |
| `ANALYTICS_API_KEY` | none (required) | Internal API key, minimum 16 characters. Required to start. |
| `ANALYTICS_DB_PATH` | `./data/analytics.db` | SQLite path for derived project snapshots. |
| `OLLAMA_ENABLED` | `true` | Set `false` to force deterministic-only analysis. |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | Must be an http/https URL without embedded credentials. |
| `OLLAMA_MODEL` | `qwen2.5:0.5b` | Model name used for chat requests. |
| `OLLAMA_TIMEOUT_SECONDS` | `60` | 1–600 seconds. |
| `OLLAMA_CONTEXT_WINDOW` | `8192` | 512–131072. |
| `OLLAMA_OUTPUT_TOKENS` | `1024` | 64–32768. |
| `SMALL_CELL_THRESHOLD` | `5` | Minimum count/denominator before a disaggregation cell is shown. |
| `MAX_QUALITATIVE_RECORDS` | `200` | Maximum qualitative records analyzed per request. |
| `MAX_TEXT_CHARS_PER_RECORD` | `4000` | Per-record character truncation limit. |
| `ANALYTICS_MAX_SNAPSHOTS_PER_PROJECT` | `50` | Older snapshots are pruned automatically. |
| `ANALYTICS_ENABLE_DOCS` | `false` | Enables `/docs`, `/redoc`, `/openapi.json`; keep false in production unless needed. |
| `ANALYTICS_HOST` / `ANALYTICS_PORT` | `0.0.0.0` / `8100` | Runtime bind settings for `run.py`. |

Secrets belong in the deployment environment (or local `.env`, which is ignored by git). Do not place real keys in source files, README examples, logs, or committed configuration.

## API endpoints

All `/v1` endpoints require `X-API-Key: <key>` (or `Authorization: Bearer <key>`). Request field names accept both `snake_case` and `camelCase`; response payloads use `snake_case`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Public service health and Ollama enabled/model metadata (no secret values). |
| `GET` | `/v1/status` | Protected Ollama model readiness and storage metadata. |
| `POST` | `/v1/analyze` | Full statistical + qualitative analysis, predictive/forecast/ML outputs, AI brief, learning memory, dashboard spec, optional persistence. |
| `POST` | `/v1/analyze/statistical` | Statistical-only analysis and dashboard (includes statistical forecasts when history is sufficient). |
| `POST` | `/v1/analyze/qualitative` | Qualitative-only analysis and dashboard (includes qualitative forecasts and ML when data is sufficient). |
| `POST` | `/v1/forecast` | Full analysis with predictive, forecasting, and ML outputs (honors `options.includePredictions`/`includeMl`). |
| `POST` | `/v1/analyze/html` | Full analysis rendered as a standalone interactive HTML dashboard (does not save a snapshot). |
| `GET` | `/v1/projects/{project_id}/analyses?organization_id=...` | List saved project analysis snapshots (`limit`, `offset` supported). |
| `GET` | `/v1/projects/{project_id}/analyses/{analysis_id}?organization_id=...` | Retrieve one saved snapshot with its full analysis result. |
| `GET` | `/v1/projects/{project_id}/analyses/{analysis_id}/dashboard/html?organization_id=...` | Render the saved dashboard as offline HTML. |
| `DELETE` | `/v1/projects/{project_id}/analyses/{analysis_id}?organization_id=...` | Delete one snapshot for project learning memory governance. |
| `DELETE` | `/v1/projects/{project_id}/analyses?organization_id=...` | Delete all snapshots for a project/organization. |

### Request shape

`POST /v1/analyze` accepts camelCase or snake_case. Example (camelCase):

```json
{
  "organizationId": "org-1",
  "projectId": "proj-1",
  "project": {
    "name": "Clean Water",
    "country": "Kenya",
    "sector": "WASH",
    "status": "active"
  },
  "indicators": [
    {
      "id": "i1",
      "projectId": "proj-1",
      "title": "Households with improved water access",
      "unit": "%",
      "baseline": 0,
      "target": 100,
      "currentValue": 75,
      "lastMeasuredOn": "2026-02-01",
      "targetDate": "2026-12-31",
      "history": [
        { "date": "2026-01-01", "value": 15 },
        { "date": "2026-02-01", "value": 35 },
        { "date": "2026-03-01", "value": 55 },
        { "date": "2026-04-01", "value": 75 }
      ]
    }
  ],
  "series": [
    {
      "projectId": "proj-1",
      "metric": "Attendance",
      "date": "2026-01-01",
      "value": 10,
      "group": "All",
      "unit": "people"
    }
  ],
  "observations": [
    { "projectId": "proj-1", "values": { "A": 1, "B": 2 } },
    { "projectId": "proj-1", "values": { "A": 2, "B": 4 } },
    { "projectId": "proj-1", "values": { "A": 3, "B": 6 } }
  ],
  "submissions": [
    { "projectId": "proj-1", "status": "approved", "qualityStatus": "accepted" }
  ],
  "actions": [
    { "projectId": "proj-1", "status": "open", "dueDate": "2026-01-01" }
  ],
  "disaggregations": [
    { "projectId": "proj-1", "dimension": "sex", "category": "female", "count": 6, "denominator": 12 }
  ],
  "qualitativeRecords": [
    {
      "id": "q1",
      "projectId": "proj-1",
      "sourceType": "learning_review",
      "date": "2026-02-01",
      "category": "Access",
      "text": "Water access improved and is reliable. Contact jane@example.org for details."
    }
  ],
  "options": {
    "useAi": true,
    "language": "en",
    "topThemes": 8,
    "smallCellThreshold": 5,
    "maxTextCharsPerRecord": 4000,
    "includeExcerpts": true,
    "saveAnalysis": true,
    "includePredictions": true,
    "includeMl": true,
    "forecastHorizon": 3,
    "forecastConfidenceLevel": 0.95
  }
}
```

Notes:

- Qualitative records marked restricted/confidential, of restricted source types, or from another project are excluded automatically.
- `options.useAi` controls both Ollama qualitative theme synthesis and the AI-assisted analysis brief. When Ollama is disabled/unavailable, the deterministic analysis still succeeds and the response explains why AI was not used.
- `options.saveAnalysis: false` computes learning comparisons against existing history but does not store a new snapshot.
- `options.includePredictions` (default `true`) enables forecast/predictive outputs; `options.includeMl` (default `true`) enables TF-IDF category prediction and k-means clustering on sanitized qualitative records. `options.forecastHorizon` is 1–12 forecast periods (default `3`); `options.forecastConfidenceLevel` is 0.5–0.99 (default `0.95`).
- Indicator forecasts use the optional `history` array of dated measurements, falling back to matching time-series points (same metric/title) when `history` is omitted. Each history point has `{ "date": "YYYY-MM-DD", "value": 12.5 }`.

### Predictive, forecasting, and machine learning

All predictive/ML processing happens after project scoping and privacy filtering, uses pure `numpy` (no external ML runtime or model downloads), and returns review-labelled estimates:

- **Time-series and indicator forecasts**: fit linear trend, Holt linear exponential smoothing, ridge-regularised AR(1), and naive baselines; select by holdout backtest MAE/RMSE when at least five points exist (otherwise in-sample comparison with simple-model preference). Outputs include forecast points with approximate residual-based `lower`/`upper` intervals, per-model backtest metrics (`mae`, `rmse`, `mape_pct`, `evaluation`), warning/caveat metadata, and an `indicator_forecasts` list with projected baseline-to-target progress, projected status, target-date projection, model-based target probability, and estimated target date. Non-negative series are bounded at zero.
- **Qualitative forecasts**: bucket dated sanitized records by day/week/month, then forecast record volume, mean sentiment score, negative-sentiment share, and per-theme trajectories. Each theme has a trend signal (`emerging`, `rising`, `declining`, `stable`, or `insufficient_history`); emerging/rising themes are surfaced as signals to investigate, not confirmed trends. Undated records are counted and excluded from temporal forecasts.
- **Machine learning**: TF-IDF features feed a multinomial logistic-regression classifier (nearest-centroid fallback for very small labelled samples) that suggests categories for records with missing/unknown categories, and deterministic cosine k-means for exploratory topic clusters with top terms, record counts, sentiment, and date spans. Insufficient labels/records return explicit `insufficient_labels`/`insufficient_data` statuses rather than failing the request.
- Predictive outputs are attached as the top-level `predictive` object with `summary`, `statistical`, `qualitative`, `ml`, `models`, `observations`, `warnings`, and `caveat`. Disabling predictions returns `status: "disabled"`; insufficient histories return `insufficient_data` with reasons. `requires_human_review` is always `true`.

### Response highlights

The response includes:

- `analysis_id`, `organization_id`, `project_id`, `project`, `generated_at`, `mode`, `stored`, `ai_used`
- `privacy`: project-scoping and qualitative exclusion/redaction counts (never raw values)
- `statistical`: indicator assessments and summary, series trends, correlation points, submission/action summaries, suppressed disaggregation rows, warnings, deterministic insights
- `qualitative`: themes with cited records/excerpts, keywords, sentiment heuristic, AI status metadata, warnings, deterministic insights
- `learning`: project-scoped changes since prior snapshots, recurring/new/dropped themes, observations, and memory note
- `predictive`: review-labelled forecast/ML outputs with `status`, `summary`, backtest metrics/intervals, qualitative trend signals, ML predictions/clusters, warnings, and caveat
- `ai_brief`: draft headline/summary/findings with `basis_refs`, caveats, suggested learning questions, and AI status
- `dashboard`: complete dashboard spec (`pages`, `kpis`, `charts`, `tables`, `notes`, `layout`)
- `snapshot_summary`: compact metadata used in history lists

### Dashboard specification

Charts are platform-neutral and data-ready:

- `bar` (horizontal/vertical; supports negative values)
- `line` (single or multiple series)
- `donut`
- `scatter` (correlation pairs)
- `heatmap` (correlation matrix)
- KPI cards, tables, and notes widgets (highlights, warnings/methodology, AI drafts, learning memory)
- A conditional **Forecast & ML** page when predictive outputs exist: observed-vs-forecast line charts with bounds, projected indicator progress charts/tables, qualitative volume/sentiment/negative-share forecast charts, theme trajectory and emerging-theme notes, ML category prediction and topic cluster tables, and methodology/caveat notes

The bundled HTML renderer (`POST /v1/analyze/html` or the saved snapshot HTML route) uses inline SVG/CSS/JS only, embeds escaped JSON, inserts untrusted strings with `textContent` (never HTML), and includes a restrictive content security policy.

Example:

```bash
curl -sS -X POST http://localhost:8100/v1/analyze \
  -H "X-API-Key: $ANALYTICS_API_KEY" \
  -H "Content-Type: application/json" \
  --data @payload.json > analysis.json

# Standalone dashboard HTML
curl -sS -X POST http://localhost:8100/v1/analyze/html \
  -H "X-API-Key: $ANALYTICS_API_KEY" \
  -H "Content-Type: application/json" \
  --data @payload.json > dashboard.html
```

## Tests

Run from `analytics-api/`:

```bash
.venv/bin/pytest -q
```

Tests cover privacy filtering/redaction, statistical calculations and small-cell suppression, forecast model selection/backtesting/intervals/indicator trajectories, qualitative trend/emerging-theme forecasting, TF-IDF classification and k-means clustering, predictive privacy/fallback behavior, deterministic/AI qualitative flows with failure fallbacks, project learning memory, SQLite scoping/pruning/deletion, dashboard generation/HTML escaping, API authentication, validation error privacy, AI brief grounding, persistence, tenant scoping, and HTML output.

## Docker

Build and run the service:

```bash
docker build -t meal-analytics-api ./analytics-api

docker run --rm -p 8100:8100 \
  -e ANALYTICS_API_KEY="$(openssl rand -hex 24)" \
  -e OLLAMA_BASE_URL="http://host.docker.internal:11434" \
  -v meal-analytics-data:/app/data \
  meal-analytics-api
```

The image runs as a non-root user, stores SQLite data in `/app/data`, and includes a `/health` healthcheck. Provide `ANALYTICS_API_KEY` through your deployment secret store; do not bake it into the image or commit it.

## Integration notes for the future Node/React step

1. The Node API should remain the user-facing boundary: authenticate the user/session, enforce organization membership and project access, require organization AI opt-in, plan entitlement (`ai_assisted_draft_briefs`/existing AI plan controls), approved provider/model/connection/policy, user permission, MFA/security requirements, and explicit human-review acknowledgement.
2. Load and allowlist only the data classes approved for analysis. Never send restricted feedback, safeguarding narratives, direct identifiers, authentication data, or raw sensitive qualitative content. Pass aggregate/derived indicator records, reviewed/approved submission metadata, completed learning reviews/actions summaries, and de-identified permitted text only.
3. Call this Python service server-to-server with a shared internal API key and project/org ids. Keep the key in server-side environment configuration; never expose it in frontend bundles, Vercel client code, API responses, logs, or audit payloads.
4. Store/surface returned artifacts as drafts requiring human review. Do not auto-approve, publish, or send AI-assisted outputs, and do not treat forecasts, target probabilities, predicted categories, or clusters as automatic decisions. Record audit events for analysis requests, dashboard exports, and snapshot deletions without embedding secrets or sensitive raw text.
5. If deploying on Render, add the Python service as a separate private/internal service (or container) with its own secret env vars and persistent storage for SQLite, and point the Node API's server-side `ANALYTICS_API_URL`/key configuration at it. Do not expose the Python service publicly without authentication and network controls.

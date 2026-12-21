"""Request and response-friendly schemas for the project analytics API.

Request models accept both snake_case and camelCase field names so a future Node
integration can pass workspace records directly after field allowlisting.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field


def to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class APIModel(BaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        alias_generator=to_camel,
        extra="ignore",
        str_strip_whitespace=True,
    )


class ProjectContext(APIModel):
    name: Optional[str] = Field(default=None, max_length=200)
    country: Optional[str] = Field(default=None, max_length=120)
    sector: Optional[str] = Field(default=None, max_length=120)
    status: Optional[str] = Field(default=None, max_length=60)
    start_date: Optional[date] = None
    end_date: Optional[date] = None


class IndicatorHistoryPoint(APIModel):
    date: date
    value: float


class IndicatorRecord(APIModel):
    id: Optional[str] = Field(default=None, max_length=128)
    project_id: Optional[str] = Field(default=None, max_length=128)
    title: str = Field(min_length=1, max_length=200)
    unit: Optional[str] = Field(default=None, max_length=60)
    baseline: Optional[float] = None
    target: Optional[float] = None
    current_value: Optional[float] = None
    last_measured_on: Optional[date] = None
    target_date: Optional[date] = None
    frequency: Optional[str] = Field(default=None, max_length=60)
    status: Optional[str] = Field(default=None, max_length=60)
    history: List[IndicatorHistoryPoint] = Field(default_factory=list, max_length=500)


class SeriesPoint(APIModel):
    project_id: Optional[str] = Field(default=None, max_length=128)
    metric: str = Field(min_length=1, max_length=160)
    date: date
    value: Optional[float] = None
    group: Optional[str] = Field(default=None, max_length=120)
    unit: Optional[str] = Field(default=None, max_length=60)
    label: Optional[str] = Field(default=None, max_length=120)


class ObservationRecord(APIModel):
    project_id: Optional[str] = Field(default=None, max_length=128)
    date: Optional[date] = None
    values: Dict[str, Optional[float]] = Field(default_factory=dict, max_length=100)


class SubmissionRecord(APIModel):
    id: Optional[str] = Field(default=None, max_length=128)
    project_id: Optional[str] = Field(default=None, max_length=128)
    status: Optional[str] = Field(default=None, max_length=60)
    quality_status: Optional[str] = Field(default=None, max_length=60)
    submitted_at: Optional[datetime] = None
    form_title: Optional[str] = Field(default=None, max_length=200)


class ActionRecord(APIModel):
    id: Optional[str] = Field(default=None, max_length=128)
    project_id: Optional[str] = Field(default=None, max_length=128)
    status: Optional[str] = Field(default=None, max_length=60)
    priority: Optional[str] = Field(default=None, max_length=60)
    due_date: Optional[date] = None


class DisaggregationCell(APIModel):
    project_id: Optional[str] = Field(default=None, max_length=128)
    dimension: str = Field(min_length=1, max_length=120)
    category: str = Field(min_length=1, max_length=120)
    count: int = Field(ge=0)
    denominator: Optional[int] = Field(default=None, ge=0)


class QualitativeRecord(APIModel):
    id: Optional[str] = Field(default=None, max_length=128)
    project_id: Optional[str] = Field(default=None, max_length=128)
    source_type: str = Field(default="other", max_length=60)
    source_date: Optional[date] = Field(default=None, alias="date")
    text: str = Field(default="", max_length=20000)
    category: Optional[str] = Field(default=None, max_length=120)
    tags: List[str] = Field(default_factory=list, max_length=50)
    restricted: bool = False
    confidential: bool = False
    language: Optional[str] = Field(default=None, max_length=16)

    model_config = ConfigDict(
        populate_by_name=True,
        alias_generator=to_camel,
        extra="ignore",
        str_strip_whitespace=True,
    )


class AnalyzeOptions(APIModel):
    use_ai: bool = True
    language: str = Field(default="en", max_length=16, pattern=r"^[A-Za-z0-9-]{2,16}$")
    top_themes: int = Field(default=8, ge=3, le=12)
    small_cell_threshold: Optional[int] = Field(default=None, ge=2, le=100)
    max_text_chars_per_record: Optional[int] = Field(default=None, ge=100, le=20000)
    include_excerpts: bool = True
    save_analysis: bool = True
    include_predictions: bool = True
    include_ml: bool = True
    forecast_horizon: int = Field(default=3, ge=1, le=12)
    forecast_confidence_level: float = Field(default=0.95, ge=0.5, le=0.99)


class StatisticalRequest(APIModel):
    organization_id: str = Field(min_length=1, max_length=128)
    project_id: str = Field(min_length=1, max_length=128)
    project: Optional[ProjectContext] = None
    indicators: List[IndicatorRecord] = Field(default_factory=list, max_length=500)
    series: List[SeriesPoint] = Field(default_factory=list, max_length=5000)
    observations: List[ObservationRecord] = Field(default_factory=list, max_length=2000)
    submissions: List[SubmissionRecord] = Field(default_factory=list, max_length=10000)
    actions: List[ActionRecord] = Field(default_factory=list, max_length=5000)
    disaggregations: List[DisaggregationCell] = Field(
        default_factory=list, max_length=5000
    )
    options: AnalyzeOptions = Field(default_factory=AnalyzeOptions)


class QualitativeRequest(APIModel):
    organization_id: str = Field(min_length=1, max_length=128)
    project_id: str = Field(min_length=1, max_length=128)
    project: Optional[ProjectContext] = None
    records: List[QualitativeRecord] = Field(default_factory=list, max_length=2000)
    options: AnalyzeOptions = Field(default_factory=AnalyzeOptions)


class AnalyzeRequest(StatisticalRequest):
    qualitative_records: List[QualitativeRecord] = Field(
        default_factory=list, max_length=2000
    )


class SourceRecord(APIModel):
    """Saved analysis metadata returned in history endpoints."""

    id: str
    organization_id: str
    project_id: str
    created_at: str
    project_name: Optional[str] = None
    ai_used: bool = False
    summary: Dict[str, Any] = Field(default_factory=dict)

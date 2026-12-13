"""Pydantic request/response models.

These mirror the TypeScript types the Cloudflare worker uses verbatim, so the JSON shapes line up
across the wire. Bounding boxes are ALWAYS normalized to 0..1 in [x, y, w, h] (top-left origin).
Timestamps (``ts``, ``firstTs``, ``lastTs``) are integer milliseconds into the media.
"""

from __future__ import annotations

from typing import List, Literal, Optional

from pydantic import BaseModel, Field

# --- shared sub-objects ------------------------------------------------------

BBox = List[float]  # [x, y, w, h], normalized 0..1, top-left origin


class Point2D(BaseModel):
    x: float
    y: float


EventKind = Literal["appear", "disappear", "move", "interaction", "caption"]


class TrackSample(BaseModel):
    ts: int  # ms into the media
    bbox: BBox = Field(..., description="[x, y, w, h] normalized 0..1")
    conf: float


class ObjectTrack(BaseModel):
    id: str
    sourceId: str
    label: str
    firstTs: int
    lastTs: int
    count: int
    samples: List[TrackSample] = Field(default_factory=list)
    embedding: List[float] = Field(
        default_factory=list, description="mean CLIP image embedding of crops"
    )


# --- unified-ontology perception graph (packages/domain/core perception.ts / graph.ts) -----
#
# PerceptionNode / PerceptionEdge mirror packages/domain/core/src/perception.ts. The runtime emits these
# dicts directly (it builds plain dicts for speed, see runtime.graph_for_frame), but we also model
# them here so the shape is documented + validatable. Both carry the unified-ontology `origin`
# (GraphOrigin — for perception always `{by:"producer", producer}`) and `modality` (GraphModality —
# "visual" for object nodes; "spatial"/"temporal"/"semantic" for the corresponding edge families).
#
# `origin`/`modality` are optional and free-shaped (dict / open string) so the worker's permissive
# acceptance (open relation-kind strings, optional origin/modality) round-trips unchanged.


class PerceptionNode(BaseModel):
    id: str
    sourceId: str
    producer: str
    kind: str  # object | action | scene-element | event (open string)
    ts: int
    label: str
    bbox: Optional[BBox] = None
    center: Optional[Point2D] = None
    conf: float
    trackId: Optional[str] = None
    patchUrl: Optional[str] = None
    embedding: List[float] = Field(default_factory=list)
    modality: Optional[str] = None  # GraphModality — "visual" for object detections
    origin: Optional[dict] = None  # GraphOrigin — {"by":"producer","producer":...}


class PerceptionEdge(BaseModel):
    id: str
    sourceId: str
    producer: str
    kind: str  # PERCEPTION_RELATION_KINDS (open string): spatial/compositional/temporal/semantic
    from_: str = Field(..., alias="from")
    to: str
    weight: float
    label: Optional[str] = None
    modality: Optional[str] = (
        None  # GraphModality — "spatial"|"temporal"|"semantic" by family
    )
    origin: Optional[dict] = None  # GraphOrigin — {"by":"producer","producer":...}

    model_config = {"populate_by_name": True}


class TemporalEvent(BaseModel):
    id: str
    sourceId: str
    ts: int
    kind: EventKind
    text: str = ""
    trackIds: List[str] = Field(default_factory=list)
    conf: float = 0.0
    embedding: List[float] = Field(default_factory=list)


# --- /index ------------------------------------------------------------------


class IndexRequest(BaseModel):
    sourceId: str
    mediaUrl: str
    fps: float = 2.0


class IndexResponse(BaseModel):
    tracks: List[ObjectTrack]
    events: List[TemporalEvent]
    durationMs: int


# --- /embed ------------------------------------------------------------------


class EmbedRequest(BaseModel):
    text: str


class EmbedResponse(BaseModel):
    embedding: List[float]


# --- /query ------------------------------------------------------------------


class QueryRequest(BaseModel):
    events: List[TemporalEvent]
    text: str
    topK: int = 10


class QueryHit(BaseModel):
    ts: int
    sourceId: str
    kind: EventKind
    text: str
    trackIds: List[str]
    conf: float


class QueryResponse(BaseModel):
    hits: List[QueryHit]


# --- /locate -----------------------------------------------------------------


class LocateResponse(BaseModel):
    found: bool
    ts: Optional[int] = None
    bbox: Optional[BBox] = None
    conf: Optional[float] = None


# --- /health -----------------------------------------------------------------


class HealthResponse(BaseModel):
    ok: bool
    model_loaded: bool


class ModelUnavailable(BaseModel):
    error: Literal["model_unavailable"] = "model_unavailable"
    detail: str

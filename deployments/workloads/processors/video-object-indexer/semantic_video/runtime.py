"""CommandAGI semantic-video service runtime — the STREAMING PROCESSOR mode.

This is the second face of the semantic-video service. The first (``semantic_video.app``) is a
stateless batch HTTP API the Cloudflare worker calls (``/index`` / ``/embed`` / ``/query`` /
``/locate``). This module turns the same perception pipeline into a live **platform stream
producer**: it SUBSCRIBES to one or more source camera/screen streams and PUBLISHES open-vocabulary
**object tracks** + **temporal events** back onto the data plane of its OWN service session, in
realtime, while also pushing a rolling index to the worker so historical query/locate keep working.

Mode selection lives in ``__main__``: this module is the entrypoint only when ``COMMANDAGI_INPUTS``
is set (the env the provisioner injects for a ``proc``/service container). When it's absent the
Dockerfile runs the HTTP app instead. See the module docstring of ``semantic_video`` and the README.

Runtime contract (modeled on the sibling ``scene-splat`` runtime and docs/SERVICES.md §3d/§3e):

  * **Publish** to our OWN session DO over a runtime WebSocket. Connect:
        {CONTROL_URL}{?|&}runtime=1&role=agent&token={COMMANDAGI_TOKEN}
    then send, in order:
        {"type": "status", "status": "live"}
        {"type": "channels", "channels": [
            {"channelId": "objects", "label": "Objects", "kind": "objects"},
            {"channelId": "events",  "label": "Events",  "kind": "events"},
            {"channelId": "scenegraph", "label": "Graph", "kind": "scenegraph"}]}
    and thereafter the data-plane messages (SERVICES.md §3a/§3e — `data` ServerMessage):
        {"type": "data", "channelId": "objects", "kind": "objects", "format": "objecttrack1",
         "url": <data: JSON url>, "at": <ms>, "origins": [...], "originArtifacts": [...]}
        {"type": "data", "channelId": "events",  "kind": "events",  "format": "temporalevent1",
         "url": <data: JSON url>, "at": <ms>}
        {"type": "data", "channelId": "scenegraph", "kind": "scenegraph", "format": "perceptiongraph1",
         "url": <data: JSON url>, "at": <ms>}
    SERVICES.md §3a fixes the wire variant as
        {t:"data", embodimentId, channelId, kind, url, at}
    i.e. a URL-pointer artifact — `data.url` is the ONLY payload field (packages/domain/core ServerMessage
    has no `inline`). Our payloads are small structured JSON (a handful of tracks / events), so
    rather than uploading a tiny blob to R2 we inline them in the url itself as a
    ``data:application/json;base64,…`` url (see ``_json_data_url``). This stays schema-valid while
    avoiding an R2 round-trip; the web viewers (`perceptionViewers.decodeInlineJson`) parse a
    ``data:`` JSON url synchronously and fall back to ``fetch`` for genuine R2 urls. Large artifacts
    (e.g. point clouds) should still be uploaded to R2 and shipped as an ``https`` url.

  * **Subscribe** to each source stream as an authenticated VIEWER (SERVICES.md §3d — reuse the
    existing broadcast, no DO-to-DO plumbing). Connect:
        {CONTROL_BASE}/rt/run/{sourceThreadId}?role=viewer&token={COMMANDAGI_SUBSCRIBE_TOKEN}
    and consume the source's frame messages:
        {t:"frame", embodimentId, channelId, ref, url, at} (core ServerMessage; SERVICES.md §3a)
    filtering to the subscribed (embodimentId, channelId). ``url`` is a scoped HTTP(S) artifact or
    a ``data:image/...;base64,`` frame; the same ref/time also rides the compact binary frame header.
    Missing identity or an oversized/unresolvable artifact is rejected. Every derived output repeats
    the public origin and carries its exact source artifact in the private ``originArtifacts`` sidecar;
    the receiving hub validates, caches briefly, and strips that sidecar before any text/event/viewer.

  * **Ingest** (best-effort, configurable): POST the rolling index AND the grounded graph to the
    worker so query/locate/graph work historically:
        POST {COMMANDAGI_INGEST_URL}/perception/ingest
        {"sourceId": <id>, "producer": "yolo-world", "tracks": [...], "events": [...],
         "nodes": [...], "edges": [...]}
    gated by ``COMMANDAGI_INGEST_URL`` (+ optional ``COMMANDAGI_INGEST_TOKEN`` bearer). Skipped
    entirely when no ingest URL is configured. ``nodes``/``edges`` are only included when the
    policy's ``persistGraph`` is on; node/edge ids are deduped (like the events dedup) so a given id
    is ingested at most once.

Policy-driven sampling + grounded graph emission (docs/PERCEPTION_GRAPH.md,
packages/domain/core/perception.ts ``PerceptionPolicy``):

  * **Policy** — loaded at startup from ``COMMANDAGI_POLICY`` (JSON; falls back to the documented
    defaults: hybrid 1s + 100px, maxFps 4, consistency + semantics + grounding + persistence on,
    producers ["yolo-world"], empty vocabulary). If ``COMMANDAGI_POLICY_URL`` is set the per-source
    loop best-effort GETs it periodically to refresh; failures keep the last good policy. The
    policy's ``vocabulary`` is passed straight to the open-vocab detector.

  * **Sampling** — replaces the fixed rate cap. Per source we decide, for each incoming frame,
    whether to actually run detect→track (see :meth:`SourceState.should_process`):
      - ``interval``: process when ``now - lastProcessed >= intervalMs``.
      - ``motion``: process when any currently-tracked object's bbox center has shifted more than
        ``motionPx`` PIXELS (native WxH) since its last sampled center (``bbox_center_shift_px``,
        mirroring core's ``bboxCenterShiftPx``); bootstraps with at least one sample.
      - ``hybrid``: process if EITHER the interval elapsed OR motion exceeded ``motionPx``.
      - ``maxFps`` is a hard ceiling — two frames are never processed closer than ``1000/maxFps`` ms
        apart, regardless of motion.

  * **Nodes/edges** — each processed frame emits one :class:`PerceptionNode` per detection
    (``kind:"object"``, deterministic id from ``(sourceId, trackId, ts)``). When
    ``consistencyTracking`` is on we add a directed ``temporal-consistency`` edge between consecutive
    sampled nodes of the SAME track id (weight = association confidence). When ``semanticIndexing``
    is on and CLIP is available we attach each node's appearance embedding and add bounded
    ``semantic-similarity`` edges (cosine > 0.85, top-3 per node). On TOP of those, every processed
    frame also derives **spatial + compositional** edges from bbox geometry alone (no model, so they
    are always available when there are ≥2 detections): ``spatially-near`` (symmetric proximity),
    ``left-of``/``right-of`` and ``above``/``below`` (directed, one canonical direction each, the
    inverse implied), ``larger-than`` (directed by area), ``contains`` (directed COMPOSITIONAL
    part/whole nesting), and ``co-occurs`` (symmetric same-frame co-presence — only for pairs not
    already linked by a stronger spatial edge, and capped per frame so a dense scene can't explode
    the edge count). See ``derive_spatial_edges`` for the synthex scene-graph predicate thresholds.
    Every node and edge is stamped with the unified-ontology ``origin``
    (``{"by":"producer","producer":"yolo-world"}``) and ``modality`` (nodes → ``"visual"``; spatial /
    compositional edges → ``"spatial"``, temporal-consistency → ``"temporal"``, semantic-similarity →
    ``"semantic"`` — graph.ts ``KNOWN_RELATIONS`` family/modality). When ``groundPatches`` is on we
    crop the bbox region, JPEG-encode it small, and set ``node.patchUrl`` to a ``data:`` URL. All of
    this is best-effort: a missing CLIP backend simply skips embeddings/similarity (spatial edges are
    unaffected), a failed encode leaves ``patchUrl`` unset — nothing is fabricated.

Honest degrade: every heavy import (torch / ultralytics / opencv / open_clip) is lazy. If the
detector or decoder is unavailable the runtime logs ``model_unavailable`` and publishes a
``status`` line saying so — it NEVER fabricates tracks, events, nodes, or edges. A bare ``import
semantic_video.runtime`` does not import torch.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import math
import os
import time
import urllib.parse
from dataclasses import dataclass, field
from typing import Awaitable, Callable, Dict, List, Optional, Tuple

# NOTE: keep this import list torch-free. websockets is a light pure-python dep; numpy is already a
# base dep of the service. The perception modules (detect/track/embed/events) all lazy-load their
# heavy backends, so importing them here does NOT pull in torch.
import numpy as np

# `async for ws in websockets.connect(...)` (below) is a RECONNECTING iterator: a handshake rejected
# with a 500/502/503/504 status is treated as transient and retried forever, and the library's own nod
# to operator visibility for that case is a single `INFO`-level log via
# `logging.getLogger("websockets.client")` — invisible on this container's default logging config
# (Python's last-resort handler only surfaces WARNING+), so a container stuck retrying a rejected
# handshake looked exactly as silent as the cloud simulation host's `unexpected-response` bug once did. (A rejected
# handshake with any OTHER status — the 401/403 class an auth/contract bug actually produces — is
# already FATAL and crashes this process with a traceback; this only closes the narrower "retries
# forever, says nothing" gap.) See
# docs/records/findings/2026-09-09-runtime-control-url-eight-hand-spellings-one-owner.md.
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

from commandagi_sample_sink import (
    ValidatedSample,
    backpressure_result,
    normalize_sample_sink_specs,
    refusal_result,
    success_result,
    validate_sample_request,
)

from commandagi_source_trigger import (
    SourceTriggerGate,
    apply_source_trigger_config,
    gate_data_message,
)

from . import detect, embed
from .events import derive_events
from .schemas import ObjectTrack, TemporalEvent, TrackSample
from .track import Tracker

# --- env (the provisioned service container's runtime contract) -------------

CONTROL_URL = os.environ.get("COMMANDAGI_CONTROL_URL", "")
TOKEN = os.environ.get("COMMANDAGI_TOKEN", "")
CONTROL_BASE = os.environ.get("COMMANDAGI_CONTROL_BASE", "")
SUBSCRIBE_TOKEN = os.environ.get("COMMANDAGI_SUBSCRIBE_TOKEN", "")
SERVICE = os.environ.get("COMMANDAGI_SERVICE", "semantic-video")
CONTAINER_ID = os.environ.get("COMMANDAGI_CONTAINER_ID", "")
EMBODIMENT_ID = os.environ.get("COMMANDAGI_EMBODIMENT_ID", "")

# Best-effort historical ingest (query/locate over the rolling index). Configurable; skipped if unset.
INGEST_URL = os.environ.get("COMMANDAGI_INGEST_URL", "")
INGEST_TOKEN = os.environ.get("COMMANDAGI_INGEST_TOKEN", "")

# The producer id this service stamps on its perception output (matches the README + worker side).
PRODUCER = "yolo-world"

# Unified-ontology provenance stamp (packages/domain/core graph.ts GraphOrigin): for perception, every node
# and edge is asserted by a producer model. Re-created once and reused (it's immutable).
ORIGIN: Dict[str, str] = {"by": "producer", "producer": PRODUCER}

# Per-edge-family modality (packages/domain/core graph.ts KNOWN_RELATIONS modality column). Object NODES are
# "visual" (appearance/pixels). EDGES carry the modality of their relation's family: spatial +
# compositional geometry → "spatial", the tracker thread → "temporal", embedding closeness →
# "semantic". Unknown kinds default to "spatial" (the per-frame geometric pass is all we add here).
_EDGE_MODALITY: Dict[str, str] = {
    "temporal-consistency": "temporal",
    "semantic-similarity": "semantic",
    "spatially-near": "spatial",
    "left-of": "spatial",
    "right-of": "spatial",
    "above": "spatial",
    "below": "spatial",
    "larger-than": "spatial",
    "contains": "spatial",  # compositional family; nesting derived from geometry here lives in spatial
    "co-occurs": "spatial",
}

# --- spatial-edge geometry thresholds (mirror synthex scene-graph.md predicate rules) -------
# Normalized bboxes are [x, y, w, h] in 0..1 (top-left origin); the image diagonal in that space is
# sqrt(2). All thresholds are pure geometry — no model — so spatial edges are always available when
# there are ≥2 detections, and never call into torch/CLIP.
_IMG_DIAG = math.sqrt(2.0)
_NEAR_FRAC = 0.15  # spatially-near: centroid distance < _NEAR_FRAC * diagonal
_AXIS_MARGIN = (
    0.05  # min centroid separation along an axis to assert left/right or above/below
)
_AXIS_DOMINANCE = (
    1.5  # |dx| must exceed _AXIS_DOMINANCE*|dy| (or vice-versa) for a clean axis call
)
_LARGER_RATIO = 1.3  # larger-than: area(a) > _LARGER_RATIO * area(b)
_CONTAIN_TOL = (
    0.01  # contains: b's edges inside a's, with this slack (normalized units)
)
_MAX_SPATIAL_DETS = (
    12  # cap: only the K most-confident detections enter the O(K^2) pairwise pass
)
_MAX_COOCCURS = (
    24  # bound on co-occurs edges emitted per frame (the weakest, most numerous kind)
)

# The private origin-artifact wire is deliberately bounded to the same single-item limit enforced by
# the AgentThread receiver. Scoped source sockets normally deliver a short artifact-proxy URL; the
# larger character cap also permits direct data: frames without creating a second transport contract.
_MAX_ORIGIN_ARTIFACT_URL_CHARS = 16 * 1024 * 1024
_MAX_SOURCE_ARTIFACT_BYTES = 16 * 1024 * 1024
_MAX_STRUCTURED_OUTPUT_BYTES = 60_000
_SAMPLE_SINK_ID = "perceive"
_SAMPLE_MAX_IN_FLIGHT = 4
_SAMPLE_RETRY_MS = 100
_SAMPLE_SINKS = normalize_sample_sink_specs(
    [
        {
            "sinkId": _SAMPLE_SINK_ID,
            "label": "Perception input",
            "accepts": [
                # Host frame messages currently record `frame` with no explicit format. The decoder
                # validates the actual bytes/MIME before inference; explicit private-origin evidence
                # uses `visual` plus its concrete MIME.
                {"artifactKind": "frame", "artifactFormat": None},
                {"artifactKind": "frame", "artifactFormat": "image/jpeg"},
                {"artifactKind": "frame", "artifactFormat": "image/png"},
                {"artifactKind": "frame", "artifactFormat": "image/webp"},
                {"artifactKind": "visual", "artifactFormat": "image/jpeg"},
                {"artifactKind": "visual", "artifactFormat": "image/png"},
                {"artifactKind": "visual", "artifactFormat": "image/webp"},
            ],
            "maxInFlight": _SAMPLE_MAX_IN_FLIGHT,
        }
    ]
)


def _centroid(b: Tuple[float, float, float, float]) -> Tuple[float, float]:
    return (b[0] + b[2] / 2.0, b[1] + b[3] / 2.0)


def _area(b: Tuple[float, float, float, float]) -> float:
    return max(0.0, b[2]) * max(0.0, b[3])


def _contains(
    a: Tuple[float, float, float, float], b: Tuple[float, float, float, float]
) -> bool:
    """True when bbox a strictly contains bbox b (b nested inside a, within _CONTAIN_TOL slack) AND
    a is genuinely the larger box — the part/whole nesting predicate. Equal/near-equal boxes (a==b)
    do NOT count as containment."""
    ax1, ay1, ax2, ay2 = a[0], a[1], a[0] + a[2], a[1] + a[3]
    bx1, by1, bx2, by2 = b[0], b[1], b[0] + b[2], b[1] + b[3]
    inside = (
        bx1 >= ax1 - _CONTAIN_TOL
        and by1 >= ay1 - _CONTAIN_TOL
        and bx2 <= ax2 + _CONTAIN_TOL
        and by2 <= ay2 + _CONTAIN_TOL
    )
    # Require a to be strictly bigger so identical boxes / mutual containment don't both fire.
    return inside and _area(a) > _area(b) * 1.05


def derive_spatial_edges(
    detections: List[dict],
    *,
    source_id: str,
    ts: int,
) -> List[dict]:
    """Per-frame SPATIAL + COMPOSITIONAL edges from bbox geometry alone — no model, bounded cost.

    ``detections`` is a list of ``{"node_id", "bbox" (normalized [x,y,w,h]), "conf"}`` for the nodes
    emitted at THIS frame. Mirrors the synthex scene-graph.md geometric predicate rules:

      • spatially-near (symmetric)  — centroid distance < _NEAR_FRAC * diagonal. Emitted once per
        unordered pair (canonical id orders the endpoints) so it dedupes.
      • left-of / right-of (directed) — when |dx| dominates |dy| (ratio > _AXIS_DOMINANCE) and
        |dx| > _AXIS_MARGIN: left-of(a,b) when a.cx < b.cx (the inverse right-of is implied).
      • above / below (directed)     — symmetric of the above on the y-axis: above(a,b) when a.cy<b.cy.
      • larger-than (directed)       — area(a) > _LARGER_RATIO * area(b) → larger-than(a,b).
      • contains (directed, COMPOSITIONAL) — bbox(a) strictly contains bbox(b) → contains(a,b).
      • co-occurs (symmetric)        — same-frame co-presence, but ONLY for pairs not already linked
        by a stronger spatial/compositional edge above, and capped at _MAX_COOCCURS (the nearest
        pairs first) so a dense frame doesn't explode the edge count.

    Bounded: if more than _MAX_SPATIAL_DETS detections, only the K most-confident enter the O(K^2)
    pass (logged via the returned ``_capped`` marker on the first edge is avoided — see the runtime
    caller, which logs the cap). Weight is a confidence-like 0..1 (min(conf_a, conf_b) for symmetric
    relations, or a geometric margin for the directed ones). All ids are deterministic so repeated
    frames dedupe exactly like the existing temporal/semantic edges.
    """
    dets = detections
    if len(dets) < 2:
        return []
    capped = False
    if len(dets) > _MAX_SPATIAL_DETS:
        dets = sorted(dets, key=lambda d: float(d.get("conf", 0.0)), reverse=True)[
            :_MAX_SPATIAL_DETS
        ]
        capped = True

    edges: List[dict] = []
    # Track pairs already linked by a "stronger" edge so co-occurs only fills genuine gaps.
    linked: set[Tuple[str, str]] = set()
    # Candidate co-occurs pairs with a proximity score, so the cap keeps the NEAREST pairs.
    cooccur_candidates: List[Tuple[float, str, str, float]] = []

    def _pair_key(x: str, y: str) -> Tuple[str, str]:
        return (x, y) if x <= y else (y, x)

    def _edge(kind: str, frm: str, to: str, weight: float) -> dict:
        return {
            "id": f"e:sp:{kind}:{frm}->{to}",
            "sourceId": source_id,
            "producer": PRODUCER,
            "kind": kind,
            "from": frm,
            "to": to,
            "weight": round(float(max(0.0, min(1.0, weight))), 4),
            "label": kind,
            "modality": _EDGE_MODALITY.get(kind, "spatial"),
            "origin": ORIGIN,
        }

    n = len(dets)
    for i in range(n):
        di = dets[i]
        bi = tuple(float(v) for v in di["bbox"])  # type: ignore[arg-type]
        ci = _centroid(bi)
        ai = _area(bi)
        confi = float(di.get("conf", 0.0))
        idi = str(di["node_id"])
        for j in range(i + 1, n):
            dj = dets[j]
            bj = tuple(float(v) for v in dj["bbox"])  # type: ignore[arg-type]
            cj = _centroid(bj)
            aj = _area(bj)
            confj = float(dj.get("conf", 0.0))
            idj = str(dj["node_id"])
            pair_conf = min(confi, confj) or 1.0
            dx = ci[0] - cj[0]
            dy = ci[1] - cj[1]
            dist = math.hypot(dx, dy)
            key = _pair_key(idi, idj)

            # contains (compositional, directed) — check both orientations.
            if _contains(bi, bj):
                edges.append(_edge("contains", idi, idj, pair_conf))
                linked.add(key)
            elif _contains(bj, bi):
                edges.append(_edge("contains", idj, idi, pair_conf))
                linked.add(key)

            # spatially-near (symmetric) — canonical (sorted) endpoints so it dedupes.
            if dist < _NEAR_FRAC * _IMG_DIAG:
                a_id, b_id = key
                # margin score: closer → higher weight (0..1), blended with detection confidence.
                near_w = (1.0 - dist / (_NEAR_FRAC * _IMG_DIAG)) * pair_conf
                edges.append(_edge("spatially-near", a_id, b_id, near_w))
                linked.add(key)

            # left-of / right-of and above / below (directed, one canonical direction each).
            adx, ady = abs(dx), abs(dy)
            if adx > _AXIS_MARGIN and adx > _AXIS_DOMINANCE * ady:
                margin = (
                    min(1.0, (adx - _AXIS_MARGIN) / (1.0 - _AXIS_MARGIN))
                    if adx > _AXIS_MARGIN
                    else 0.0
                )
                w = (0.5 + 0.5 * margin) * pair_conf
                if dx < 0:  # ci left of cj
                    edges.append(_edge("left-of", idi, idj, w))
                else:
                    edges.append(_edge("left-of", idj, idi, w))
                linked.add(key)
            elif ady > _AXIS_MARGIN and ady > _AXIS_DOMINANCE * adx:
                margin = (
                    min(1.0, (ady - _AXIS_MARGIN) / (1.0 - _AXIS_MARGIN))
                    if ady > _AXIS_MARGIN
                    else 0.0
                )
                w = (0.5 + 0.5 * margin) * pair_conf
                if dy < 0:  # ci above cj
                    edges.append(_edge("above", idi, idj, w))
                else:
                    edges.append(_edge("above", idj, idi, w))
                linked.add(key)

            # larger-than (directed) — independent of the positional relations above.
            if aj > 0 and ai > _LARGER_RATIO * aj:
                edges.append(_edge("larger-than", idi, idj, pair_conf))
            elif ai > 0 and aj > _LARGER_RATIO * ai:
                edges.append(_edge("larger-than", idj, idi, pair_conf))

            # co-occurs candidate (weakest): only if no stronger edge linked this pair yet.
            if key not in linked:
                cooccur_candidates.append((dist, key[0], key[1], pair_conf))

    # Bound co-occurs to the nearest _MAX_COOCCURS pairs so a dense frame can't explode edge count.
    cooccur_candidates.sort(key=lambda t: t[0])  # nearest first
    co_capped = len(cooccur_candidates) > _MAX_COOCCURS
    for _dist, a_id, b_id, pc in cooccur_candidates[:_MAX_COOCCURS]:
        edges.append(_edge("co-occurs", a_id, b_id, pc))

    if capped or co_capped:
        # Stamp a tiny diagnostic the caller can log (stripped before emit — not a real edge field).
        edges.append(
            {
                "__cap__": {
                    "dets": capped,
                    "cooccurs": co_capped,
                    "n_in": len(detections),
                }
            }
        )
    return edges


# Policy source (packages/domain/core PerceptionPolicy). COMMANDAGI_POLICY is the JSON injected at provision;
# COMMANDAGI_POLICY_URL, if set, is GET'd periodically to live-refresh the policy (best-effort).
POLICY_JSON = os.environ.get("COMMANDAGI_POLICY", "")
POLICY_URL = os.environ.get("COMMANDAGI_POLICY_URL", "")
POLICY_REFRESH_SEC = (
    15.0  # how often the per-source loop tries to refresh from COMMANDAGI_POLICY_URL
)


def canonical_stream_input(raw: object) -> dict:
    """Normalize one processor input at the external wire boundary.

    The platform contract is ``sourceThreadId`` + ``embodimentId`` + ``channelId``.
    """
    if not isinstance(raw, dict):
        raise ValueError("processor input must be an object")
    source_thread_id = raw.get("sourceThreadId")
    embodiment_id = raw.get("embodimentId")
    channel_id = raw.get("channelId")
    fields = {
        "sourceThreadId": source_thread_id,
        "embodimentId": embodiment_id,
        "channelId": channel_id,
    }
    for name, value in fields.items():
        if not isinstance(value, str) or not value:
            raise ValueError(f"processor input requires non-empty {name}")
    if isinstance(raw.get("intrinsics"), dict):
        fields["intrinsics"] = raw["intrinsics"]
    return fields


def parse_stream_inputs(raw: str) -> List[dict]:
    decoded = json.loads(raw or "[]")
    if not isinstance(decoded, list):
        raise ValueError("COMMANDAGI_INPUTS must be a JSON array")
    return [canonical_stream_input(item) for item in decoded]


INPUTS: List[dict] = parse_stream_inputs(os.environ.get("COMMANDAGI_INPUTS", "[]"))

# Cadence: publish the rolling tracks at most this often; events publish as they fire (deduped).
OBJECTS_PUBLISH_SEC = 1.0
INGEST_PUBLISH_SEC = (
    10.0  # push the rolling index to the worker less often than the live channel
)


# --- policy (PerceptionPolicy, packages/domain/core/perception.ts) -----------------


@dataclass
class SamplingPolicy:
    """PerceptionSamplingPolicy — when to sample a frame for perception."""

    mode: str = "hybrid"  # interval | motion | hybrid
    intervalMs: float = 1000.0
    motionPx: float = 100.0
    maxFps: float = 4.0


@dataclass
class Policy:
    """PerceptionPolicy — the full per-source perception configuration the agent attaches.

    Mirrors packages/domain/core/perception.ts ``PerceptionPolicy``; the documented defaults are the
    platform default (hybrid 1s + 100px, everything on, producers ["yolo-world"], empty vocabulary).
    """

    enabled: bool = True
    producers: List[str] = field(default_factory=lambda: ["yolo-world"])
    vocabulary: List[str] = field(default_factory=list)
    sampling: SamplingPolicy = field(default_factory=SamplingPolicy)
    consistencyTracking: bool = True
    semanticIndexing: bool = True
    groundPatches: bool = True
    persistGraph: bool = True

    @classmethod
    def from_obj(cls, obj: object) -> "Policy":
        """Parse a (possibly partial) policy dict into a Policy, falling back to defaults per-field.
        Tolerant: unknown keys ignored, bad types fall back, None/empty → documented defaults.
        """
        if not isinstance(obj, dict):
            return cls()
        p = cls()
        s = obj.get("sampling")
        if isinstance(s, dict):
            sp = SamplingPolicy()
            mode = s.get("mode")
            if mode in ("interval", "motion", "hybrid"):
                sp.mode = mode
            sp.intervalMs = _pos_num(s.get("intervalMs"), sp.intervalMs)
            sp.motionPx = _pos_num(s.get("motionPx"), sp.motionPx)
            sp.maxFps = _pos_num(s.get("maxFps"), sp.maxFps)
            p.sampling = sp
        if isinstance(obj.get("enabled"), bool):
            p.enabled = obj["enabled"]
        prods = obj.get("producers")
        if isinstance(prods, list) and prods:
            p.producers = [str(x) for x in prods]
        vocab = obj.get("vocabulary")
        if isinstance(vocab, list):
            p.vocabulary = [str(x) for x in vocab]
        for flag in (
            "consistencyTracking",
            "semanticIndexing",
            "groundPatches",
            "persistGraph",
        ):
            if isinstance(obj.get(flag), bool):
                setattr(p, flag, obj[flag])
        return p

    @classmethod
    def from_json(cls, raw: str) -> "Policy":
        if not raw:
            return cls()
        try:
            return cls.from_obj(json.loads(raw))
        except Exception:
            return cls()


def _pos_num(v: object, default: float) -> float:
    try:
        f = float(v)  # type: ignore[arg-type]
        return f if f > 0 else default
    except Exception:
        return default


def load_policy() -> Policy:
    """The startup policy: COMMANDAGI_POLICY JSON, or the documented defaults if unset/invalid."""
    return Policy.from_json(POLICY_JSON)


def fetch_policy(url: str) -> Optional[Policy]:
    """Best-effort GET of a policy URL (COMMANDAGI_POLICY_URL). Returns None on any failure so the
    caller keeps its last good policy. Uses urllib (no new dep)."""
    if not url:
        return None
    import urllib.request

    try:
        req = urllib.request.Request(url, method="GET")
        if INGEST_TOKEN:
            req.add_header("authorization", f"Bearer {INGEST_TOKEN}")
        raw = urllib.request.urlopen(req, timeout=8).read()
        return Policy.from_obj(json.loads(raw))
    except Exception:
        return None


# --- motion primitive (mirrors core bboxCenterShiftPx) ----------------------


def bbox_center_shift_px(
    a: Tuple[float, float, float, float],
    b: Tuple[float, float, float, float],
    frame_w: int,
    frame_h: int,
) -> float:
    """Euclidean displacement in PIXELS between two normalized-bbox centers given the frame size —
    the motion-trigger primitive, mirroring packages/domain/core/perception.ts ``bboxCenterShiftPx``.
    """
    ax = (a[0] + a[2] / 2.0) * frame_w
    ay = (a[1] + a[3] / 2.0) * frame_h
    bx = (b[0] + b[2] / 2.0) * frame_w
    by = (b[1] + b[3] / 2.0) * frame_h
    return math.hypot(ax - bx, ay - by)


def _has_inputs() -> bool:
    """True when this container was provisioned as a streaming processor (vs the HTTP app)."""
    return bool(os.environ.get("COMMANDAGI_INPUTS"))


def _input_id(i: int, inp: dict) -> str:
    return f"in{i}"


def _source_id(i: int, inp: dict) -> str:
    """Stable id for the (sub)source this input maps to, used as ObjectTrack/TemporalEvent.sourceId
    and as the historical-ingest sourceId. Include the complete address: two streams in one thread
    must never share tracker state merely because their first path segment is equal."""
    thread_id = inp.get("sourceThreadId")
    embodiment_id = inp.get("embodimentId")
    channel_id = inp.get("channelId")
    if thread_id and embodiment_id and channel_id:
        return f"{thread_id}/{embodiment_id}/{channel_id}"
    return f"{SERVICE}:{_input_id(i, inp)}"


# --- WS URL builders --------------------------------------------------------


def runtime_ws_url() -> str:
    base = CONTROL_URL.replace("https://", "wss://").replace("http://", "ws://")
    sep = "&" if "?" in base else "?"
    return f"{base}{sep}runtime=1&role=agent&token={TOKEN}"


def _origin_from_control_url() -> str:
    # CONTROL_URL is "<origin>/rt/run/<key>..."; strip back to the origin for the subscribe base.
    marker = "/rt/run/"
    idx = CONTROL_URL.find(marker)
    return CONTROL_URL[:idx] if idx > 0 else CONTROL_URL


# --- frame decode -----------------------------------------------------------


def _json_data_url(obj) -> str:
    """Encode a small JSON payload as a `data:application/json;base64,…` URL — the platform's
    ServerMessage `data` message carries a `url` (never an inline blob), and the perception viewers
    decode this synchronously. Used for the per-second objects/events arrays (small structured JSON).
    """
    raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    if len(raw) > _MAX_STRUCTURED_OUTPUT_BYTES:
        raise ValueError(
            "structured observation exceeds the source-trigger evaluation budget"
        )
    return "data:application/json;base64," + base64.b64encode(raw).decode("ascii")


@dataclass(frozen=True)
class SourceObservation:
    """One exact source artifact plus the causal address assigned by its source thread.

    ``artifact_url`` is intentionally kept outside every derived structured value. It crosses the
    processor's publish socket only in the private ``originArtifacts`` field, which the receiving hub
    validates and strips before broadcast, persistence, trigger projection, or model prompting.
    """

    blob: bytes
    origin: dict
    artifact_url: str
    artifact_kind: str
    artifact_format: Optional[str] = None


def _data_url_format(url: str) -> Optional[str]:
    if not url.startswith("data:"):
        return None
    media_type = url[5:].partition(",")[0].split(";", 1)[0].strip()
    return media_type[:256] if media_type else None


def _image_format_for_bytes(blob: bytes) -> Optional[str]:
    """Identify only the concrete image encodings this live sink declares."""
    if blob.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if blob.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(blob) >= 12 and blob.startswith(b"RIFF") and blob[8:12] == b"WEBP":
        return "image/webp"
    return None


def _normalized_http_origin(url: str) -> Optional[Tuple[str, str, int]]:
    """Return an exact HTTP(S) origin, rejecting credentials and malformed hosts."""
    try:
        parsed = urllib.parse.urlsplit(url)
        scheme = parsed.scheme.lower()
        if scheme not in {"http", "https"} or not parsed.hostname:
            return None
        if parsed.username is not None or parsed.password is not None:
            return None
        port = parsed.port or (443 if scheme == "https" else 80)
        return scheme, parsed.hostname.lower(), port
    except (TypeError, ValueError):
        return None


def _load_frame_url(
    url: str,
    allowed_http_origin: Optional[str] = None,
) -> Optional[Tuple[bytes, Optional[str]]]:
    """Resolve a bounded source artifact into bytes plus its reported media type.

    Entitled stream consumers receive scoped HTTPS artifact URLs from the AgentThread, while local
    and older sources can still provide data: URLs. Remote URLs must match the configured control/API
    origin exactly and redirects are refused, so an untrusted source cannot turn this processor into
    an SSRF relay. Any malformed or oversized artifact fails closed. This function is blocking for
    HTTPS and is therefore called through ``asyncio.to_thread``.
    """
    if not url or len(url) > _MAX_ORIGIN_ARTIFACT_URL_CHARS:
        return None
    if url.startswith("data:"):
        head, _, payload = url.partition(",")
        if not _:
            return None
        if ";base64" in head:
            try:
                blob = base64.b64decode(payload, validate=True)
            except Exception:
                return None
        else:
            try:
                blob = urllib.parse.unquote_to_bytes(payload)
            except Exception:
                return None
        if not blob or len(blob) > _MAX_SOURCE_ARTIFACT_BYTES:
            return None
        return blob, _data_url_format(url)
    requested_origin = _normalized_http_origin(url)
    allowed_origin = _normalized_http_origin(allowed_http_origin or "")
    if (
        requested_origin is None
        or allowed_origin is None
        or requested_origin != allowed_origin
    ):
        return None

    import urllib.request

    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    try:
        request = urllib.request.Request(url, method="GET")
        request.add_header("user-agent", "commandagi-semantic-video/1.0")
        opener = urllib.request.build_opener(_NoRedirect())
        with opener.open(request, timeout=8) as response:
            length = response.headers.get("content-length")
            if length is not None and int(length) > _MAX_SOURCE_ARTIFACT_BYTES:
                return None
            blob = response.read(_MAX_SOURCE_ARTIFACT_BYTES + 1)
            if not blob or len(blob) > _MAX_SOURCE_ARTIFACT_BYTES:
                return None
            media_type = response.headers.get_content_type()
            artifact_format = media_type[:256] if media_type else None
            return blob, artifact_format
    except Exception:
        return None


def _source_observation_identity(
    msg: object,
    *,
    embodiment_id: str,
    channel_id: str,
) -> Optional[Tuple[dict, str, str]]:
    """Validate the exact source/ref/sequence/time identity before downloading any bytes.

    No ref is synthesized here: only the source thread can name the canonical file-like observation
    that downstream origin-correlated sampling will re-open. Missing, ambiguous, or stale metadata is
    discarded rather than being rebound to the latest source frame.
    """
    if not isinstance(msg, dict) or msg.get("t") != "frame":
        return None
    source_embodiment_id = msg.get("embodimentId")
    if source_embodiment_id != embodiment_id or msg.get("channelId") != channel_id:
        return None
    ref = msg.get("ref")
    url = msg.get("url")
    at = msg.get("at")
    seq = msg.get("seq")
    if (
        not isinstance(ref, str)
        or ref != ref.strip()
        or not ref
        or len(ref) > 2_048
    ):
        return None
    if not isinstance(url, str) or not url or len(url) > _MAX_ORIGIN_ARTIFACT_URL_CHARS:
        return None
    if (
        isinstance(at, bool)
        or not isinstance(at, (int, float))
        or not math.isfinite(at)
    ):
        return None
    if int(at) != at:
        return None
    if at < 0:
        return None
    if (
        seq is None
        or isinstance(seq, bool)
        or not isinstance(seq, (int, float))
        or not math.isfinite(seq)
        or int(seq) != seq
        or int(seq) <= 0
        or int(seq) > 2**53 - 1
    ):
        return None
    origin = {
        "source": {"embodimentId": embodiment_id, "channelId": channel_id},
        "ref": ref,
        "seq": int(seq),
        "at": int(at),
    }
    return origin, url, "visual"


async def _source_observation_from_message(
    msg: object,
    *,
    embodiment_id: str,
    channel_id: str,
    allowed_http_origin: Optional[str] = None,
) -> Optional[SourceObservation]:
    identity = _source_observation_identity(
        msg,
        embodiment_id=embodiment_id,
        channel_id=channel_id,
    )
    if identity is None:
        return None
    origin, artifact_url, artifact_kind = identity
    loaded = await asyncio.to_thread(_load_frame_url, artifact_url, allowed_http_origin)
    if loaded is None:
        return None
    blob, artifact_format = loaded
    return SourceObservation(
        blob=blob,
        origin=origin,
        artifact_url=artifact_url,
        artifact_kind=artifact_kind,
        artifact_format=artifact_format,
    )


def _source_observation_from_binary(
    raw: object,
    *,
    embodiment_id: str,
    channel_id: str,
) -> Optional[SourceObservation]:
    """Decode the platform's bounded binary visual envelope without losing causal identity."""
    if not isinstance(raw, (bytes, bytearray, memoryview)):
        return None
    wire = bytes(raw)
    if len(wire) < 5 or wire[0:2] != b"\xca\x31":
        return None
    header_len = wire[2] | (wire[3] << 8)
    if header_len <= 0 or 4 + header_len >= len(wire):
        return None
    try:
        header = json.loads(wire[4 : 4 + header_len].decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(header, dict):
        return None
    # Expand the compact binary header to the same trusted identity validator as a JSON frame.
    identity = _source_observation_identity(
        {
            "t": "frame",
            "embodimentId": header.get("d"),
            "channelId": header.get("c"),
            "ref": header.get("r"),
            "seq": header.get("s"),
            "url": "binary:pending",
            "at": header.get("at"),
        },
        embodiment_id=embodiment_id,
        channel_id=channel_id,
    )
    if identity is None:
        return None
    origin, _, _ = identity
    blob = wire[4 + header_len :]
    if not blob or len(blob) > _MAX_SOURCE_ARTIFACT_BYTES:
        return None
    artifact_url = "data:image/jpeg;base64," + base64.b64encode(blob).decode("ascii")
    if len(artifact_url) > _MAX_ORIGIN_ARTIFACT_URL_CHARS:
        return None
    kind = header.get("k")
    artifact_kind = kind if isinstance(kind, str) and 0 < len(kind) <= 128 else "visual"
    return SourceObservation(
        blob=blob,
        origin=origin,
        artifact_url=artifact_url,
        artifact_kind=artifact_kind,
        artifact_format="image/jpeg",
    )


def _derived_data_message(
    *,
    channel_id: str,
    kind: str,
    format: str,
    value: object,
    source: SourceObservation,
    at: Optional[int] = None,
) -> Optional[dict]:
    """Build a derived observation with public provenance and private exact evidence.

    The compact JSON value is the only material available to structured triggers and the fast text
    path. The exact source artifact is carried beside it for bounded hub admission and is stripped
    before those consumers see the observation.
    """
    origin = source.origin
    artifact: dict = {
        "origin": origin,
        "url": source.artifact_url,
        "kind": source.artifact_kind,
    }
    if source.artifact_format:
        artifact["format"] = source.artifact_format
    try:
        url = _json_data_url(value)
    except (TypeError, ValueError):
        return None
    return {
        "type": "data",
        "channelId": channel_id,
        "kind": kind,
        "format": format,
        "url": url,
        "at": int(time.time() * 1000) if at is None else at,
        "origins": [origin],
        "originArtifacts": [artifact],
    }


def _decode_rgb(blob: bytes) -> Optional[np.ndarray]:
    """Decode image bytes to an RGB uint8 HxWx3 array. opencv is lazy; falls back to PIL."""
    try:
        import cv2

        arr = np.frombuffer(blob, dtype=np.uint8)
        bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if bgr is None:
            return None
        return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    except Exception:
        pass
    try:
        import io as _io

        from PIL import Image

        with Image.open(_io.BytesIO(blob)) as im:
            return np.asarray(im.convert("RGB"), dtype=np.uint8)
    except Exception:
        return None


def _to_small_gray(rgb: np.ndarray, longest: int = 64) -> Optional[np.ndarray]:
    """Downscale an RGB frame to a small (longest≈64px) grayscale uint8 array for the cheap
    frame-difference motion estimate. Pure-numpy (no opencv needed). None on failure."""
    try:
        h, w = rgb.shape[:2]
        if h == 0 or w == 0:
            return None
        # Luma, then nearest-neighbour subsample to the small grid (cheap, no interpolation dep).
        gray = (
            0.299 * rgb[:, :, 0].astype(np.float32)
            + 0.587 * rgb[:, :, 1].astype(np.float32)
            + 0.114 * rgb[:, :, 2].astype(np.float32)
        )
        scale = float(longest) / float(max(h, w))
        if scale < 1.0:
            new_w = max(1, int(round(w * scale)))
            new_h = max(1, int(round(h * scale)))
            ys = (np.linspace(0, h - 1, new_h)).astype(np.int64)
            xs = (np.linspace(0, w - 1, new_w)).astype(np.int64)
            gray = gray[ys][:, xs]
        return gray.astype(np.uint8)
    except Exception:
        return None


def _crop_rgb(rgb: np.ndarray, bbox: List[float]) -> Optional[np.ndarray]:
    """Crop the normalized [x, y, w, h] bbox region out of an RGB frame (numpy slice). None when the
    region is degenerate (too small / out of frame)."""
    h, w = rgb.shape[:2]
    x, y, bw, bh = bbox
    x1 = max(0, int(round(x * w)))
    y1 = max(0, int(round(y * h)))
    x2 = min(w, int(round((x + bw) * w)))
    y2 = min(h, int(round((y + bh) * h)))
    if x2 - x1 < 2 or y2 - y1 < 2:
        return None
    return rgb[y1:y2, x1:x2, :]


def _encode_jpeg_data_url(rgb_crop: np.ndarray, longest: int = 128) -> Optional[str]:
    """Downscale an RGB crop so its longest side is ~``longest`` px and JPEG-encode it as a
    ``data:image/jpeg;base64,…`` url — node grounding (PerceptionNode.patchUrl). opencv is lazy with
    a PIL fallback. None on any failure (best-effort; never fatal)."""
    h, w = rgb_crop.shape[:2]
    if h == 0 or w == 0:
        return None
    scale = float(longest) / float(max(h, w))
    new_w = max(1, int(round(w * scale))) if scale < 1.0 else w
    new_h = max(1, int(round(h * scale))) if scale < 1.0 else h
    try:
        import cv2

        small = (
            cv2.resize(rgb_crop, (new_w, new_h), interpolation=cv2.INTER_AREA)
            if (new_w, new_h) != (w, h)
            else rgb_crop
        )
        bgr = cv2.cvtColor(small, cv2.COLOR_RGB2BGR)
        ok, buf = cv2.imencode(".jpg", bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 70])
        if not ok:
            return None
        raw = buf.tobytes()
        return "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
    except Exception:
        pass
    try:
        import io as _io

        from PIL import Image

        im = Image.fromarray(rgb_crop.astype(np.uint8), mode="RGB")
        if (new_w, new_h) != (w, h):
            im = im.resize((new_w, new_h))
        out = _io.BytesIO()
        im.save(out, format="JPEG", quality=70)
        return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode(
            "ascii"
        )
    except Exception:
        return None


# --- viewer subscription (input) -------------------------------------------


class SourceSubscription:
    """Consume a source session's stream as an authenticated viewer (SERVICES.md §3d).

    Opens a viewer WebSocket to the source session DO using the scoped subscribe token, filters to
    the subscribed (embodimentId, channelId), resolves each bounded `frame.url`, and hands its bytes
    plus exact causal address to a callback. Auto-reconnects with backoff.
    """

    def __init__(
        self,
        *,
        control_base: str,
        source_thread_id: str,
        embodiment_id: str,
        channel_id: str,
        token: str,
        on_frame: Callable[[SourceObservation], Awaitable[None]],
    ) -> None:
        self.control_base = control_base.rstrip("/")
        self.source_thread_id = source_thread_id
        self.embodiment_id = embodiment_id
        self.channel_id = channel_id
        self.token = token
        self.on_frame = on_frame
        self.frames_seen = 0

    def ws_url(self) -> str:
        base = self.control_base.replace("https://", "wss://").replace(
            "http://", "ws://"
        )
        return f"{base}/rt/run/{self.source_thread_id}?role=viewer&token={self.token}"

    async def run(self) -> None:
        import websockets

        async for ws in websockets.connect(
            self.ws_url(),
            user_agent_header="commandagi-runtime/1.0",
            ping_interval=20,
            max_size=16 * 1024 * 1024,
        ):
            try:
                async for raw in ws:
                    binary_observation = _source_observation_from_binary(
                        raw,
                        embodiment_id=self.embodiment_id,
                        channel_id=self.channel_id,
                    )
                    if binary_observation is not None:
                        self.frames_seen += 1
                        await self.on_frame(binary_observation)
                        continue
                    if not isinstance(raw, str):
                        continue
                    try:
                        msg = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    observation = await _source_observation_from_message(
                        msg,
                        embodiment_id=self.embodiment_id,
                        channel_id=self.channel_id,
                        allowed_http_origin=self.control_base,
                    )
                    if observation is not None:
                        self.frames_seen += 1
                        await self.on_frame(observation)
            except websockets.ConnectionClosed:
                await asyncio.sleep(2)


# --- per-source rolling perception state ------------------------------------


class SourceState:
    """Rolling detect→track→embed→events state for ONE input source.

    Maintains a live :class:`Tracker`, a monotonic stream clock (frames carry no media timestamp, so
    we derive ms from wall-clock since the first frame), and de-dup bookkeeping so we only publish
    NEW temporal events as they fire.
    """

    def __init__(self, source_id: str, policy: Policy) -> None:
        self.source_id = source_id
        self.policy = policy
        self.tracker = Tracker()
        self._t0: Optional[float] = None
        self._published_event_ids: set[str] = set()
        self._lock = asyncio.Lock()
        self.frames = 0

        # ---- sampling decision state ----
        # Wall-clock (monotonic, ms) of the last frame we actually PROCESSED, and the stream ts we
        # stamped on it. The maxFps ceiling + interval are measured against these.
        self._last_processed_wall_ms: Optional[float] = None
        self._last_processed_ts: Optional[int] = None
        # A small grayscale copy of the last PROCESSED frame, for the cheap pre-detection motion
        # estimate (frame-difference). None until the first frame is processed.
        self._last_gray: Optional[np.ndarray] = None
        self._last_gray_wh: Tuple[int, int] = (
            0,
            0,
        )  # (native_w, native_h) of that frame

        # ---- grounded-graph state ----
        # Previous node id per track id, so consecutive samples of the same identity get a directed
        # temporal-consistency edge. Reset is implicit (a new track id starts a fresh thread).
        self._prev_node_id: Dict[str, str] = {}
        # Emitted (this run) node/edge ids we've already ingested — dedup like the events dedup.
        self._ingested_node_ids: set[str] = set()
        self._ingested_edge_ids: set[str] = set()
        # Semantic index: node id -> (embedding, label) for the most recent nodes, bounded, so
        # semantic-similarity edges can be drawn against prior nodes without unbounded growth.
        self._sem_index: List[Tuple[str, List[float], str]] = []
        # Graph nodes/edges produced this run but not yet POSTed to the ingest endpoint (persistGraph).
        # _on_frame computes the graph ONCE per processed frame and stashes it here; the ingest loop
        # drains it, so embeddings/patches are never recomputed.
        self._pending_nodes: List[dict] = []
        self._pending_edges: List[dict] = []
        # Exact source evidence for the latest frame that actually changed this rolling state. A
        # skipped input must not relabel old tracks as if they were derived from a newer frame.
        self.latest_observation: Optional[SourceObservation] = None

    def _now_ms(self) -> int:
        now = time.monotonic()
        if self._t0 is None:
            self._t0 = now
        return int(round((now - self._t0) * 1000.0))

    # ---- sampling ----

    def should_process(self, rgb: np.ndarray) -> bool:
        """Policy-driven gate: decide whether to actually run detect→track on this incoming frame.

        Replaces the old fixed rate cap. ``maxFps`` is a hard ceiling enforced first (two frames are
        never processed closer than 1000/maxFps ms apart). Then, by mode:
          • interval — process once ``intervalMs`` has elapsed since the last processed frame.
          • motion   — process when any currently-tracked object's bbox center has shifted more than
                       ``motionPx`` pixels (native WxH) since its last sampled center. Bootstraps:
                       with no tracks/centers yet, we always sample (need a first detection).
          • hybrid   — process if EITHER the interval elapsed OR motion exceeded ``motionPx``.
        """
        sp = self.policy.sampling
        now_wall = time.monotonic() * 1000.0

        # Hard maxFps ceiling — applies regardless of mode / motion.
        if sp.maxFps > 0 and self._last_processed_wall_ms is not None:
            min_gap = 1000.0 / sp.maxFps
            if now_wall - self._last_processed_wall_ms < min_gap:
                return False

        # First frame ever: always sample (we have nothing yet).
        if self._last_processed_wall_ms is None:
            return True

        interval_elapsed = (now_wall - self._last_processed_wall_ms) >= sp.intervalMs

        if sp.mode == "interval":
            return interval_elapsed

        moved = self._motion_exceeded(rgb, sp.motionPx)
        if sp.mode == "motion":
            # No prior processed frame to diff against yet → bootstrap with a sample.
            if self._last_gray is None:
                return True
            return moved

        # hybrid: interval heartbeat OR motion trigger.
        return interval_elapsed or moved

    def _motion_exceeded(self, rgb: np.ndarray, motion_px: float) -> bool:
        """Cheap pre-detection motion estimate (no detector, no optical flow): frame-difference the
        candidate frame against the last PROCESSED frame and ask whether anything moved more than
        ``motion_px`` PIXELS (native scale). We compute the centroid of the absolute-difference image
        and the size of the moved region; the centroid's displacement from the frame's last-known
        tracked-object centers (or, with no tracks yet, the magnitude of the moved region) maps the
        per-pixel change to the policy's ``motionPx`` threshold. Returns False when we have no prior
        frame to diff against (the caller bootstraps the first sample separately)."""
        prev_gray = self._last_gray
        if prev_gray is None:
            return False
        cur_gray = _to_small_gray(rgb)
        if cur_gray is None or cur_gray.shape != prev_gray.shape:
            return False
        gh, gw = cur_gray.shape[:2]
        nat_w, nat_h = self._last_gray_wh
        if gw == 0 or gh == 0 or nat_w == 0 or nat_h == 0:
            return False

        diff = np.abs(cur_gray.astype(np.int16) - prev_gray.astype(np.int16)).astype(
            np.float32
        )
        # Changed pixels (8-bit threshold ~24/255). The moved region's spatial extent, scaled back to
        # native pixels, is our cheap "how far did things move" proxy compared to motionPx.
        mask = diff > 24.0
        moved = int(mask.sum())
        if moved == 0:
            return False
        ys, xs = np.nonzero(mask)
        # Bounding span of the changed region in the small grid, scaled to native pixels.
        span_x = (xs.max() - xs.min()) * (nat_w / gw)
        span_y = (ys.max() - ys.min()) * (nat_h / gh)
        span_px = math.hypot(float(span_x), float(span_y))
        # Require a non-trivial fraction of pixels to have changed AND the changed region to span
        # more than motion_px — so sensor noise (a few flickering pixels) doesn't trip the trigger.
        frac = moved / float(gw * gh)
        return frac > 0.002 and span_px > motion_px

    def ingest_frame(self, rgb: np.ndarray) -> int:
        """Run detection for one frame and fold it into the rolling tracker, applying the policy's
        vocabulary. Records sampling state (last processed wall/ts + per-track centers). Returns the
        stream ts stamped on this frame. Detector-required; raises ModelUnavailableError if the
        backend is down (caller handles honest degrade)."""
        ts = self._now_ms()
        vocab = (
            self.policy.vocabulary or None
        )  # empty list → detector's broad default vocabulary
        detections = detect.detect(
            rgb, vocabulary=vocab
        )  # may raise ModelUnavailableError
        self.tracker.update(ts, rgb, detections)
        self.frames += 1

        # Record sampling baselines for the NEXT decision.
        self._last_processed_wall_ms = time.monotonic() * 1000.0
        self._last_processed_ts = ts
        # Stash a small grayscale copy of this processed frame for the next motion estimate.
        gray = _to_small_gray(rgb)
        if gray is not None:
            self._last_gray = gray
            self._last_gray_wh = (int(rgb.shape[1]), int(rgb.shape[0]))
        return ts

    def object_tracks(self) -> List[ObjectTrack]:
        """Snapshot the current tracks as ObjectTrack[] (best-effort CLIP embeddings)."""
        raw = self.tracker.tracks
        embeddings = self._embed_tracks(raw)
        out: List[ObjectTrack] = []
        for trk in raw:
            if not trk.samples:
                continue
            samples = [
                TrackSample(ts=s.ts, bbox=s.bbox, conf=s.conf) for s in trk.samples
            ]
            out.append(
                ObjectTrack(
                    id=trk.id,
                    sourceId=self.source_id,
                    label=trk.label,
                    firstTs=trk.samples[0].ts,
                    lastTs=trk.samples[-1].ts,
                    count=len(trk.samples),
                    samples=samples,
                    embedding=embeddings.get(trk.id, []),
                )
            )
        return out

    def derive_all_events(self) -> List[TemporalEvent]:
        raw = self.tracker.tracks
        return derive_events(
            self.source_id,
            raw,
            duration_ms=0,
            embed_texts=_batch_text_embedder(),
        )

    def new_events(self) -> List[TemporalEvent]:
        """Events derived since last call that we haven't published yet (deduped by id+ts+kind)."""
        fresh: List[TemporalEvent] = []
        for ev in self.derive_all_events():
            key = f"{ev.kind}:{ev.ts}:{','.join(ev.trackIds)}:{ev.text}"
            if key in self._published_event_ids:
                continue
            self._published_event_ids.add(key)
            fresh.append(ev)
        return fresh

    # ---- grounded graph (PerceptionNode / PerceptionEdge) ----

    @staticmethod
    def _node_id(source_id: str, track_id: str, ts: int) -> str:
        """Deterministic node id from (sourceId, trackId, ts) — re-deriving it for the same
        observation always yields the same id, which is what the dedup + edge wiring rely on.
        """
        return f"n:{source_id}:{track_id}:{ts}"

    def graph_for_frame(
        self, rgb: np.ndarray, ts: int
    ) -> Tuple[List[dict], List[dict]]:
        """Emit PerceptionNode[]/PerceptionEdge[] for the detections sampled AT this frame's ``ts``.

        One ``object`` node per track that has a sample at ``ts``; node id is deterministic from
        (sourceId, trackId, ts). Edges (policy-gated):
          • temporal-consistency — directed prevNode→curNode for the SAME track id across consecutive
            samples (``consistencyTracking``); weight = the sample's detector confidence (≤1.0).
          • semantic-similarity  — between this node and prior indexed nodes whose CLIP cosine > 0.85,
            capped at the top-3 per node (``semanticIndexing`` + CLIP available).
        Grounding (``groundPatches``): crop the bbox region, JPEG-encode small, set ``patchUrl``.
        Best-effort throughout — a missing embedding/encode is silently skipped, never fabricated.
        """
        nodes: List[dict] = []
        edges: List[dict] = []
        h, w = rgb.shape[:2]
        sem_on = self.policy.semanticIndexing and embed.unavailable_reason() is None
        # Collect this frame's nodes' (id, bbox, conf) for the pure-geometry spatial-edge pass below.
        spatial_dets: List[dict] = []

        for trk in self.tracker.tracks:
            if not trk.samples:
                continue
            last = trk.samples[-1]
            if last.ts != ts:
                continue  # only tracks observed in THIS sampled frame
            node_id = self._node_id(self.source_id, trk.id, ts)
            node: dict = {
                "id": node_id,
                "sourceId": self.source_id,
                "producer": PRODUCER,
                "kind": "object",
                "ts": ts,
                "label": trk.label,
                "bbox": [float(x) for x in last.bbox],
                "center": {
                    "x": float(last.bbox[0] + last.bbox[2] / 2.0),
                    "y": float(last.bbox[1] + last.bbox[3] / 2.0),
                },
                "conf": float(last.conf),
                # Unified-ontology stamping: object detections are appearance/pixels → "visual";
                # asserted by this producer model (graph.ts GraphOrigin).
                "modality": "visual",
                "origin": ORIGIN,
            }
            spatial_dets.append(
                {
                    "node_id": node_id,
                    "bbox": [float(x) for x in last.bbox],
                    "conf": float(last.conf),
                }
            )
            if self.policy.consistencyTracking:
                node["trackId"] = trk.id

            if self.policy.groundPatches:
                patch = self._patch_url(rgb, last.bbox)
                if patch:
                    node["patchUrl"] = patch

            emb: List[float] = []
            if sem_on:
                emb = self._embed_crop(rgb, last.bbox)
                if emb:
                    node["embedding"] = emb

            nodes.append(node)

            # temporal-consistency edge (directed prev → cur, same identity).
            if self.policy.consistencyTracking:
                prev_id = self._prev_node_id.get(trk.id)
                if prev_id and prev_id != node_id:
                    edge_id = f"e:tc:{prev_id}->{node_id}"
                    edges.append(
                        {
                            "id": edge_id,
                            "sourceId": self.source_id,
                            "producer": PRODUCER,
                            "kind": "temporal-consistency",
                            "from": prev_id,
                            "to": node_id,
                            "weight": float(last.conf) if last.conf else 1.0,
                            "modality": _EDGE_MODALITY["temporal-consistency"],
                            "origin": ORIGIN,
                        }
                    )
                self._prev_node_id[trk.id] = node_id

            # semantic-similarity edges (bounded: top-3 over cosine > 0.85 against prior nodes).
            if sem_on and emb:
                edges.extend(self._semantic_edges(node_id, emb))
                self._sem_index.append((node_id, emb, trk.label))
                if len(self._sem_index) > 256:
                    self._sem_index = self._sem_index[-256:]

        # Per-frame SPATIAL + COMPOSITIONAL edges from bbox geometry (pure geometry, no model — always
        # available when there are ≥2 detections, never touches torch/CLIP). Bounded internally.
        spatial = derive_spatial_edges(spatial_dets, source_id=self.source_id, ts=ts)
        for e in spatial:
            cap = e.get("__cap__")
            if cap is not None:
                # The geometry pass capped detections and/or co-occurs this frame — log, don't emit.
                print(
                    f"[spatial-edges] capped frame ts={ts} source={self.source_id} "
                    f"n_in={cap['n_in']} dets_capped={cap['dets']} cooccurs_capped={cap['cooccurs']}",
                    flush=True,
                )
                continue
            edges.append(e)

        return nodes, edges

    def _semantic_edges(
        self, node_id: str, emb: List[float], *, top_k: int = 3, thresh: float = 0.85
    ) -> List[dict]:
        scored: List[Tuple[float, str]] = []
        for other_id, other_emb, _label in self._sem_index:
            if other_id == node_id:
                continue
            sim = embed.cosine(emb, other_emb)
            if sim > thresh:
                scored.append((sim, other_id))
        scored.sort(reverse=True)
        out: List[dict] = []
        for sim, other_id in scored[:top_k]:
            out.append(
                {
                    "id": f"e:ss:{node_id}~{other_id}",
                    "sourceId": self.source_id,
                    "producer": PRODUCER,
                    "kind": "semantic-similarity",
                    "from": node_id,
                    "to": other_id,
                    "weight": float(sim),
                    "modality": _EDGE_MODALITY["semantic-similarity"],
                    "origin": ORIGIN,
                }
            )
        return out

    def _embed_crop(self, rgb: np.ndarray, bbox: List[float]) -> List[float]:
        """Best-effort CLIP appearance embedding of the bbox crop; [] if unavailable/empty."""
        crop = _crop_rgb(rgb, bbox)
        if crop is None:
            return []
        try:
            return embed.mean_embedding(embed.embed_images([crop]))
        except Exception:
            return []

    @staticmethod
    def _patch_url(
        rgb: np.ndarray, bbox: List[float], longest: int = 128
    ) -> Optional[str]:
        """Crop the bbox region and JPEG-encode it small as a data: URL. None on any failure
        (best-effort grounding — never fatal)."""
        crop = _crop_rgb(rgb, bbox)
        if crop is None:
            return None
        return _encode_jpeg_data_url(crop, longest)

    def emit_graph(self, rgb: np.ndarray, ts: int) -> Tuple[List[dict], List[dict]]:
        """Compute this frame's grounded graph ONCE (deduped by node/edge id, mirroring the events
        dedup), stash the fresh items in the pending buffer for the persistGraph ingest loop to
        drain, and return them for the live data-plane publish. Called exactly once per processed
        frame so embeddings/patches/semantic edges aren't recomputed."""
        nodes, edges = self.graph_for_frame(rgb, ts)
        fresh_nodes = [n for n in nodes if n["id"] not in self._ingested_node_ids]
        fresh_edges = [e for e in edges if e["id"] not in self._ingested_edge_ids]
        for n in fresh_nodes:
            self._ingested_node_ids.add(n["id"])
        for e in fresh_edges:
            self._ingested_edge_ids.add(e["id"])
        if self.policy.persistGraph:
            self._pending_nodes.extend(fresh_nodes)
            self._pending_edges.extend(fresh_edges)
        return fresh_nodes, fresh_edges

    def drain_pending_graph(self) -> Tuple[List[dict], List[dict]]:
        """Take and clear the buffered (not-yet-POSTed) graph nodes/edges for one ingest POST."""
        nodes, self._pending_nodes = self._pending_nodes, []
        edges, self._pending_edges = self._pending_edges, []
        return nodes, edges

    @staticmethod
    def _embed_tracks(raw) -> Dict[str, List[float]]:
        if embed.unavailable_reason() is not None:
            return {}
        out: Dict[str, List[float]] = {}
        for trk in raw:
            try:
                out[trk.id] = embed.mean_embedding(embed.embed_images(trk.crops))
            except Exception:
                out[trk.id] = []
        return out


def _batch_text_embedder():
    """List[str]->List[List[float]] using CLIP text, or None if unavailable (honest degrade)."""
    if embed.unavailable_reason() is not None:
        return None

    def batch(texts: List[str]) -> List[List[float]]:
        return [embed.embed_text(t) for t in texts]

    return batch


# --- the runtime ------------------------------------------------------------


class Runtime:
    def __init__(self) -> None:
        # The active PerceptionPolicy (COMMANDAGI_POLICY, refreshed from COMMANDAGI_POLICY_URL).
        self.policy = load_policy()
        # One rolling perception state per input source, each carrying the policy.
        self.states: Dict[str, SourceState] = {}
        for i, inp in enumerate(INPUTS):
            sid = _source_id(i, inp)
            self.states[sid] = SourceState(sid, self.policy)
        # A declaration is executable authority, so import availability alone is insufficient. run()
        # flips this on only after a real detector probe has loaded the model and completed inference.
        self._detector_ok = False
        self._detector_failure = (
            detect.unavailable_reason() or "detector has not been probed"
        )
        self._last_policy_refresh = 0.0
        # One-shot sample effects share the same inference pipeline but enter through a separately
        # bounded inbox. The hub also enforces the advertised in-flight limit; this queue is the
        # producer-side backstop, never an unbounded second route into the model.
        self._sample_queue: "asyncio.Queue[tuple[object, ValidatedSample]]" = (
            asyncio.Queue(maxsize=_SAMPLE_MAX_IN_FLIGHT)
        )
        self._source_gate = SourceTriggerGate()

    def _maybe_refresh_policy(self) -> None:
        """Best-effort periodic policy refresh from COMMANDAGI_POLICY_URL. Keeps the last good policy
        on failure; rebinds the new policy onto every SourceState so sampling/emission pick it up.
        """
        if not POLICY_URL:
            return
        now = time.monotonic()
        if now - self._last_policy_refresh < POLICY_REFRESH_SEC:
            return
        self._last_policy_refresh = now
        fresh = fetch_policy(POLICY_URL)
        if fresh is not None:
            self.policy = fresh
            for state in self.states.values():
                state.policy = fresh

    # ---- publish helpers (own session DO) ----

    async def _safe_send(self, ws, payload: dict) -> bool:
        try:
            await ws.send(json.dumps(payload))
            return True
        except Exception:
            return False

    def _apply_config(self, message: object) -> None:
        if (
            isinstance(message, dict)
            and message.get("type") == "config"
            and "triggers" in message
        ):
            apply_source_trigger_config(
                self._source_gate, message.get("triggers"), EMBODIMENT_ID
            )

    async def _send_data(self, ws, payload: Optional[dict]) -> bool:
        if payload is None:
            return False
        routed = gate_data_message(self._source_gate, payload)
        return routed is not None and await self._safe_send(ws, routed)

    def _channels(self) -> List[dict]:
        return [
            {"channelId": "objects", "label": "Objects", "kind": "objects"},
            {"channelId": "events", "label": "Events", "kind": "events"},
            {"channelId": "scenegraph", "label": "Graph", "kind": "scenegraph"},
        ]

    def _sample_sinks(self) -> List[dict]:
        # Missing exact runtime identity or a known-unavailable backend means there is no truthful
        # live executor to announce. A later inference failure withdraws the declaration immediately.
        return (
            [dict(spec) for spec in _SAMPLE_SINKS]
            if EMBODIMENT_ID and self._detector_ok
            else []
        )

    def _status_text(self) -> str:
        sp = self.policy.sampling
        bits = [f"{len(INPUTS)} input(s)", f"producer: {PRODUCER}"]
        dreason = None if self._detector_ok else self._detector_failure
        bits.append("detector: " + ("ready" if dreason is None else f"off ({dreason})"))
        bits.append("embed: " + ("ready" if embed.available() else "off"))
        bits.append("ingest: " + ("on" if INGEST_URL else "off"))
        bits.append(
            f"sampling: {sp.mode} ({int(sp.intervalMs)}ms/{int(sp.motionPx)}px, ≤{sp.maxFps}fps)"
        )
        bits.append(
            "graph: "
            + "+".join(
                [
                    k
                    for k, on in (
                        ("consistency", self.policy.consistencyTracking),
                        ("semantic", self.policy.semanticIndexing),
                        ("grounded", self.policy.groundPatches),
                        ("persist", self.policy.persistGraph),
                    )
                    if on
                ]
            )
            or "off"
        )
        return "Service online — " + ", ".join(bits)

    # ---- per-frame ----

    async def _on_frame(
        self,
        source_id: str,
        observation: SourceObservation,
        ws,
        *,
        force: bool = False,
    ) -> bool:
        # Best-effort live policy refresh (cheap, throttled internally).
        self._maybe_refresh_policy()

        if not self._detector_ok:
            return False  # honest degrade — no detector, no tracks (status already announced)

        state = self.states.get(source_id)
        if state is None:
            return False
        if not state.policy.enabled:
            return False  # policy turned this source off — stop perceiving without tearing down

        rgb = _decode_rgb(observation.blob)
        if rgb is None:
            return False

        # The rolling object publisher also reads this state. Serialize its snapshot with detection so
        # newly-mutated tracks can never be labeled with the previous frame's causal origin.
        async with state._lock:
            # Policy-driven sampling: decide whether to actually process this frame (replaces the old
            # fixed rate cap). maxFps is a hard ceiling; mode picks interval / motion / hybrid.
            if not force and not state.should_process(rgb):
                return False

            def work() -> Optional[Tuple[List[dict], List[dict], List[dict]]]:
                try:
                    ts = state.ingest_frame(rgb)  # applies policy.vocabulary
                except Exception as exc:
                    self._detector_ok = False
                    self._detector_failure = f"{type(exc).__name__}: {exc}"
                    return None
                events = [e.model_dump() for e in state.new_events()]
                # Grounded graph for this frame: nodes (one per detection) + temporal/semantic edges,
                # patches when grounded. Computed once; the persistGraph buffer is filled inside emit.
                nodes, edges = state.emit_graph(rgb, ts)
                return events, nodes, edges

            result = await asyncio.to_thread(work)
            if result is not None:
                state.latest_observation = observation
        if result is None:
            await self._safe_send(ws, {"type": "status", "status": "degraded"})
            await self._safe_send(
                ws,
                {
                    "type": "agent_message",
                    "text": f"[model_unavailable] {self._detector_failure}",
                },
            )
            await self._safe_send(ws, {"type": "sample_sinks", "sinks": []})
            return False
        fresh_events, nodes, edges = result
        # Events fire immediately as they're derived.
        if fresh_events:
            await self._publish_events(ws, fresh_events, observation)
        # Grounded graph nodes/edges publish live on the scenegraph channel as they're produced.
        if nodes or edges:
            await self._publish_graph(ws, nodes, edges, observation)
        return True

    async def _enqueue_sample(self, ws, raw: object) -> None:
        sample, refusal = validate_sample_request(
            raw, EMBODIMENT_ID, self._sample_sinks()
        )
        if refusal is not None:
            await self._safe_send(ws, refusal)
            return
        if sample is None:
            return
        try:
            self._sample_queue.put_nowait((ws, sample))
        except asyncio.QueueFull:
            await self._safe_send(
                ws,
                backpressure_result(
                    sample,
                    "perception sample queue is full",
                    _SAMPLE_RETRY_MS,
                ),
            )

    async def _consume_sample(self, ws, sample: ValidatedSample) -> dict:
        if not self._detector_ok:
            return refusal_result(sample, "perception backend is unavailable")
        artifact = sample.artifact
        loaded = await asyncio.to_thread(
            _load_frame_url,
            artifact["url"],
            CONTROL_URL,
        )
        if loaded is None:
            return refusal_result(
                sample, "visual artifact could not be resolved within bounds"
            )
        blob, reported_format = loaded
        detected_format = _image_format_for_bytes(blob)
        if detected_format is None:
            return refusal_result(sample, "visual artifact encoding is not accepted")
        if reported_format is not None and reported_format.lower() != detected_format:
            return refusal_result(
                sample, "visual artifact MIME does not match its bytes"
            )
        declared_format = artifact["artifactFormat"]
        if declared_format is not None and detected_format != declared_format:
            return refusal_result(
                sample, "visual artifact MIME does not match its declaration"
            )
        source = artifact["source"]
        source_id = "sample:" + json.dumps(
            [source["embodimentId"], source["channelId"]], separators=(",", ":")
        )
        if source_id not in self.states:
            self.states[source_id] = SourceState(source_id, self.policy)
        origin = {
            "source": dict(source),
            "ref": artifact["ref"],
            "at": artifact["capturedAt"],
            **({"seq": artifact["seq"]} if "seq" in artifact else {}),
        }
        observation = SourceObservation(
            blob=blob,
            origin=origin,
            artifact_url=artifact["url"],
            artifact_kind=artifact["artifactKind"],
            artifact_format=detected_format,
        )
        if not await self._on_frame(source_id, observation, ws, force=True):
            return refusal_result(sample, "visual artifact was not processed")
        state = self.states[source_id]
        async with state._lock:
            tracks = await asyncio.to_thread(state.object_tracks)
        if tracks:
            published = await self._send_data(
                ws,
                _derived_data_message(
                    channel_id="objects",
                    kind="objects",
                    format="objecttrack1",
                    value=[track.model_dump() for track in tracks],
                    source=observation,
                ),
            )
            if not published:
                return refusal_result(sample, "derived perception publication failed")
        return success_result(sample)

    async def _sample_worker(self, ws) -> None:
        queue = self._sample_queue
        while True:
            destination, sample = await queue.get()
            try:
                result = await self._consume_sample(ws, sample)
                await self._safe_send(destination, result)
            except Exception as exc:
                await self._safe_send(
                    destination,
                    refusal_result(
                        sample, f"perception sample failed: {type(exc).__name__}"
                    ),
                )
            finally:
                queue.task_done()

    async def _publish_objects(self, ws) -> None:
        """Publish the rolling ObjectTrack[] per source on the `objects` channel, ~every second."""
        while True:
            await asyncio.sleep(OBJECTS_PUBLISH_SEC)
            if not self._detector_ok:
                continue
            for state in self.states.values():
                try:
                    async with state._lock:
                        tracks = await asyncio.to_thread(state.object_tracks)
                        observation = state.latest_observation
                except Exception:
                    continue
                if not tracks or observation is None:
                    continue
                await self._send_data(
                    ws,
                    _derived_data_message(
                        channel_id="objects",
                        kind="objects",
                        format="objecttrack1",
                        value=[t.model_dump() for t in tracks],
                        source=observation,
                    ),
                )

    async def _publish_events(
        self,
        ws,
        events: List[dict],
        observation: SourceObservation,
    ) -> None:
        await self._send_data(
            ws,
            _derived_data_message(
                channel_id="events",
                kind="events",
                format="temporalevent1",
                value=events,
                source=observation,
            ),
        )

    async def _publish_graph(
        self,
        ws,
        nodes: List[dict],
        edges: List[dict],
        observation: SourceObservation,
    ) -> None:
        """Publish the freshly-emitted grounded graph (PerceptionNode[]/PerceptionEdge[]) live on the
        `scenegraph` data channel as a small JSON `data:` url (same convention as objects/events).
        """
        await self._send_data(
            ws,
            _derived_data_message(
                channel_id="scenegraph",
                kind="scenegraph",
                format="perceptiongraph1",
                value={"nodes": nodes, "edges": edges},
                source=observation,
            ),
        )

    # ---- historical ingest (best-effort) ----

    async def _ingest_loop(self) -> None:
        if not INGEST_URL:
            return
        while True:
            await asyncio.sleep(INGEST_PUBLISH_SEC)
            if not self._detector_ok:
                continue
            for state in self.states.values():
                try:
                    async with state._lock:
                        tracks = await asyncio.to_thread(state.object_tracks)
                        events = await asyncio.to_thread(state.derive_all_events)
                        # Drain the deduped grounded-graph buffer (only filled when persistGraph is on).
                        nodes, edges = state.drain_pending_graph()
                except Exception:
                    continue
                if not tracks and not events and not nodes and not edges:
                    continue
                await asyncio.to_thread(
                    self._post_ingest, state.source_id, tracks, events, nodes, edges
                )

    def _post_ingest(
        self,
        source_id: str,
        tracks: List[ObjectTrack],
        events: List[TemporalEvent],
        nodes: Optional[List[dict]] = None,
        edges: Optional[List[dict]] = None,
    ) -> None:
        """POST {INGEST_URL}/perception/ingest — best-effort, never fatal. Uses urllib (no new dep).
        Includes `nodes`/`edges` (the grounded graph) when present; the worker accepts
        {sourceId, producer, tracks?, events?, nodes?, edges?}."""
        import urllib.error
        import urllib.request

        url = INGEST_URL.rstrip("/") + "/perception/ingest"
        payload: dict = {
            "sourceId": source_id,
            "producer": PRODUCER,
            "tracks": [t.model_dump() for t in tracks],
            "events": [e.model_dump() for e in events],
        }
        if nodes:
            payload["nodes"] = nodes
        if edges:
            payload["edges"] = edges
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(url, data=body, method="POST")
        req.add_header("content-type", "application/json")
        if INGEST_TOKEN:
            req.add_header("authorization", f"Bearer {INGEST_TOKEN}")
        try:
            urllib.request.urlopen(req, timeout=10).read()
        except Exception:
            pass  # honest degrade: historical ingest is best-effort

    # ---- subscriptions ----

    async def _run_subscriptions(self, ws) -> None:
        tasks = []
        for i, inp in enumerate(INPUTS):
            source_id = _source_id(i, inp)

            async def on_frame(observation: SourceObservation, _sid=source_id) -> None:
                await self._on_frame(_sid, observation, ws)

            sub = SourceSubscription(
                control_base=CONTROL_BASE or _origin_from_control_url(),
                source_thread_id=str(inp["sourceThreadId"]),
                embodiment_id=str(inp["embodimentId"]),
                channel_id=str(inp["channelId"]),
                token=SUBSCRIBE_TOKEN,
                on_frame=on_frame,
            )
            tasks.append(asyncio.create_task(sub.run()))
        if tasks:
            await asyncio.gather(*tasks)

    async def _drain_incoming(self, ws) -> None:
        async for raw in ws:
            if not isinstance(raw, str):
                continue
            try:
                message = json.loads(raw)
            except (json.JSONDecodeError, TypeError):
                continue
            if isinstance(message, dict) and message.get("type") == "sample":
                await self._enqueue_sample(ws, message)
            elif isinstance(message, dict) and message.get("type") == "config":
                self._apply_config(message)

    async def run(self) -> None:
        import websockets

        if not CONTROL_URL or not TOKEN:
            raise RuntimeError(
                "semantic_video.runtime requires COMMANDAGI_CONTROL_URL + COMMANDAGI_TOKEN "
                "(streaming-processor mode); set COMMANDAGI_INPUTS to select this mode."
            )
        try:
            vocabulary = self.policy.vocabulary[:1] or ["person"]
            await asyncio.to_thread(
                detect.detect,
                np.zeros((32, 32, 3), dtype=np.uint8),
                vocabulary,
                0.99,
            )
            self._detector_ok = True
            self._detector_failure = None
        except Exception as exc:
            self._detector_ok = False
            self._detector_failure = f"{type(exc).__name__}: {exc}"
        async for ws in websockets.connect(
            runtime_ws_url(),
            user_agent_header="commandagi-runtime/1.0",
            ping_interval=20,
            max_size=32 * 1024 * 1024,
        ):
            try:
                # Work tied to a dead socket must never leak into the replacement session.
                self._sample_queue = asyncio.Queue(maxsize=_SAMPLE_MAX_IN_FLIGHT)
                apply_source_trigger_config(self._source_gate, [], EMBODIMENT_ID)
                await ws.send(
                    json.dumps(
                        {
                            "type": "status",
                            "status": "live" if self._detector_ok else "degraded",
                        }
                    )
                )
                await ws.send(
                    json.dumps({"type": "channels", "channels": self._channels()})
                )
                await ws.send(
                    json.dumps({"type": "sample_sinks", "sinks": self._sample_sinks()})
                )
                await ws.send(
                    json.dumps({"type": "agent_message", "text": self._status_text()})
                )
                tasks = [
                    asyncio.create_task(self._publish_objects(ws)),
                    asyncio.create_task(self._ingest_loop()),
                    asyncio.create_task(self._sample_worker(ws)),
                    asyncio.create_task(self._drain_incoming(ws)),
                ]
                if INPUTS:
                    tasks.append(asyncio.create_task(self._run_subscriptions(ws)))
                closed = asyncio.create_task(ws.wait_closed())
                try:
                    done, _ = await asyncio.wait(
                        [closed, *tasks], return_when=asyncio.FIRST_COMPLETED
                    )
                    for task in done:
                        if task is not closed:
                            task.result()
                finally:
                    # A live declaration belongs to exactly this session. No worker or queued sample
                    # is allowed to survive into the reconnect's replacement declaration.
                    for task in [closed, *tasks]:
                        task.cancel()
                    await asyncio.gather(closed, *tasks, return_exceptions=True)
            except websockets.ConnectionClosed:
                await asyncio.sleep(2)


def _selfcheck_spatial_edges() -> None:
    """Tiny inline sanity check for the pure-geometry spatial-edge rules (run via `python -m
    semantic_video.runtime --selfcheck`). Confirms contains / left-of / spatially-near fire.
    """
    # a is a big box; b sits inside it (contains); c is far to the right of a (right-of/left-of).
    dets = [
        {"node_id": "a", "bbox": [0.10, 0.10, 0.40, 0.40], "conf": 0.9},  # big, left
        {
            "node_id": "b",
            "bbox": [0.20, 0.20, 0.10, 0.10],
            "conf": 0.8,
        },  # inside a, near a's center
        {
            "node_id": "c",
            "bbox": [0.80, 0.12, 0.08, 0.08],
            "conf": 0.7,
        },  # far right of a
    ]
    edges = derive_spatial_edges(dets, source_id="src", ts=1000)
    kinds = {(e["kind"], e["from"], e["to"]) for e in edges if "__cap__" not in e}
    assert ("contains", "a", "b") in kinds, f"missing contains(a,b): {kinds}"
    # a is left of c (a.cx≈0.30 < c.cx≈0.84, |dx| dominates |dy|).
    assert ("left-of", "a", "c") in kinds, f"missing left-of(a,c): {kinds}"
    # a and b centroids are close → spatially-near (canonical ordered pair a,b).
    assert any(
        k[0] == "spatially-near" for k in kinds
    ), f"missing spatially-near: {kinds}"
    # larger-than: a's area dwarfs b's and c's.
    assert ("larger-than", "a", "b") in kinds, f"missing larger-than(a,b): {kinds}"
    # every edge carries origin + modality.
    for e in edges:
        if "__cap__" in e:
            continue
        assert e.get("origin") == ORIGIN, e
        assert e.get("modality") in ("spatial", "temporal", "semantic"), e
    canonical = canonical_stream_input(
        {"sourceThreadId": "thread", "embodimentId": "camera", "channelId": "rgb"}
    )
    assert _source_id(0, canonical) == "thread/camera/rgb"
    assert _source_id(1, {**canonical, "channelId": "depth"}) != _source_id(
        0, canonical
    )
    try:
        canonical_stream_input({"sourceThreadId": "thread", "channelId": "rgb"})
    except ValueError:
        pass
    else:
        raise AssertionError("a processor input without an embodiment must fail closed")
    source = SourceObservation(
        blob=b"frame",
        origin={
            "source": {"embodimentId": "camera", "channelId": "rgb"},
            "ref": ".commandagi/cameras/camera/rgb.stream",
            "at": 1000,
        },
        artifact_url="data:image/jpeg;base64,ZXhhY3QtZnJhbWU=",
        artifact_kind="visual",
        artifact_format="image/jpeg",
    )
    derived = _derived_data_message(
        channel_id="objects",
        kind="objects",
        format="objecttrack1",
        value=[{"label": "object"}],
        source=source,
        at=1001,
    )
    assert derived["origins"] == [source.origin], derived
    assert derived["originArtifacts"][0]["url"] == source.artifact_url, derived
    assert source.artifact_url not in derived["url"], derived
    print(f"[selfcheck] OK — {len(kinds)} spatial relations: {sorted(kinds)}")


def main() -> None:
    asyncio.run(Runtime().run())


if __name__ == "__main__":
    import sys

    if "--selfcheck" in sys.argv:
        _selfcheck_spatial_edges()
    else:
        main()

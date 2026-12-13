"""FastAPI HTTP surface for the semantic-video service.

Endpoints (the Cloudflare worker calls these):

  POST /index   {sourceId, mediaUrl, fps?}        -> {tracks, events, durationMs}
  POST /embed   {text}                            -> {embedding}
  POST /query   {events, text, topK?}             -> {hits}
  GET  /locate?mediaUrl=&object=                  -> {found, ts?, bbox?, conf?}
  GET  /health                                    -> {ok, model_loaded}

Honest degrade: any model-dependent endpoint returns HTTP 503
``{error:"model_unavailable", detail:...}`` when torch / detector weights / CLIP / the video
decoder are unavailable. /health reports ``model_loaded:false`` in that case. We NEVER return
invented tracks/events/boxes. Heavy work runs in a worker thread so the event loop stays responsive.
"""

from __future__ import annotations

import asyncio

from fastapi import FastAPI, Query
from fastapi.responses import JSONResponse

from . import detect, embed, video
from .detect import ModelUnavailableError
from .index import run_index
from .locate import locate as locate_impl
from .query import query_events
from .schemas import (
    EmbedRequest,
    EmbedResponse,
    HealthResponse,
    IndexRequest,
    IndexResponse,
    LocateResponse,
    QueryRequest,
    QueryResponse,
)

app = FastAPI(
    title="commandagi-semantic-video",
    version="0.1.0",
    description="Open-vocabulary perception + tracking + temporal-event indexing for video streams.",
)


def _unavailable(detail: str) -> JSONResponse:
    return JSONResponse(status_code=503, content={"error": "model_unavailable", "detail": detail})


@app.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    # "model_loaded" means the required model-dependent stages (decoder + detector) can run.
    loaded = video.available() and detect.available()
    return HealthResponse(ok=True, model_loaded=loaded)


@app.post("/index")
async def index(req: IndexRequest):
    try:
        tracks, events, duration_ms = await asyncio.to_thread(
            run_index, req.sourceId, req.mediaUrl, req.fps
        )
    except ModelUnavailableError as exc:
        return _unavailable(str(exc))
    except Exception as exc:  # decode / IO failures are 400-class, not fabricated output
        return JSONResponse(status_code=400, content={"error": "index_failed", "detail": str(exc)})
    return IndexResponse(tracks=tracks, events=events, durationMs=duration_ms)


@app.post("/embed")
async def embed_text(req: EmbedRequest):
    try:
        vector = await asyncio.to_thread(embed.embed_text, req.text)
    except ModelUnavailableError as exc:
        return _unavailable(str(exc))
    return EmbedResponse(embedding=vector)


@app.post("/query", response_model=QueryResponse)
async def query(req: QueryRequest):
    try:
        hits = await asyncio.to_thread(query_events, req.events, req.text, req.topK)
    except ModelUnavailableError as exc:
        return _unavailable(str(exc))
    return QueryResponse(hits=hits)


@app.get("/locate")
async def locate(
    mediaUrl: str = Query(..., description="media URL or local path"),
    object: str = Query(..., description="open-vocabulary object phrase to find"),
):
    try:
        found, ts, bbox, conf = await asyncio.to_thread(locate_impl, mediaUrl, object)
    except ModelUnavailableError as exc:
        return _unavailable(str(exc))
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": "locate_failed", "detail": str(exc)})
    return LocateResponse(found=found, ts=ts, bbox=bbox, conf=conf)


if __name__ == "__main__":
    import os

    import uvicorn

    uvicorn.run(
        "semantic_video.app:app",
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "8080")),
    )

"""CommandAGI semantic-video service — open-vocabulary perception, tracking, and temporal-event
indexing over video streams, behind a small FastAPI HTTP API.

Every model-dependent stage lazy-loads its heavy deps (torch / detector weights / CLIP) so this
package imports cleanly without them. When a stage's deps are missing the corresponding endpoint
returns HTTP 503 ``{error:"model_unavailable", detail:...}`` — it NEVER invents results.
"""

# The ASGI app lives at ``semantic_video.app:app`` (module:attribute) — that's what uvicorn / the
# Dockerfile reference. We deliberately do NOT re-export it at the package root: importing
# ``semantic_video`` must stay free of FastAPI / heavy deps (it's used for structure validation on
# bare interpreters). ``semantic_video.app`` is a real submodule, so it only loads FastAPI when
# explicitly imported.
__all__: list[str] = []

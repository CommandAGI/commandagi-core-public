# CommandAGI eda-eval — headless EDA service: native SPICE simulation (ngspice) + the board 3D model.
# BUILD CONTEXT = repo root (so we can vendor the one EDA engine from @commandagi/app-eda):
#   docker build -f packages/applets/eda/eval/Dockerfile -t eda-eval .
#
# The genuine native tail is ngspice — a native C circuit simulator that CANNOT run in a Cloudflare
# Worker. We install it as a SYSTEM package so the `ngspice` binary is on PATH; the service spawns it in
# batch mode (`ngspice -b`) per request. The board 3D model (OBJ/STEP) is pure TS from @commandagi/app-eda (no
# native dep); its rendered GLB preview is produced by the sibling 3d-eval / OCC service (STEP → GLB).
# Deploys to AWS Lambda (container image, arm64/Graviton) behind the AWS Lambda Web Adapter — the same
# image also runs as an ordinary HTTP server under `docker run` (the adapter stays inert off-Lambda).
FROM node:24-bookworm-slim

# Lambda Web Adapter: lets our unmodified HTTP server serve Lambda Function URL requests.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_READINESS_CHECK_PATH=/healthz

# The native tail: ngspice (batch-mode SPICE). The `ngspice` package provides the console/batch binary on
# PATH and pulls its shared runtime. This is the whole reason the service can't be a Worker.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ngspice \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Service deps (tsx runner). Layer-cached on package.json alone.
COPY packages/applets/eda/eval/package.json packages/applets/eda/eval/package-lock.json /app/
RUN npm ci --omit=dev --no-audit --no-fund

# Service source.
COPY packages/applets/eda/eval/src /app/src
COPY packages/applets/eda/eval/scripts /app/scripts
COPY packages/applets/eda/eval/tsconfig.json /app/tsconfig.json

# Vendor the ONE EDA engine from the monorepo (pure TS: SPICE deck generator + board 3D model live in
# @commandagi/app-eda). No web editor source is needed — unlike cad/draw, eda's headless capability is
# entirely in the app package.
# The op-graph substrate. `appkit-core` was renamed to `document` when it became publishable as
# @commandagi/document; this COPY is what `scripts/prepare.mjs` reads.
COPY packages/domain/document /repo/packages/domain/document
# The two ZERO-DEPENDENCY leaves `document` was carved into and imports at RUNTIME (not just as types):
# `resolveNodeKind` in containers/fileDigest/preview, and the time algebra under document/time. They sit
# BELOW document precisely so publishing it does not drag core along — which also means an image that
# vendors document must vendor them, or it builds fine and dies on first import.
COPY packages/domain/node-kinds /repo/packages/domain/node-kinds
COPY packages/domain/time /repo/packages/domain/time
COPY packages/domain/core /repo/packages/domain/core
# The 2D graphics substrate plus the 3D and Draw document packages the EDA model is built out of:
# a design is ONE 3D document's op-graph, so app-eda/src/model imports `@commandagi/2d-core/geometry/route`,
# `@commandagi/app-3d-design/model/*` and `@commandagi/app-draw/schematic` by bare specifier, and
# `eval/src/model3d.ts` reaches all three. There are no workspace symlinks in an image.
COPY packages/domain/2d-core /repo/packages/domain/2d-core
COPY packages/applets/3d-design /repo/packages/applets/3d-design
# The 3D document model, extracted from app-3d-design/src/model on 2026-09-13. Every file that COPY
# above vendors now imports it by its bare specifier, so the image builds and then fails to load without it.
COPY packages/domain/3d-core /repo/packages/domain/3d-core
# `scripts/prepare.mjs` vendors geo-core's src too; without this COPY the prepare step stops at "source not found".
COPY packages/domain/geo-core /repo/packages/domain/geo-core
# The ontology and the adapters, vendored with their relative layout (the adapters import `../../domain/world/*`).
COPY packages/domain/world /repo/packages/domain/world
COPY packages/runtime/adapters /repo/packages/runtime/adapters
COPY packages/applets/draw /repo/packages/applets/draw
COPY packages/applets/eda /repo/packages/applets/eda
RUN REPO_ROOT=/repo node scripts/prepare.mjs && rm -rf /repo \
  && npm run selfcheck

ENV PORT=8093 NODE_ENV=production
EXPOSE 8093

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8093)+'/healthz').then(r=>r.text()).then(t=>process.exit(t==='ok'?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]

# CommandAGI draw-eval — headless rasterizer: the op graph a drawing's code declares → PNG.
# BUILD CONTEXT = repo root (so we can vendor the one Draw renderer):
#   docker build -f packages/applets/draw/eval/Dockerfile -t draw-eval .
# Renders with the exact browser canvas renderer (packages/applets/draw/src/graphRender.ts) headless
# under tsx via @napi-rs/canvas — Skia is statically linked into the prebuilt native binary, so there
# are NO node-gyp / system-lib requirements. We add fontconfig + DejaVu/Liberation faces only so text
# nodes render with real glyphs (the addon has no bundled fonts).
# Deploys to AWS Lambda (container image, arm64/Graviton) behind the AWS Lambda Web Adapter — the same
# image also runs as an ordinary HTTP server under `docker run` (the adapter stays inert off-Lambda).
FROM node:24-bookworm-slim

# Lambda Web Adapter: lets our unmodified HTTP server serve Lambda Function URL requests.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_READINESS_CHECK_PATH=/healthz

# Fonts for text rendering (@napi-rs/canvas has no bundled faces; without these, text nodes are blank).
RUN apt-get update \
  && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Service deps (@napi-rs/canvas prebuilt binary, nanoid, tsx). Layer-cached on package.json alone.
COPY packages/applets/draw/eval/package.json packages/applets/draw/eval/package-lock.json* /app/
RUN npm install --omit=dev --no-audit --no-fund

# Service source.
COPY packages/applets/draw/eval/src /app/src
COPY packages/applets/draw/eval/scripts /app/scripts
COPY packages/applets/draw/eval/tsconfig.json /app/tsconfig.json

# Vendor the ONE renderer + model from the monorepo (pure TS; the native canvas comes from node_modules).
# (No deployments/platform/cloudflare/web-app-worker/src/editors/draw COPY: those canvas ops moved into the draw submodule; eval/src imports
# them via @commandagi/app-draw/* now.)
# The op-graph substrate. `appkit-core` was renamed to `document` when it became publishable as
# @commandagi/document; this COPY is what `scripts/prepare.mjs` reads.
COPY packages/domain/document /repo/packages/domain/document
# The two ZERO-DEPENDENCY leaves `document` was carved into and imports at RUNTIME (not just as types):
# `resolveNodeKind` in containers/fileDigest/preview, and the time algebra under document/time. They sit
# BELOW document precisely so publishing it does not drag core along — which also means an image that
# vendors document must vendor them, or it builds fine and dies on first import.
COPY packages/domain/node-kinds /repo/packages/domain/node-kinds
COPY packages/domain/time /repo/packages/domain/time
# The 2D graphics substrate the draw engine compiles its scene through.
COPY packages/domain/2d-core /repo/packages/domain/2d-core
# The PlaneGCS backend `/solve` injects into the sketch solve (`@commandagi/gcs-core`).
COPY packages/kernels/gcs-core /repo/packages/kernels/gcs-core
# The polygon kernel (`@commandagi/polygon-core`, clipper) installed at boot for `clip`.
COPY packages/kernels/polygon-core /repo/packages/kernels/polygon-core
COPY packages/domain/core /repo/packages/domain/core
COPY packages/applets/draw /repo/packages/applets/draw
RUN REPO_ROOT=/repo node scripts/prepare.mjs && rm -rf /repo

ENV PORT=8092 NODE_ENV=production
EXPOSE 8092

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8092)+'/healthz').then(r=>r.text()).then(t=>process.exit(t==='ok'?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]

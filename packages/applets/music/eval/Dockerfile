# CommandAGI music-eval — headless renderer: the op graph a song's code declares → the song's picture as a PNG.
# BUILD CONTEXT = repo root (so we can vendor the Music model + graph substrate):
#   docker build -f packages/applets/music/eval/Dockerfile -t music-eval .
# The whole Music project IS an op-graph (packages/applets/music + packages/domain/document), pure TS, evaluated
# headless under tsx. The piano-roll PNG is drawn with @napi-rs/canvas — Skia is statically linked into
# the prebuilt native binary, so there are NO node-gyp / system-lib requirements. We add fontconfig +
# DejaVu/Liberation faces only so labels render with real glyphs (the addon has no bundled fonts).
# Deploys to AWS Lambda (container image, arm64/Graviton) behind the AWS Lambda Web Adapter — the same
# image also runs as an ordinary HTTP server under `docker run` (the adapter stays inert off-Lambda).
FROM node:24-bookworm-slim

# Lambda Web Adapter: lets our unmodified HTTP server serve Lambda Function URL requests.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_READINESS_CHECK_PATH=/healthz

# Fonts for label rendering (@napi-rs/canvas has no bundled faces; without these, text is blank).
RUN apt-get update \
  && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Service deps (@napi-rs/canvas prebuilt binary, nanoid, fflate, tsx). Layer-cached on package.json alone.
COPY packages/applets/music/eval/package.json packages/applets/music/eval/package-lock.json* /app/
RUN npm install --omit=dev --no-audit --no-fund

# Service source.
COPY packages/applets/music/eval/src /app/src
COPY packages/applets/music/eval/scripts /app/scripts
COPY packages/applets/music/eval/tsconfig.json /app/tsconfig.json

# Vendor the Music model + shared substrate from the monorepo (pure TS; the native canvas comes from
# node_modules). Music is model-only for eval — no UI, no appkit-ui.
COPY packages/applets/music /repo/packages/applets/music
# The op-graph substrate. `appkit-core` was renamed to `document` when it became publishable as
# @commandagi/document; this COPY is what `scripts/prepare.mjs` reads.
COPY packages/domain/document /repo/packages/domain/document
# The two ZERO-DEPENDENCY leaves `document` was carved into and imports at RUNTIME (not just as types):
# `resolveNodeKind` in containers/fileDigest/preview, and the time algebra under document/time. They sit
# BELOW document precisely so publishing it does not drag core along — which also means an image that
# vendors document must vendor them, or it builds fine and dies on first import.
COPY packages/domain/node-kinds /repo/packages/domain/node-kinds
COPY packages/domain/time /repo/packages/domain/time
COPY packages/kernels/audio-core/src /repo/packages/kernels/audio-core/src
COPY packages/domain/core /repo/packages/domain/core
RUN REPO_ROOT=/repo node scripts/prepare.mjs && rm -rf /repo

ENV PORT=8099 NODE_ENV=production
EXPOSE 8099

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8099)+'/healthz').then(r=>r.text()).then(t=>process.exit(t==='ok'?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]

# CommandAGI video-eval — headless renderer: the op graph a video's code declares → MP4, WebM or GIF (ffmpeg subset).
# BUILD CONTEXT = repo root (so we can vendor the pure engine):
#   docker build -f packages/applets/video/eval/Dockerfile -t video-eval .
# ffmpeg ships INSIDE the image via the ffmpeg-static npm dep (no system ffmpeg install). Because
# ffmpeg-static fetches the binary for the build platform at `npm install` time, build this image on
# arm64 (buildx --platform linux/arm64) so the bundled ffmpeg is the arm64/Graviton binary the Lambda runs.
#
# Deploys to AWS Lambda (container image, arm64/Graviton) behind a Function URL — the AWS Lambda Web
# Adapter (an /opt/extensions extension) bridges Lambda invokes to the plain HTTP server below, so the
# same image also runs as an ordinary server under `docker run` / App Runner (adapter inert otherwise).
FROM node:24-bookworm-slim

# Lambda Web Adapter: lets our unmodified HTTP server serve Lambda Function URL requests.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_READINESS_CHECK_PATH=/healthz
# Renders are slow; give the adapter a long invoke timeout (Lambda's own timeout governs the ceiling).
ENV AWS_LWA_INVOKE_MODE=buffered

WORKDIR /app

# Full-featured system ffmpeg. The bundled ffmpeg-static arm64 binary is built WITHOUT the lavfi input
# device (avdevice), so `-f lavfi -i color=...` (how render.ts synthesizes solid-color slide backgrounds)
# fails with "Input format lavfi is not available" and 400s every text-slide render. Debian's ffmpeg
# includes lavfi; render.ts prefers it via FFMPEG_PATH.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*
ENV FFMPEG_PATH=/usr/bin/ffmpeg

# Fonts + fontconfig for headless text rasterization (@napi-rs/canvas / Skia discovers system fonts via
# fontconfig). Liberation ≈ Arial/Times/Courier metrics, DejaVu covers sans/serif/mono, Noto broad unicode.
RUN apt-get update && apt-get install -y --no-install-recommends \
      fontconfig fonts-liberation fonts-dejavu-core fonts-noto-core \
  && fc-cache -f \
  && rm -rf /var/lib/apt/lists/*

# Service deps (ffmpeg-static binary, fluent-ffmpeg, tsx). Layer-cached on package.json alone.
COPY packages/applets/video/eval/package.json packages/applets/video/eval/package-lock.json* /app/
RUN npm install --omit=dev --no-audit --no-fund

# Service source.
COPY packages/applets/video/eval/src /app/src
COPY packages/applets/video/eval/scripts /app/scripts
COPY packages/applets/video/eval/tsconfig.json /app/tsconfig.json

# Vendor the pure engine from the monorepo (render-plan + audio dsp + video model).
# The op-graph substrate. `appkit-core` was renamed to `document` when it became publishable as
# @commandagi/document; this COPY is what `scripts/prepare.mjs` reads.
COPY packages/domain/document /repo/packages/domain/document
# The two ZERO-DEPENDENCY leaves `document` was carved into and imports at RUNTIME (not just as types):
# `resolveNodeKind` in containers/fileDigest/preview, and the time algebra under document/time. They sit
# BELOW document precisely so publishing it does not drag core along — which also means an image that
# vendors document must vendor them, or it builds fine and dies on first import.
COPY packages/domain/node-kinds /repo/packages/domain/node-kinds
# The 2D graphics substrate the overlay rasterizer compiles and draws through.
COPY packages/domain/2d-core /repo/packages/domain/2d-core
# `@commandagi/app-draw` — app-video's renderable-clip module (placement of a live artboard) imports it.
# `prepare.mjs` reads this COPY and exits 1 without it, so a forgotten line here is a build failure rather
# than a Lambda that dies on first import.
COPY packages/applets/draw /repo/packages/applets/draw
COPY packages/domain/time /repo/packages/domain/time
COPY packages/domain/core /repo/packages/domain/core
COPY packages/applets/video /repo/packages/applets/video
RUN REPO_ROOT=/repo node scripts/prepare.mjs && rm -rf /repo

ENV PORT=8093 NODE_ENV=production
EXPOSE 8093

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8093)+'/healthz').then(r=>r.text()).then(t=>process.exit(t==='ok'?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]

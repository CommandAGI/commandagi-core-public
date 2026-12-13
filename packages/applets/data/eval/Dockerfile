# CommandAGI data-eval — headless DuckDB SQL-over-data service.
# BUILD CONTEXT = repo root (so we can vendor the shared sheet query model):
#   docker build -f packages/applets/data/eval/Dockerfile -t data-eval .
# Runs SQL over data sources (csv/parquet/json/ndjson/arrow) under tsx via the native DuckDB binding,
# sharing the exact query-shaping logic (@commandagi/app-sheets/query) with the browser editor.
# Deploys to AWS Lambda (container image, arm64/Graviton) behind the Lambda Web Adapter, same as
# 3d-eval — the adapter bridges Lambda invokes to the plain HTTP server below and stays inert under
# a normal `docker run`.
FROM node:24-bookworm-slim

# Lambda Web Adapter: lets our unmodified HTTP server serve Lambda Function URL requests.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_READINESS_CHECK_PATH=/healthz

WORKDIR /app

# Service deps (duckdb native binding, tsx). The `duckdb` npm package downloads a PREBUILT native addon
# on install (linux-arm64 glibc prebuilt exists — bookworm is glibc, not musl, so no source build). If a
# prebuilt is ever unavailable, node-gyp would need python3/make/g++; not installed here since arm64
# glibc is a supported prebuilt target. Layer-cached on package.json alone.
COPY packages/applets/data/eval/package.json packages/applets/data/eval/package-lock.json* /app/
RUN npm install --omit=dev --no-audit --no-fund

# Service source.
COPY packages/applets/data/eval/src /app/src
COPY packages/applets/data/eval/scripts /app/scripts
COPY packages/applets/data/eval/tsconfig.json /app/tsconfig.json

# Vendor the shared sheet query model from the monorepo (pure TS source).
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
COPY packages/applets/sheets /repo/packages/applets/sheets
RUN REPO_ROOT=/repo node scripts/prepare.mjs && rm -rf /repo

ENV PORT=8092 NODE_ENV=production
EXPOSE 8092

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8092)+'/healthz').then(r=>r.text()).then(t=>process.exit(t==='ok'?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]

# CommandAGI sheet-eval — headless spreadsheet service for workbooks in code (`.sheet.tsx`) (XLSX round-trip + formula recalc).
# BUILD CONTEXT = repo root (so we can vendor the shared @commandagi/app-sheets model + recalc engine):
#   docker build -f packages/applets/sheets/eval/Dockerfile -t sheet-eval .
# Recalc runs the SHARED isomorphic engine (@commandagi/app-sheets) the browser Sheet editor
# uses; XLSX import/export uses exceljs. Deploys to AWS Lambda (container image, arm64/Graviton) behind
# the Lambda Web Adapter, same as data-eval — the adapter bridges Lambda invokes to the plain HTTP
# server below and stays inert under a normal `docker run`.
FROM node:24-bookworm-slim

# Lambda Web Adapter: lets our unmodified HTTP server serve Lambda Function URL requests.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_READINESS_CHECK_PATH=/healthz

WORKDIR /app

# Service deps (exceljs — pure JS, no native addon — and tsx). Layer-cached on package.json alone.
COPY packages/applets/sheets/eval/package.json packages/applets/sheets/eval/package-lock.json* /app/
RUN npm install --omit=dev --no-audit --no-fund

# Service source.
COPY packages/applets/sheets/eval/src /app/src
COPY packages/applets/sheets/eval/scripts /app/scripts
COPY packages/applets/sheets/eval/tsconfig.json /app/tsconfig.json

# Vendor the shared @commandagi/app-sheets model + recalc engine from the monorepo (pure TS source).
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

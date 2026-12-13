# CommandAGI doc-eval — headless page (`.page.tsx`) → PDF/DOCX exporter.
# Lives INSIDE the app-doc submodule (packages/applets/docs/eval) — app-doc = core + ui + eval.
# BUILD CONTEXT = repo root (so we can vendor the ONE Document export core):
#   docker build -f packages/applets/docs/eval/Dockerfile -t doc-eval .
# PDF: the editor's own print layout runs in headless Chromium (puppeteer-core + Debian's chromium) and the
# editor's own composer writes the file (embedded Noto subsets), so it equals a person's export. DOCX is built
# structurally with the `docx` library from the shared render model (packages/applets/docs/src/render-model.ts).
# Deploys to AWS Lambda (container image, arm64/Graviton) behind the AWS Lambda Web Adapter — the same
# image also runs as an ordinary HTTP server under `docker run` (the adapter stays inert off-Lambda).
FROM node:24-bookworm-slim

# Lambda Web Adapter: lets our unmodified HTTP server serve Lambda invokes.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_READINESS_CHECK_PATH=/healthz
# PDF renders spin up Chromium and can take several seconds; buffer the invoke (Lambda's own timeout governs the ceiling).
ENV AWS_LWA_INVOKE_MODE=buffered

# Debian's own Chromium (a real arm64 build: the Graviton image runs it; the npm bundle of @sparticuz/chromium is
# x86-64 only) with its shared libraries, plus fonts so text lays out with real glyphs.
RUN apt-get update && apt-get install -y --no-install-recommends \
  ca-certificates chromium fontconfig fonts-liberation fonts-dejavu-core fonts-noto-core \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Service deps (puppeteer-core, docx, nanoid, tsx). Layer-cached on
# package.json alone. --omit=dev keeps typescript out of the runtime image.
COPY packages/applets/docs/eval/package.json packages/applets/docs/eval/package-lock.json* /app/
RUN npm install --omit=dev --no-audit --no-fund

# Service source.
COPY packages/applets/docs/eval/src /app/src
COPY packages/applets/docs/eval/scripts /app/scripts
COPY packages/applets/docs/eval/tsconfig.json /app/tsconfig.json
# The editor's print layout, built in the repository first (node packages/applets/docs/eval/scripts/bundle-layout.mjs):
# the layout bundle and the workbench stylesheet the headless browser lays the page out with.
COPY packages/applets/docs/eval/layout /app/layout

# Vendor the ONE export core + model from the monorepo (pure TS; Chromium/docx come from node_modules).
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
COPY packages/applets/docs /repo/packages/applets/docs
# The PDF composer the editor's export uses (compose.ts) and its fonts' table.
COPY packages/applets/pdf/src/compose.ts packages/applets/pdf/src/fontfiles.ts /repo/packages/applets/pdf/src/
RUN REPO_ROOT=/repo node scripts/prepare.mjs && rm -rf /repo

ENV PORT=8080 NODE_ENV=production CHROMIUM_PATH=/usr/bin/chromium

# The build fails on an image that cannot export: a DOCX, and a PDF laid out in this Chromium.
RUN npm run selfcheck
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>r.text()).then(t=>process.exit(t==='ok'?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]

# CommandAGI 3d-eval — headless OCCT geometry/GLB service.
# BUILD CONTEXT = repo root (so we can vendor the one CAD engine):
#   docker build -f packages/applets/3d-design/eval/Dockerfile -t 3d-eval .
# Runs the editor's engine headless under tsx on OCCT 8 (our occt-wasm build, scripts/workbench/occt-wasm/: its WASM
# ships inside the package that package.json names by URL; the page's kernel worker runs the same file).
# The platform runs it in the engineering worker's `ThreeD` and `ThreeDSandbox` containers on Cloudflare (linux/amd64,
# built by Cloud Build: scripts/release/threed-service-image.mjs build-amd64); a computer runs the same server under
# `docker run`. Every base image is named by its multi-arch index's digest, so every build of this file takes one Node
# and one Ubuntu (docs/deploy.md § the 3D design service, "the bases"; scripts/checks/check-dockerfile-pins.mjs).
# Node 24, the Node the local host runs this service on.
FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS node-runtime
# The Rust toolchain a document's `.rs` file is compiled with (/code/run, src/rust.ts; docs/code-sandbox.md § Rust in the
# 3D service): rustup's minimal profile and the wasm32-unknown-unknown target, at the version this stage pins. No crate is fetched: the SDK crate has no dependencies.
FROM rust:1.97.1-slim-bookworm@sha256:2775a09d208ff0d7c1f50490c45b62db929e87ba1dcbc3f2132ac71a704bcdd3 AS rust-toolchain
# The host's own standard library (177 MB) is not used: the file builds for wasm32 only, and nothing is built for the
# host (no build script, no proc-macro); rustc does not load it. The rust-lld linker beside it (bin/) stays. Deleted, not
# removed with rustup: rustup moves the folder, which the build's overlay file system refuses.
RUN rustup target add wasm32-unknown-unknown && rm -rf /usr/local/rustup/toolchains/*/lib/rustlib/$(rustc -vV | sed -n "s/^host: //p")/lib \
    && rm -rf /usr/local/rustup/toolchains/*/share/doc && rustup show >/dev/null
FROM ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852 AS service
# Ubuntu's maintained Blender 4.0 package is available on ARM64 and x86_64.
# Where Landlock/seccomp is missing the service refuses Blender imports and Rust compiles, except in a container that
# holds one call (THREED_SANDBOX=instance: src/rust.ts).
COPY --from=node-runtime /usr/local /usr/local
COPY --from=rust-toolchain /usr/local/rustup /usr/local/rustup
COPY --from=rust-toolchain /usr/local/cargo /usr/local/cargo
ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo
# Ubuntu from APT_MIRROR when the build names one (Cloud Build: the archive in Google's network, docs/deploy.md
# § container images, "apt"), every fetch tried 5 times, and the index read in the same step that installs.
ARG APT_MIRROR=
RUN for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do if [ -n "$APT_MIRROR" ] && [ -f "$f" ]; then \
      sed -i -e "s|http://archive.ubuntu.com/ubuntu|$APT_MIRROR|g" -e "s|http://security.ubuntu.com/ubuntu|$APT_MIRROR|g" "$f"; fi; done \
 && echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries \
 && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates python3 libseccomp2 blender=4.0.2+dfsg-1ubuntu8 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Service deps (occt-wasm, planegcs, opentype, tsx). Layer-cached on package.json alone.
COPY packages/applets/3d-design/eval/package.json packages/applets/3d-design/eval/package-lock.json* /app/
RUN npm install --omit=dev --no-audit --no-fund

# Service source.
COPY packages/applets/3d-design/eval/src /app/src
COPY packages/applets/3d-design/eval/scripts /app/scripts
COPY packages/applets/3d-design/eval/blender /app/blender
COPY packages/applets/3d-design/eval/rust /app/rust
COPY packages/applets/3d-design/eval/tsconfig.json /app/tsconfig.json

# Vendor the ONE engine from the monorepo (pure TS source; wasm comes from node_modules). The cad engine
# now lives in the app-3d submodule's ui/ tree (prepare.mjs vendors packages/applets/3d-design/src/ui -> vendor/cad),
# so the old deployments/platform/cloudflare/web-app-worker/src/editors/cad COPY is gone.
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
COPY packages/applets/3d-design /repo/packages/applets/3d-design
# The 3D document model, extracted from app-3d-design/src/model on 2026-09-13. Every file that COPY
# above vendors now imports it by its bare specifier, so the image builds and then fails to load without it.
COPY packages/domain/3d-core /repo/packages/domain/3d-core
# The 2D graphics substrate (model/conductor.ts + conductor-patch.ts + types.ts import it by bare
# specifier) and the one appkit-ui file (not the whole React package) two string constants come from.
COPY packages/domain/2d-core /repo/packages/domain/2d-core
# The PlaneGCS backend the sketch solve injects (`@commandagi/gcs-core`, shared with Draw since 2026-09-11).
COPY packages/kernels/gcs-core /repo/packages/kernels/gcs-core
COPY packages/appkit/appkit-ui/contract.ts /repo/packages/appkit/appkit-ui/contract.ts
# The one simulation format and engine (app-3d-design's sim/ imports `@commandagi/world/sim.js` and
# `@commandagi/adapters/sim-engine.js`) and the geodesy leaf `3d-core/environment.ts` takes gravity from. prepare.mjs
# vendors all three; without these COPYs it stops with "source not found" and no image builds
# (tests/workbench/threed-service-image.test.mjs holds every prepare.mjs source to a COPY here).
COPY packages/domain/geo-core /repo/packages/domain/geo-core
COPY packages/domain/world /repo/packages/domain/world
COPY packages/runtime/adapters /repo/packages/runtime/adapters
# The headless code sandbox for a 3D document's Python part (src/main.ts /code/run): the local host's runner and the
# bundled sandbox it runs (Pyodide and the Python SDK; `pnpm workbench:bundle` writes dist-apps/code before this build).
# The whole host folder: prepare.mjs vendors the files the sources above reach by import (import-graph.mjs), so a
# new import needs no new line here.
COPY packages/runtime/local-host /repo/packages/runtime/local-host
# A board's layout job (src/main.ts /eda/layout): the circuit tools, which run the sandbox's operation tools.
COPY packages/appkit/workbench/dist-apps/code /repo/packages/appkit/workbench/dist-apps/code
# The Rust SDK crate a `.rs` file compiles against, and the shipped documents the seed is built from
# (scripts/rust-seed.mjs: the crate built once here, so a compile on a host builds only the file).
# The TypeScript SDK sources the vendored document package imports as `commandagi/src/*`.
COPY sdk/typescript/src /repo/sdk/typescript/src
COPY sdk/rust/Cargo.toml /repo/sdk/rust/Cargo.toml
COPY sdk/rust/src /repo/sdk/rust/src
COPY working/home+user-commandagi+examples/mechanical/code /repo/working/home+user-commandagi+examples/mechanical/code
# The seeded Camera cowl: scripts/shell-validity.test.ts rebuilds it (prepare.mjs vendors it, since /repo is removed).
COPY tests/workbench/fixtures/drives/user-mock-linus/hardware /repo/tests/workbench/fixtures/drives/user-mock-linus/hardware
# Exercise the fully vendored dependency graph while building. This catches relocation-only import
# failures before an image reaches a registry, not after a deploy.
# The native suites include the CAD imports, run on the image's own Node with the files the real tools wrote
# (scripts/import-formats.test.ts and step-session.test.ts read them at /tests/…, five folders up from /app/scripts).
COPY tests/workbench/fixtures/previews/ecc83-pp.step tests/workbench/fixtures/previews/EngineBlock.FCStd \
     tests/workbench/fixtures/previews/PartDesignExample.FCStd tests/workbench/fixtures/previews/mounting-plate.iges \
     /tests/workbench/fixtures/previews/
# NATIVE_SELFCHECK=0 where the build's kernel has no Landlock ABI 3 (Cloud Build's workers): the Blender and cargo sandbox
# suites need it and fail there; the import suites that need no sandbox still run. On such a kernel the image refuses
# a Blender import and a Rust compile at run time (their probes).
ARG NATIVE_SELFCHECK=1
RUN REPO_ROOT=/repo node scripts/prepare.mjs && node scripts/rust-seed.mjs && rm -rf /repo && npm run selfcheck \
    && if [ "$NATIVE_SELFCHECK" != 0 ]; then npm run selfcheck:native; else npm run selfcheck:unsandboxed; fi
# The kernel contract's `ran` (src/main.ts): a release names the source build it built from (SOURCE_BUILD,
# local-host/threed-build.mjs), the build a checkout of the same source names, so a verdict here can be held to a local
# one (docs/deploy.md § the build a place runs). A Docker build outside a release names the hash of its source and
# vendored engine. Every instance of this image runs in the cloud (its places: docs/deploy.md § the 3D design service).
ARG SOURCE_BUILD=
RUN if [ -n "$SOURCE_BUILD" ]; then echo "$SOURCE_BUILD"; else find src vendor -type f | sort | xargs sha256sum | sha256sum | cut -c1-16 | sed 's/^/sha256:/'; fi > BUILD

# A Rust compile's scratch folder: writable at every place (/tmp); it starts as /app/rust-seed.
ENV PORT=8091 NODE_ENV=production COMMANDAGI_RUST_CACHE=/tmp/commandagi-rust KERNEL_PLACE=cloud
EXPOSE 8091

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8091)+'/healthz').then(r=>r.text()).then(t=>process.exit(t==='ok'?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]

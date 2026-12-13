# A simulation session in a container (server.mjs; docs/formats.md § where a session runs). Reason for a container: the
# scene needs more memory than a Worker's isolate gives (128 MB for the script, Rapier's WebAssembly and the heap), and
# one world's state is one engine, so it cannot be split to fit. The planner sends a scene here only when its estimate
# passes what a Durable Object holds (packages/domain/world/sim-needs.js PLACES).
#
# Node and the repository's adapters and domain packages, which have no dependencies of their own, with Rapier.
# The build context is the repository's root.
#
# linux/amd64, built on an arm64 machine under QEMU, where Node crashes: the one package is installed in a stage on the
# builder's own CPU (Rapier is JavaScript and WebAssembly, the same on every CPU) and copied in.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS deps
WORKDIR /repo
RUN npm install --no-save --no-audit --no-fund --prefix /repo @dimforge/rapier3d-compat@0.19.3 \
 && rm -f /repo/package.json /repo/package-lock.json

FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /repo
COPY --from=deps /repo/node_modules /repo/node_modules
COPY packages/domain/world /repo/packages/domain/world
COPY packages/runtime/adapters /repo/packages/runtime/adapters
COPY packages/runtime/local-host/websocket.mjs /repo/packages/runtime/local-host/websocket.mjs
COPY deployments/workloads/sessions/sim-session/server.mjs /repo/deployments/workloads/sessions/sim-session/server.mjs
# Optional 3D document scene module: mount or copy a design-scene.mjs beside server.mjs or set COMMANDAGI_DESIGN_SCENE.
ENV PORT=8080 NODE_ENV=production
EXPOSE 8080
CMD ["node", "/repo/deployments/workloads/sessions/sim-session/server.mjs"]

# The flow kernel's cloud place (`FlowSolver`, the engineering worker; docs/engineering.md § the flow kernel in the
# cloud): OpenFOAM behind the kernel contract (packages/domain/world/kernels.js; docs/local-platform.md § kernels), its
# main.mjs behind the job door (deployments/workloads/kernels/fea/jobs.py), one solve a container.
# Reason for a container: OpenFOAM (blockMesh, snappyHexMesh, simpleFoam) is native code with no WASM build, and one
# solve meshes and iterates for minutes at three levels, with a case's mesh and fields of hundreds of MB on disk.
# standard-4 (4 vCPU, 12 GiB, 20 GB): a case whose estimate passes 12 GiB is refused with the estimate (FLOW_MAX_BYTES).
# It runs a caller's case, so it holds no credential and reaches no network: its one output is its answer.
# The build context is the repository's root (only what is copied goes in: Dockerfile.dockerignore).
#
# opencfd/openfoam-run is OpenCFD's own run image (Ubuntu, OpenFOAM v2606, amd64 and arm64): the solver this
# computer's flow kernel runs in a container (packages/runtime/local-host/flow.mjs). The case writer, the checks and
# the transport are that file, copied in unchanged: one implementation at both places, so a case cannot mean two things.
#
#   docker build -f deployments/workloads/kernels/flow/Dockerfile -t local/flow:latest .
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS node
FROM opencfd/openfoam-run:2606@sha256:4229997e74defb81548222d511b8e3b95b98305e5df41b8e88b031813fe47eeb

# Node 24 from the official image, not Ubuntu's `nodejs`: the kernel uses only node's stdlib, so the one binary is the
# whole runtime (glibc 2.36, older than the base's). Python 3 for the job door (standard library only).
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# Ubuntu from APT_MIRROR when the build names one (Cloud Build: the archive in Google's network, docs/deploy.md
# § container images, "apt"), every fetch tried 5 times, and the index read in the same step that installs.
ARG APT_MIRROR=
RUN for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do if [ -n "$APT_MIRROR" ] && [ -f "$f" ]; then \
      sed -i -e "s|http://archive.ubuntu.com/ubuntu|$APT_MIRROR|g" -e "s|http://security.ubuntu.com/ubuntu|$APT_MIRROR|g" "$f"; fi; done \
 && echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates python3-minimal \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# The flow kernel's one implementation and the pure modules it reads, at the paths flow.mjs's own imports need.
COPY packages/runtime/local-host/flow.mjs /app/packages/runtime/local-host/flow.mjs
COPY packages/domain/world/flow.js /app/packages/domain/world/flow.js
COPY packages/domain/world/dfm.js /app/packages/domain/world/dfm.js
COPY deployments/workloads/kernels/flow/main.mjs deployments/workloads/kernels/flow/selfcheck.mjs /app/
COPY deployments/workloads/kernels/fea/jobs.py /app/jobs.py

# 12 GiB less 1 GiB for the system, the job door and node: the bound of a case's estimate (flowCaseBytes).
ENV HOME=/tmp \
    PORT=8093 \
    NODE_ENV=production \
    FLOW_MAX_BYTES=11811160064 \
    JOB_SERVE='["node", "/app/main.mjs"]' \
    JOB_HEALTH=http://127.0.0.1:8093/healthz \
    JOB_FORWARD=http://127.0.0.1:8093 \
    SELFCHECK='["node", "/app/selfcheck.mjs"]'
EXPOSE 8080

# The base image's entrypoint is OpenFOAM's own launcher; this is the job door.
ENTRYPOINT []
CMD ["python3", "-I", "/app/jobs.py"]

# Fail the BUILD if the solver or the service cannot run: a real blockMesh + checkMesh case, then the contract's
# health and one refusal from the server.
RUN node selfcheck.mjs

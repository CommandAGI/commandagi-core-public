# The slicer kernel's image: its door (main.mjs) over an unmodified PrusaSlicer from Debian (AGPL §13: an entirely
# unmodified upstream binary, whose corresponding source is Debian's `slic3r-prusa` source package). One image for
# both places it runs: the engineering worker's `Slicer` container on Cloudflare (linux/amd64; docs/deploy.md § the
# engineering worker) and a computer's `commandagi slicer install` (packages/runtime/local-host/slicer.mjs, the
# computer's own architecture). Reason for a container: PrusaSlicer is a native program with no WebAssembly build.
#
# The build context is the repository's root (only this folder goes in: Dockerfile.dockerignore):
#   docker build -f deployments/workloads/kernels/slicer/Dockerfile -t commandagi-slicer .
#
# Built for linux/amd64 on an arm64 machine under QEMU: apt runs there, Node runs no step (it crashes under QEMU's
# amd64 emulation), so the selfcheck (selfcheck.mjs) runs after the build: on Cloudflare as the first request after
# the push, and `commandagi slicer install` runs it in the image it built.
#
# Debian's package lists are read on the builder's own CPU: under QEMU, trixie's signature checker (sqv) refuses every
# repository ("No good signature"). The `lists` stage fetches them with their signatures checked natively, for the
# target's architecture too; the image's apt installs from those lists, and checks each package by their hashes.
# The packages are one argument both stages read: BuildKit's layer cache (docs/deploy.md § container images) keeps
# the lists and the install as a pair, so a changed package fetches new lists, never a superseded file of old ones.
ARG PACKAGES="prusa-slicer ca-certificates"
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS node
FROM --platform=$BUILDPLATFORM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS lists
ARG TARGETARCH
ARG PACKAGES
RUN echo "lists for: $PACKAGES" && dpkg --add-architecture $TARGETARCH && apt-get -o Acquire::Retries=5 update
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
# Node 24 from the official image, not trixie's `nodejs` (Node 20): this binary (glibc 2.36) runs on trixie's newer
# glibc, and the service uses only Node's standard library.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=lists /var/lib/apt/lists /var/lib/apt/lists
ARG PACKAGES
RUN apt-get -o Acquire::Retries=5 install -y --no-install-recommends $PACKAGES \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY deployments/workloads/kernels/slicer/ /app/
ENV PORT=8092 \
    SLICER_BIN=prusa-slicer \
    SLICER_CONFIG_DIR=/app/config/ \
    NODE_ENV=production
EXPOSE 8092
CMD ["node", "main.mjs"]

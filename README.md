# CommandAGI Open Core

The open-source engines, kernels, hardware drivers, simulation runtime, local host,
workbench shell, and engineering editors of CommandAGI.

## Layout

- `packages/domain/` — 2D/3D CAD cores (`2d-core`, `3d-core`), CAM/slicing/nesting (`fab`),
  document & code-part runtime (`document`), shared primitives (`primitives`), world–device–run
  ontology & simulation engines (`world`), units, time, geo, lenses, importers.
- `packages/kernels/` — `smlib-fork` (Apache-2.0 B-rep kernel), `polygon-core`, `audio-core`,
  plus `gcs-core` (LGPL-2.1-or-later submodule).
- `packages/runtime/` — `local-host` (local MCP host, standing grants, hardware drivers),
  `adapters`, `computer` (`@commandagi/computer`), `host-core`, `fs-core`, `git-core`,
  `shell-core`, `opcua-client`, `speech`.
- `packages/appkit/` & `packages/applets/` — the local-first Workbench shell, UI kit,
  and engineering/creative editors (`3d-design`, `eda`, `code`, `draw`, `paint`, `docs`, `sheets`,
  `decks`, `data`, `music`, `video`, `worldview`, `evals`, `model-training`, ...).
- `deployments/clients/` — `@commandagi/host` CLI, `computer-host-daemon`, Electron desktop,
  Expo mobile, Chrome extension.
- `deployments/workloads/` — standalone local container recipes for `sim-session`, FEA/flow/physics/slicer
  kernels, perception/VLA processors, and local desktop/browser runtimes.

## Quickstart

```sh
git clone --recurse-submodules https://github.com/CommandAGI/commandagi-core-public.git
cd commandagi-core-public
pnpm install
```

## License

Root license is **MIT** (`LICENSE`). Per-package permissive notices and copyleft submodules are
documented in [`ATTRIBUTION.md`](ATTRIBUTION.md).

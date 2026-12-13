# Attribution & Per-Package Licenses

The root license of `CommandAGI/commandagi-core-public` is **MIT** (`LICENSE`, Copyright (c) 2026 COMMANDAGI INC.).
Specific packages, patches, and submodules carry their own explicit upstream licenses and notices listed below.

## Mixed Per-Package Permissive / Attribution Licenses (In-Tree)

| Path | License | Upstream / Notice |
| --- | --- | --- |
| `packages/kernels/smlib-fork/` | **Apache-2.0** (with MIT `smlibpy`) | NVIDIA Omniverse `usd-brep`, `awv-informatik/smlibpy`, `tangency-labs/smlib`. See `packages/kernels/smlib-fork/LICENSE` and `NOTICE`. |
| `patches/manifold-3d@3.5.1.patch` | **Apache-2.0** | Patch against upstream `manifold-3d`. |
| `packages/domain/3d-core/makehuman/` | **CC0-1.0** + **CC-BY-4.0** | MakeHuman / MPFB2 base assets (CC0-1.0) and TotalSegmentator v2 `thorax-ribs.json.gz` (CC-BY-4.0). See `packages/domain/3d-core/makehuman/data/NOTICE.md`. |
| `packages/kernels/audio-core/` | **MIT** + **CC0-1.0** + **CC-BY-3.0 / CC-BY-4.0** | Sampled instruments and recordings; see `packages/kernels/audio-core/fixtures/recordings/README.md` and source file headers. |
| `packages/domain/world/` | **MIT** + Public Domain data | Natural Earth 5.1.1 (Public Domain); see `packages/domain/world/NOTICE`. |

## License-Isolated Copyleft / Share-Alike Submodules

Kept in separate public repositories and mounted as git submodules so the MIT core tree never misrepresents copyleft or share-alike contents:

| Submodule Path | Repository | License |
| --- | --- | --- |
| `packages/kernels/gcs-core` | `CommandAGI/commandagi-gcs-core` | **LGPL-2.1-or-later** (FreeCAD PlaneGCS WASM) |
| `packages/domain/kicad-library` | `CommandAGI/commandagi-kicad-library` | **CC-BY-SA-4.0** (KiCad 10.0.6 footprints & symbols) |

## Container Build Recipes

Dockerfiles under `deployments/workloads/{kernels,processors}/` are MIT-licensed build recipes.
Building container images from `kernels/fea`, `kernels/flow`, `kernels/slicer`, or `processors/video-object-indexer`
installs upstream copyleft tools (CalculiX GPL-2.0, OpenFOAM GPL-3.0, PrusaSlicer AGPL-3.0, Ultralytics AGPL-3.0);
if you redistribute built container images, comply with those upstream licenses.

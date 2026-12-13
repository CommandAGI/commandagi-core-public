# NVIDIA SimReady asset `chair_office_amf_black_a01`

These files are NVIDIA's SimReady asset `chair_office_amf_black_a01` (a black office chair), byte for byte, from
the Hugging Face dataset `nvidia/simready-assets`. Downloaded 2026-11-21:

https://huggingface.co/datasets/nvidia/simready-assets/tree/main/chair_office_amf_black_a01

**Credit:** © NVIDIA Corporation. Licensed under Creative Commons Attribution 4.0 International
(CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). `LICENSE.txt` is the licence the dataset ships in the
asset's `.metadata/` folder, and `com.nvidia.simready.packaging.json` is the asset's packaging file
(`"license": "CC-BY-4.0"`). The files are not changed.

| File | Form | SHA-256 |
| --- | --- | --- |
| `sm_chair_office_amf_black_a01_01.usd` | binary crate (USDC), the root layer | `6479861d24d982a380d9e3b97b19ce4302ab4a28c215576abde4175aaf6f1db5` |
| `payloads/geometries.usd` | binary crate (USDC), the mesh and its four GeomSubsets | `0d3023af60013d4ef4c548262bfbd17454afa1eec1ab3a36bff983b8551f1182` |
| `payloads/base.usda` | text | `b15befc9f1e2cbf0e8032467f34475bb0ecf8c86cf34c9ea4c1fa1e21c51b71b` |
| `payloads/instances.usda` | text | `b9615546995f746db6d027266b4472816c7e92f8761082ba3e9ca857a18e6e84` |
| `payloads/materials.usda` | text | `b034812966a6f077afeaa35f5e7842a17a2a0bab582cee8a6389f59e187b4158` |
| `payloads/Physics/physics.usda` | text | `c8f0411d3fac40819fd5e076e634ec8c3248d36c7c94b715d3a75ac33bc23db2` |
| `payloads/PhysX/enabled.usda` | text, the PhysX = Enabled variant's payload | `4a70979d80396ef1bc88cc83c2804773917f7e7cc02a4e055078b7912a4378fc` |
| `payloads/PhysX/disabled.usda` | text | `953fb7e6f35b4a8dd03898533080a3b9122c15b8147f3140fa1e0f214c155534` |
| `payloads/MuJoCo/disabled.usda` | text | `953fb7e6f35b4a8dd03898533080a3b9122c15b8147f3140fa1e0f214c155534` |
| `payloads/Newton/disabled.usda` | text | `953fb7e6f35b4a8dd03898533080a3b9122c15b8147f3140fa1e0f214c155534` |
| `payloads/instances_physx.usda` | text, the instances the PhysX payload references | `829558ce75cbd28e4cabf0934d43e4c9320e8f64d9548cd65b6d58af250fb6eb` |

The hashes are the Hub's LFS object ids (its tree API, read 2026-11-21) and the files' own SHA-256.

Left out: the textures (`Textures/*.png`, 0.5–8.4 MB each; the tests answer every PNG with a small one), the MDL
modules and their copies of the textures (`source_assets/`), the thumbnails, and the payloads of the variants the
root does not select (`MuJoCo/enabled.usda`, `Newton/enabled.usda`, `instances_mujoco.usda`,
`instances_newton.usda`).

Why it is here: the root crate's PATHS section holds 29 path indices and encodes 28 paths. OpenUSD decodes the
paths by the encoded count; three's `USDCParser` decoded them by the table's, so every prim was at a wrong path, no
payload was requested, and the import said "no Mesh prims". `usdCrate.ts` (`CrateParser`) reads them as OpenUSD
does.

OpenUSD 26.11 (`usd-core` 26.11 from PyPI) composes this asset to 1 mesh, 32,253 triangles, and bounds from
(-269.859, -286.141, 0.000) mm to (269.859, 286.142, 809.605) mm. Its faces are bound to four materials by
`materialBind` GeomSubsets (painted black metal, rough black plastic, black fabric, grainy black plastic: 12,288,
5,056, 5,251 and 9,658 triangles), and its one rigid body's collider declares 7.449253 kg with the SDF
approximation. `usdComposition.test.ts` holds the importer to these numbers.

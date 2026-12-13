# NVIDIA SimReady asset `accessory_eyeglasses_a01`

These files are NVIDIA's SimReady asset `accessory_eyeglasses_a01` (a pair of eyeglasses), byte for byte,
from the Hugging Face dataset `nvidia/simready-assets`. Downloaded 2026-10-30:

https://huggingface.co/datasets/nvidia/simready-assets/tree/main/accessory_eyeglasses_a01

**Credit:** © NVIDIA Corporation. Licensed under Creative Commons Attribution 4.0 International
(CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). `LICENSE.txt` is the licence the dataset ships
in the asset's `.metadata/` folder. The files are not changed.

| File | Form | SHA-256 |
| --- | --- | --- |
| `sm_accessory_eyeglasses_a01_01.usd` | binary crate (USDC), the root layer | `d19ac20db9d37d21d8e5032037592b7fb1cd5e643d2b16511de7eb5b84ddb586` |
| `payloads/geometries.usd` | binary crate (USDC), the four meshes | `2c9587e5cc40bc0fb5d14c80be9a3034c232f2dd1a4f0ca8dd2303ee69109167` |
| `payloads/base.usda` | text | `73b9d0b57686a628d76b7a46bcedd93fa1b991a03a26df1a1309a76dfba3a3dc` |
| `payloads/instances.usda` | text | `e73cd766248caa97a0f7bb563f60786c186ce600cdfc71d65907eb476740bf87` |
| `payloads/materials.usda` | text | `5acfa20a01ba88314191f34c8b07fd02dbfe264f10722cab6448ca66033e02f8` |
| `payloads/Physics/physics.usda` | text | `b5434f127d3d2dd5ca3f963218b07004e61e3690b2323fbdcc2402dd5fdf5ebf` |
| `payloads/PhysX/enabled.usda` | text, the PhysX = Enabled variant's payload | `a14e63c90a3b509c5f703790a69e11545706fa82f1bd6fc196c8c96943d8a941` |
| `payloads/PhysX/disabled.usda` | text | `031010902a5ef099fd526d96d1cea50d999b51098cfb6274afb23404058eb68a` |
| `payloads/MuJoCo/disabled.usda` | text | `031010902a5ef099fd526d96d1cea50d999b51098cfb6274afb23404058eb68a` |
| `payloads/Newton/disabled.usda` | text | `031010902a5ef099fd526d96d1cea50d999b51098cfb6274afb23404058eb68a` |
| `payloads/instances_physx.usda` | text, the instances the PhysX payload references | `410d82f841769abd757178334660c17587155cd3c6e0fcf63827c4e5dc9a6f5a` |

The hashes are the Hub's LFS object ids (`tests/workbench/fixtures/simready/hub-tree.json`).

Left out: the textures (`Textures/*.png`, 1.6–33 MB each; the tests supply a small PNG through the
reader, and a generated 33 MB one for the texture cap), the MDL modules, the thumbnails, and the payloads of the
variants the root does not select (`MuJoCo/enabled.usda`, `Newton/enabled.usda`, `instances_mujoco.usda`,
`instances_newton.usda`). The root selects MuJoCo = Disabled, Newton = Disabled and PhysX = Enabled; a test that
selects PhysX = Disabled from a stronger layer reads `PhysX/disabled.usda`.

OpenUSD 26.11 (`usd-core` 26.11 from PyPI) composes this asset to 4 meshes, 42,168 triangles, and bounds from
(-96.072, -87.161, 0.106) mm to (48.508, 87.160, 57.030) mm, with PhysX = Enabled or Disabled. With PhysX =
Enabled its four colliders author `physics:approximation = "sdf"`; with Disabled they author none. The rigid bodies'
mass properties and the three physics materials (density 2700, 950 and 2500 kg/m³) come from `Physics/physics.usda`,
the sublayer of `base.usda`. `usdComposition.test.ts` holds the importer to these numbers.

# splat fixtures

`bridgeway-2017-tile-1_-1-level3.ply` is a standard 3D Gaussian splatting PLY (binary little-endian; `x y z`,
`f_dc_0..2`, `f_rest_0..44`, `opacity`, `scale_0..2`, `rot_0..3`) of 196 splats of a real outdoor place: Bridgeway at
El Portal, Sausalito, California, photographed on 2017-03-21.

- **What it is.** Tile `-1_-1` at level 3 (merge cells of 4 m) of the capture `sausalito-bridgeway-2017`
  (`cloud://home/user-commandagi/assets/matrix/captures/sausalito-bridgeway-2017/`). Its axes are that capture's ENU
  frame, metres east, north and up of 37.8564° N, 122.4796° W (`capture.json` `origin`). SH degree 3.
- **How it was made.** The capture was trained with gsplat 1.5.3 from 23 KartaView street photos
  (docs/worlds-and-runs.md § the Matrix's captured places). This file was written on 2026-11-06 by
  gsplat 1.5.3's own exporter (`gsplat.export_splats(..., format="ply")`, PyTorch 2.15.0 CPU) from that tile's splats as
  the 3D app's `.spz` reader (`io/splatCompressed.ts` `parseSpzRaw`) reads them: the DC term as (colour − 0.5) / C0, the
  opacity as its logit, the scales as their logarithm. sha256
  `61561260d38f3bea470a0d652d912c77e2683ab425ed7d9c95a954c44236e46b`.
- **Licence.** CC BY-SA 4.0. Street photos © KartaView contributors, CC BY-SA 4.0 (sequences 57649 and 57659,
  https://kartaview.org/details/57649, terms read at https://kartaview.org/terms); the splats, an adaptation, trained by
  CommandAGI and shared under CC BY-SA 4.0 too.
- **Read by** `../ply-splat.test.ts` (the header and the splats) and `../../ui/ui/splatCaptures.test.ts` (the viewer
  mounts it as a captured place).

"""Fused point cloud → collision mesh (make a capture *walkable*).

The point cloud (`cloud.py`) is a visualisation asset; a simulator needs a **collision surface**. This
module turns the fused cloud into a watertight-ish triangle mesh and — crucially — into a set of
**convex hulls**. Our engine (Rapier, runtime/adapters/sim-engine.js; a simulation on a thread adds the room as one mesh, world/sim-capture.js) runs a moving
body's collider as a convex hull, and so does MuJoCo when a scene is exported to it (MJCF). A single
convex hull of a concave room (walls + floor + a doorway) is its bounding blob: you could not walk
*into* the room. So a concave scene is broken into MANY convex pieces (convex decomposition); the
union of their hulls approximates the true concave surface, and each piece is its own STL.

The simulation host loads the published STL as one fixed body, turned from this camera frame (y down)
to its Z-up frame (docs/formats.md § simulations, "In the cloud").

Pipeline (each stage degrades honestly — a missing heavy dep yields a status reason, never a crash):

  1. **Surface reconstruction** (open3d): Poisson by default, Ball-Pivoting fallback. No open3d →
     `{ ok: False, status.reason }` and the caller keeps shipping the raw point cloud.
  2. **Convex decomposition** (CoACD, `import coacd`): the concave mesh → a list of convex parts.
     No CoACD → a single convex hull of the whole mesh (open3d), or, if even that fails, the raw
     decimated mesh as one part. Each fallback is reported in `status.reason`.
  3. **Decimation** to a triangle budget (open3d quadric decimation) so the collider stays cheap.
  4. **Export** one binary STL per convex part (`collider.stl`, or `collider_000.stl` … for a
     decomposition). STL writing is dependency-free (numpy), so export works even when the merge for
     the live channel is all that's wanted.

`build_collider(...)` returns `{ ok, stlPath | stlPaths, tris, hulls, status: { reason? } }`.
"""

from __future__ import annotations

import struct
from pathlib import Path
from typing import Any

import numpy as np

from .cloud import PointCloud


# ── honest-degrade probes ─────────────────────────────────────────────────────


def open3d_available() -> bool:
    return _open3d_reason() is None


def _open3d_reason() -> str | None:
    try:
        import open3d  # noqa: F401
    except Exception as exc:  # pragma: no cover - environment dependent
        return f"open3d not installed ({exc})"
    return None


def coacd_available() -> bool:
    return _coacd_reason() is None


def _coacd_reason() -> str | None:
    try:
        import coacd  # noqa: F401
    except Exception as exc:  # pragma: no cover - environment dependent
        return f"coacd not installed ({exc})"
    return None


def available() -> bool:
    """The collider stage as a whole is available iff surface reconstruction (open3d) is."""
    return open3d_available()


def unavailable_reason() -> str | None:
    return _open3d_reason()


# ── binary STL (dependency-free) ──────────────────────────────────────────────


def _tri_normals(v: np.ndarray, f: np.ndarray) -> np.ndarray:
    a = v[f[:, 0]]
    b = v[f[:, 1]]
    c = v[f[:, 2]]
    n = np.cross(b - a, c - a)
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    ln[ln == 0] = 1.0
    return (n / ln).astype("<f4")


def encode_stl(v: np.ndarray, f: np.ndarray) -> bytes:
    """Binary STL for a (V,3) vertex / (F,3) triangle mesh. 80B header · uint32 count · 50B/tri."""
    v = np.asarray(v, dtype="<f4")
    f = np.asarray(f, dtype=np.int64)
    if f.size == 0:
        f = np.zeros((0, 3), dtype=np.int64)
    normals = _tri_normals(v, f) if f.shape[0] else np.zeros((0, 3), dtype="<f4")
    out = bytearray()
    out += b"CAGI scene-splat collider".ljust(80, b"\0")
    out += struct.pack("<I", f.shape[0])
    for i in range(f.shape[0]):
        out += normals[i].tobytes()
        out += v[f[i, 0]].astype("<f4").tobytes()
        out += v[f[i, 1]].astype("<f4").tobytes()
        out += v[f[i, 2]].astype("<f4").tobytes()
        out += struct.pack("<H", 0)
    return bytes(out)


def write_stl(path: Path, v: np.ndarray, f: np.ndarray) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encode_stl(v, f))
    return path


def merge_parts_stl(parts: list[tuple[np.ndarray, np.ndarray]]) -> bytes:
    """Merge convex parts into one STL blob (for the live display channel — order-preserving)."""
    verts: list[np.ndarray] = []
    faces: list[np.ndarray] = []
    offset = 0
    for v, f in parts:
        v = np.asarray(v, dtype=np.float32)
        f = np.asarray(f, dtype=np.int64)
        verts.append(v)
        faces.append(f + offset)
        offset += v.shape[0]
    if not verts:
        return encode_stl(np.zeros((0, 3), np.float32), np.zeros((0, 3), np.int64))
    return encode_stl(np.concatenate(verts, 0), np.concatenate(faces, 0))


# ── reconstruction + decomposition ────────────────────────────────────────────


def _reconstruct_open3d(xyz: np.ndarray, rgb: np.ndarray | None, *, depth: int, voxel: float | None):
    """Point cloud → (vertices, triangles) via Poisson, Ball-Pivoting fallback. Assumes open3d."""
    import open3d as o3d

    pcd = o3d.geometry.PointCloud()
    pcd.points = o3d.utility.Vector3dVector(np.asarray(xyz, dtype=np.float64))
    if rgb is not None and len(rgb):
        pcd.colors = o3d.utility.Vector3dVector(np.clip(np.asarray(rgb, np.float64) / 255.0, 0, 1))
    if voxel and voxel > 0:
        pcd = pcd.voxel_down_sample(voxel_size=voxel)
    # Normals are required by both reconstructors.
    diag = np.linalg.norm(np.asarray(pcd.get_max_bound()) - np.asarray(pcd.get_min_bound())) or 1.0
    pcd.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=diag * 0.02, max_nn=30))
    pcd.orient_normals_consistent_tangent_plane(20)

    mesh = None
    used = ""
    try:
        mesh, densities = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(pcd, depth=depth)
        # Trim the low-density (extrapolated bubble) vertices Poisson invents beyond the samples.
        dens = np.asarray(densities)
        if dens.size:
            keep = dens > np.quantile(dens, 0.08)
            mesh.remove_vertices_by_mask(~keep)
        used = "poisson"
    except Exception:
        mesh = None
    if mesh is None or len(mesh.triangles) == 0:
        radii = [diag * r for r in (0.01, 0.02, 0.04)]
        mesh = o3d.geometry.TriangleMesh.create_from_point_cloud_ball_pivoting(
            pcd, o3d.utility.DoubleVector(radii)
        )
        used = "ball_pivoting"
    mesh.remove_degenerate_triangles()
    mesh.remove_duplicated_vertices()
    mesh.remove_duplicated_triangles()
    mesh.remove_non_manifold_edges()
    v = np.asarray(mesh.vertices, dtype=np.float64)
    f = np.asarray(mesh.triangles, dtype=np.int64)
    return v, f, used, mesh


def _decimate_open3d(mesh, max_tris: int):
    import open3d as o3d  # noqa: F401

    if len(mesh.triangles) > max_tris > 0:
        mesh = mesh.simplify_quadric_decimation(int(max_tris))
        mesh.remove_degenerate_triangles()
    return np.asarray(mesh.vertices, np.float64), np.asarray(mesh.triangles, np.int64), mesh


def _convex_hull_open3d(v: np.ndarray, f: np.ndarray):
    import open3d as o3d

    m = o3d.geometry.TriangleMesh()
    m.vertices = o3d.utility.Vector3dVector(v)
    m.triangles = o3d.utility.Vector3iVector(f)
    hull, _ = m.compute_convex_hull()
    return np.asarray(hull.vertices, np.float64), np.asarray(hull.triangles, np.int64)


def _decompose_coacd(v: np.ndarray, f: np.ndarray, *, threshold: float) -> list[tuple[np.ndarray, np.ndarray]]:
    import coacd

    mesh = coacd.Mesh(np.asarray(v, np.float64), np.asarray(f, np.int32))
    parts = coacd.run_coacd(mesh, threshold=threshold)
    out: list[tuple[np.ndarray, np.ndarray]] = []
    for part in parts:
        pv, pf = part
        out.append((np.asarray(pv, np.float64), np.asarray(pf, np.int64)))
    return out


# ── public entrypoint ─────────────────────────────────────────────────────────


def build_collider(
    source: PointCloud | tuple[np.ndarray, np.ndarray],
    *,
    out_dir: str | Path = "collider",
    basename: str = "collider",
    max_tris: int = 40_000,
    decompose: bool = True,
    coacd_threshold: float = 0.05,
    poisson_depth: int = 9,
    voxel: float | None = None,
    min_points: int = 200,
) -> dict[str, Any]:
    """Build a collision mesh from a fused point cloud.

    `source` is a `PointCloud` (uses `.display_arrays()`) or a `(xyz, rgb)` tuple. Returns
    `{ ok, stlPath|stlPaths, tris, hulls, status: { reason? }, ... }`. Every heavy dependency
    (open3d, CoACD) degrades honestly — an absent dep sets `ok=False` (no reconstruction) or
    reports the fallback in `status.reason` (no decomposition), never raising.
    """
    out_dir = Path(out_dir)

    # Pull xyz/rgb from either a PointCloud or a raw tuple.
    if isinstance(source, PointCloud):
        xyz, rgb = source.display_arrays()
    else:
        xyz, rgb = source
        xyz = np.asarray(xyz, np.float64)
        rgb = None if rgb is None else np.asarray(rgb)

    result: dict[str, Any] = {"ok": False, "stlPath": None, "stlPaths": [], "tris": 0, "hulls": 0, "status": {}}

    if xyz is None or xyz.shape[0] < min_points:
        result["status"]["reason"] = f"too few points ({0 if xyz is None else xyz.shape[0]} < {min_points})"
        return result

    reason = _open3d_reason()
    if reason is not None:
        # No surface reconstruction available — honest-degrade, caller keeps shipping the raw cloud.
        result["status"]["reason"] = reason
        return result

    try:
        v, f, recon, mesh = _reconstruct_open3d(xyz, rgb, depth=poisson_depth, voxel=voxel)
    except Exception as exc:  # noqa: BLE001
        result["status"]["reason"] = f"reconstruction failed ({exc})"
        return result
    if f.shape[0] == 0:
        result["status"]["reason"] = f"reconstruction produced no triangles ({recon})"
        return result

    try:
        v, f, mesh = _decimate_open3d(mesh, max_tris)
    except Exception:
        pass  # decimation is best-effort; keep the full-res mesh.

    notes: list[str] = [f"reconstruction={recon}"]

    # Convex decomposition — the part that makes a concave room collidable as convex hulls.
    parts: list[tuple[np.ndarray, np.ndarray]]
    method = "raw"
    if decompose and coacd_available():
        try:
            parts = _decompose_coacd(v, f, threshold=coacd_threshold)
            method = "coacd"
        except Exception as exc:  # noqa: BLE001
            notes.append(f"coacd failed ({exc}); single convex hull")
            parts = [_convex_hull_open3d(v, f)]
            method = "convex_hull"
    elif decompose:
        notes.append(_coacd_reason() or "coacd unavailable")
        notes.append("fell back to a single convex hull (concave detail lost)")
        try:
            parts = [_convex_hull_open3d(v, f)]
            method = "convex_hull"
        except Exception:
            parts = [(v, f)]
            method = "raw"
    else:
        parts = [(v, f)]
        method = "raw"

    parts = [(pv, pf) for (pv, pf) in parts if pf.shape[0] > 0]
    if not parts:
        parts = [(v, f)]

    # Export one STL per convex part.
    stl_paths: list[str] = []
    total_tris = 0
    if len(parts) == 1:
        p = write_stl(out_dir / f"{basename}.stl", parts[0][0], parts[0][1])
        stl_paths.append(str(p))
        total_tris += int(parts[0][1].shape[0])
    else:
        for i, (pv, pf) in enumerate(parts):
            p = write_stl(out_dir / f"{basename}_{i:03d}.stl", pv, pf)
            stl_paths.append(str(p))
            total_tris += int(pf.shape[0])

    result.update(
        ok=True,
        stlPath=stl_paths[0] if len(stl_paths) == 1 else None,
        stlPaths=stl_paths,
        tris=total_tris,
        hulls=len(parts),
        method=method,
        points=int(xyz.shape[0]),
    )
    result["status"] = {"reason": "; ".join(notes)} if method != "coacd" else {"note": "; ".join(notes)}
    # Keep the parts around so callers can build a single merged STL for the live channel cheaply.
    result["_parts"] = parts
    return result


def collider_stl_bytes(build_result: dict[str, Any]) -> bytes | None:
    """One merged STL blob (all convex parts) for the live `collider` data channel."""
    parts = build_result.get("_parts")
    if not parts:
        return None
    return merge_parts_stl(parts)


# ── nav collider (instant, coarse, dependency-free) ───────────────────────────
#
# The **collide-on-cloud** fast path (docs/WORLD_MODELING.md §2a, docs/WORLDS.md "collide-on-splat"):
# a coarse collision surface built **directly from the fused point cloud in pure numpy** — no open3d,
# no CoACD — so a robot can *walk/navigate a freshly-captured place in seconds* (open navigation,
# coarse contact) while the high-fidelity CoACD mesh (`build_collider`) is still reconstructing. This
# is the ALWAYS-AVAILABLE tier: it degrades to nothing only on "too few points", never on a missing
# heavy dependency. Two approximations, both `{ok, stlPath, tris, method, status}`-shaped like
# `build_collider`:
#
#   * **heightfield** (default) — a top-down grid taking the highest point per cell → a terrain mesh.
#     Floor becomes a walkable slab; walls/obstacles poke up as tall columns. Cheapest; one mesh.
#   * **voxel** — axis-aligned boxes over occupied voxels (density-thresholded). Each box is convex,
#     so the union approximates a concave volume as convex hulls (merged into one coarse STL).


def _unit_box(lo: np.ndarray, hi: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """An axis-aligned box (8 verts, 12 tris) spanning [lo, hi] — a convex voxel occupancy cell."""
    x0, y0, z0 = float(lo[0]), float(lo[1]), float(lo[2])
    x1, y1, z1 = float(hi[0]), float(hi[1]), float(hi[2])
    v = np.array(
        [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
         [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
        dtype=np.float64,
    )
    f = np.array(
        [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
         [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]],
        dtype=np.int64,
    )
    return v, f


def _heightfield_part(xyz: np.ndarray, *, up_axis: int, up_sign: float, grid: int, floor_pct: float):
    """Top-down min/max grid → a heightfield terrain mesh (highest point per cell, floor-filled)."""
    axes = [0, 1, 2]
    axes.remove(up_axis)
    a_ax, b_ax = axes
    a = np.asarray(xyz[:, a_ax], np.float64)
    b = np.asarray(xyz[:, b_ax], np.float64)
    h = up_sign * np.asarray(xyz[:, up_axis], np.float64)  # orient so larger = higher
    amin, amax = float(a.min()), float(a.max())
    bmin, bmax = float(b.min()), float(b.max())
    aspan = max(amax - amin, 1e-6)
    bspan = max(bmax - bmin, 1e-6)
    grid = max(2, int(grid))
    ia = np.clip(((a - amin) / aspan * grid).astype(np.int64), 0, grid - 1)
    ib = np.clip(((b - bmin) / bspan * grid).astype(np.int64), 0, grid - 1)
    # Empty cells fall back to a robust floor level (a low percentile of heights) so there are no holes.
    floor = float(np.quantile(h, float(np.clip(floor_pct, 0.0, 100.0)) / 100.0))
    height = np.full(grid * grid, floor, dtype=np.float64)
    np.maximum.at(height, ia * grid + ib, h)
    height = height.reshape(grid, grid)
    # A vertex at each cell centre; the up-coordinate is the cell height mapped back to world frame.
    ca = amin + (np.arange(grid) + 0.5) / grid * aspan
    cb = bmin + (np.arange(grid) + 0.5) / grid * bspan
    A, B = np.meshgrid(ca, cb, indexing="ij")
    verts = np.zeros((grid * grid, 3), np.float64)
    verts[:, a_ax] = A.reshape(-1)
    verts[:, b_ax] = B.reshape(-1)
    verts[:, up_axis] = (height * up_sign).reshape(-1)  # coord = h / up_sign, and up_sign is ±1
    # Two triangles per grid quad.
    ii, jj = np.meshgrid(np.arange(grid - 1), np.arange(grid - 1), indexing="ij")
    v00 = (ii * grid + jj).reshape(-1)
    v10 = ((ii + 1) * grid + jj).reshape(-1)
    v01 = (ii * grid + (jj + 1)).reshape(-1)
    v11 = ((ii + 1) * grid + (jj + 1)).reshape(-1)
    f = np.concatenate(
        [np.stack([v00, v10, v11], axis=1), np.stack([v00, v11, v01], axis=1)], axis=0
    ).astype(np.int64)
    return verts, f


def _voxel_parts(xyz: np.ndarray, *, voxel: float, min_pts: int, max_boxes: int):
    """Occupied voxels (≥ min_pts points) → one convex box each; density-thresholded, box-count-capped."""
    mins = xyz.min(0)
    idx = np.floor((xyz - mins) / voxel).astype(np.int64)
    uniq, counts = np.unique(idx, axis=0, return_counts=True)
    keep = counts >= max(1, int(min_pts))
    cells = uniq[keep]
    kept_counts = counts[keep]
    if cells.shape[0] > max_boxes:
        # Bound cost: keep the densest voxels (most-observed surface).
        order = np.argsort(kept_counts)[::-1][:max_boxes]
        cells = cells[order]
    return [_unit_box(mins + cell * voxel, mins + (cell + 1) * voxel) for cell in cells]


def build_nav_collider(
    source: PointCloud | tuple[np.ndarray, np.ndarray],
    *,
    out_dir: str | Path = "collider",
    basename: str = "nav",
    method: str = "heightfield",
    up_axis: int = 1,
    up_sign: float = -1.0,
    grid: int = 96,
    floor_pct: float = 2.0,
    voxel: float | None = None,
    min_points_per_voxel: int = 1,
    max_boxes: int = 20_000,
    min_points: int = 50,
) -> dict[str, Any]:
    """Coarse, **instant** nav collider straight from the fused cloud — the CPU-only always-available tier.

    Pure numpy (no open3d / CoACD), so a captured place is walkable in seconds while `build_collider`'s
    high-fidelity CoACD mesh reconstructs. `method="heightfield"` (default) emits a single top-down
    terrain mesh; `method="voxel"` emits density-thresholded axis-aligned boxes merged into one coarse
    STL. Camera clouds have the vertical axis on **Y pointing down**, hence the `up_axis=1, up_sign=-1`
    default (smaller y = higher). Returns the same shape as `build_collider`
    (`{ok, stlPath, stlPaths, tris, hulls, method, status, ...}`); the only failure is "too few points".
    """
    out_dir = Path(out_dir)
    if isinstance(source, PointCloud):
        xyz, _rgb = source.display_arrays()
    else:
        xyz, _rgb = source
        xyz = None if xyz is None else np.asarray(xyz, np.float64)

    result: dict[str, Any] = {
        "ok": False, "stlPath": None, "stlPaths": [], "tris": 0, "hulls": 0,
        "method": f"nav-{method}", "status": {},
    }

    if xyz is None or xyz.shape[0] < min_points:
        result["status"]["reason"] = f"too few points ({0 if xyz is None else xyz.shape[0]} < {min_points})"
        return result
    xyz = np.asarray(xyz, np.float64)
    xyz = xyz[np.isfinite(xyz).all(axis=1)]
    if xyz.shape[0] < min_points:
        result["status"]["reason"] = f"too few finite points ({xyz.shape[0]} < {min_points})"
        return result

    try:
        if method == "voxel":
            if voxel is None or voxel <= 0:
                extent = float(np.max(xyz.max(0) - xyz.min(0)))
                voxel = max(extent / 48.0, 1e-3)
            parts = _voxel_parts(xyz, voxel=voxel, min_pts=min_points_per_voxel, max_boxes=max_boxes)
            note = f"voxel={voxel:.3f} boxes={len(parts)}"
        else:
            method = "heightfield"
            v, f = _heightfield_part(xyz, up_axis=up_axis, up_sign=up_sign, grid=grid, floor_pct=floor_pct)
            parts = [(v, f)]
            note = f"grid={grid} up_axis={up_axis} up_sign={int(up_sign)}"
    except Exception as exc:  # noqa: BLE001
        result["status"]["reason"] = f"nav collider failed ({exc})"
        return result

    parts = [(pv, pf) for (pv, pf) in parts if pf.shape[0] > 0]
    if not parts:
        result["status"]["reason"] = "empty nav mesh (no occupied cells)"
        return result

    # A nav collider is a single coarse STL — a voxel decomposition merges its boxes rather than
    # littering the disk with hundreds of tiny files.
    if len(parts) == 1:
        p = write_stl(out_dir / f"{basename}.stl", parts[0][0], parts[0][1])
    else:
        p = Path(out_dir) / f"{basename}.stl"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(merge_parts_stl(parts))
    total_tris = sum(int(pf.shape[0]) for _, pf in parts)

    result.update(
        ok=True,
        stlPath=str(p),
        stlPaths=[str(p)],
        tris=total_tris,
        hulls=len(parts),
        method=f"nav-{method}",
        points=int(xyz.shape[0]),
    )
    result["status"] = {"note": note}
    result["_parts"] = parts
    return result

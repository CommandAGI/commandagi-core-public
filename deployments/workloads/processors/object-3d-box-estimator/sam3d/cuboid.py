"""7-DoF cuboid fitting — the PRIMARY 3D path (deterministic geometry, v0).

The product target is 3D bounding-box coordinate estimation — (x, y, z, w, h, l, yaw) in the
camera frame — not mesh reconstruction. Per detected object each frame:

  1. masked depth → dominant-mode depth band (histogram) + 3% tail trim,
  2. pinhole back-projection through K,
  3. support-plane (floor/table) removal via full-frame RANSAC + largest spatial cluster
     (grid/voxel connected components — no sklearn, no open3d),
  4. gravity-aligned PCA box fit: robust quantile extents (p04–p96, never min/max),
     yaw from horizontal PCA, gravity from the RANSAC plane normal when present,
  5. class-prior amodal correction for underconstrained axes (the visible cloud is the
     VISIBLE box, not the object box) — corrected axes are flagged, never silent,
  6. alpha-beta temporal tracking with per-field uncertainty derived from innovation +
     point count + depth spread.

Pure numpy — no torch, no open3d, no sklearn. Conventions (also in README):
  camera frame: +x right, +y down, +z forward, meters.
  dims = [w, h, l]: h = vertical extent (along gravity), l = extent along the yaw axis
    (the major horizontal PCA axis), w = the remaining horizontal extent.
  yaw: rotation of the l-axis about gravity, radians in [-pi/2, pi/2) (boxes are
    180°-symmetric), measured in the fixed horizontal basis of `_horizontal_basis`.
  sigma: 1-sigma uncertainties ordered [x, y, z, w, h, l, yaw].
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

# ---------------------------------------------------------------------------- tuning constants

MIN_PTS = 40  # below this we refuse to emit a box (honest > confident)
MAX_OBJECT_PIXELS = 15_000  # subsample cap per object mask
PLANE_SAMPLE_PTS = 6_000  # full-frame plane RANSAC budget
PLANE_RANSAC_ITERS = 160
PLANE_MIN_INLIER_FRAC = 0.15
PLANE_MAX_TILT_DEG = 55.0  # plane counts as "support" (floor/table) only if near camera-down
EXTENT_QLO, EXTENT_QHI = 0.04, 0.96  # robust quantile extents (NOT min/max)
EXTENT_CORRECTION = 1.06  # quantile-range shrinkage compensation (~uniform coverage)
DEPTH_TRIM = 0.03  # drop top/bottom 3% depth outliers inside the mode band
AMODAL_BLEND = 0.7  # weight of the class prior on an underconstrained axis
BBOX_ONLY_CONF = 0.45  # confidence multiplier when only a 2D bbox (no mask) is available

# Typical metric dims (w, h, l) in meters for common COCO classes — used ONLY to correct
# underconstrained axes (amodal), and the correction is always flagged.
CLASS_PRIORS: dict[str, tuple[float, float, float]] = {
    "person": (0.5, 1.7, 0.5),
    "bicycle": (0.6, 1.1, 1.8),
    "car": (1.85, 1.5, 4.5),
    "motorcycle": (0.8, 1.1, 2.1),
    "bus": (2.5, 3.0, 12.0),
    "truck": (2.4, 2.8, 7.0),
    "chair": (0.55, 0.9, 0.55),
    "couch": (0.95, 0.85, 1.9),
    "bed": (1.6, 0.6, 2.1),
    "dining table": (1.0, 0.75, 1.6),
    "toilet": (0.4, 0.75, 0.65),
    "tv": (0.15, 0.65, 1.1),
    "laptop": (0.24, 0.23, 0.34),
    "keyboard": (0.15, 0.04, 0.45),
    "mouse": (0.06, 0.04, 0.11),
    "cell phone": (0.08, 0.05, 0.16),
    "microwave": (0.35, 0.3, 0.5),
    "oven": (0.6, 0.9, 0.65),
    "sink": (0.5, 0.3, 0.6),
    "refrigerator": (0.7, 1.8, 0.75),
    "book": (0.16, 0.04, 0.24),
    "bottle": (0.08, 0.26, 0.08),
    "cup": (0.09, 0.11, 0.09),
    "bowl": (0.15, 0.07, 0.15),
    "potted plant": (0.3, 0.45, 0.3),
    "backpack": (0.3, 0.45, 0.35),
    "suitcase": (0.25, 0.55, 0.4),
}

# Classes where yaw is meaningless (rotationally symmetric / amorphous) → yaw=0, yawConf=0.
ROTATION_INVARIANT: frozenset[str] = frozenset(
    {
        "person",
        "sports ball",
        "bottle",
        "cup",
        "wine glass",
        "bowl",
        "orange",
        "apple",
        "banana",
        "potted plant",
        "vase",
        "frisbee",
        "donut",
        "cake",
    }
)

_CAM_DOWN = np.array([0.0, 1.0, 0.0])  # +y is down in the camera frame


# ---------------------------------------------------------------------------- results

@dataclass
class PlaneFit:
    normal: np.ndarray  # unit, oriented "up" (origin on the positive side)
    d: float  # plane: normal·p + d = 0
    sigma: float  # robust residual sigma of inliers
    support: bool  # near-horizontal → usable as gravity reference / support surface


@dataclass
class BoxFit:
    center: np.ndarray  # (3,) camera frame, meters
    dims: np.ndarray  # (3,) [w, h, l]
    yaw: float  # radians, [-pi/2, pi/2)
    yaw_sigma: float
    yaw_conf: float  # 0 for rotation-invariant classes
    sigma: np.ndarray  # (7,) [x, y, z, w, h, l, yaw]
    conf: float
    axes: np.ndarray  # (3,3) rows = [w_axis, h_axis(up), l_axis] unit vectors
    pts: int  # inlier point count
    amodal: list[str] = field(default_factory=list)  # prior-corrected axes ("w"/"h"/"l")
    metric_scale: str = "assumed"  # "calibrated" | "assumed"
    from_mask: bool = True
    track_id: int | None = None
    vel: np.ndarray | None = None  # (3,) m/s once tracked


@dataclass
class FitResult:
    segment_id: int
    label: str
    score: float
    bbox: tuple[int, int, int, int]
    box: BoxFit | None
    reason: str = ""  # honest reason when box is None


# ---------------------------------------------------------------------------- math helpers

def wrap_half_pi(a: float) -> float:
    """Wrap an angle to [-pi/2, pi/2) — cuboids are 180°-symmetric about gravity."""
    return float((a + math.pi / 2.0) % math.pi - math.pi / 2.0)


def _horizontal_basis(gravity_down: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Fixed orthonormal basis (e1, e2) of the horizontal plane ⊥ gravity_down."""
    g = gravity_down / (np.linalg.norm(gravity_down) + 1e-12)
    e1 = np.array([1.0, 0.0, 0.0]) - g[0] * g
    if np.linalg.norm(e1) < 1e-3:
        e1 = np.array([0.0, 0.0, 1.0]) - g[2] * g
    e1 = e1 / np.linalg.norm(e1)
    e2 = np.cross(g, e1)
    return e1, e2


def yaw_of_axis(axis: np.ndarray, gravity_down: np.ndarray) -> float:
    """Yaw of a (3,) direction about gravity, in this module's convention."""
    g = gravity_down / (np.linalg.norm(gravity_down) + 1e-12)
    a = axis - (axis @ g) * g
    n = np.linalg.norm(a)
    if n < 1e-6:
        return 0.0
    a = a / n
    e1, e2 = _horizontal_basis(g)
    return wrap_half_pi(math.atan2(float(a @ e2), float(a @ e1)))


def backproject(us: np.ndarray, vs: np.ndarray, z: np.ndarray, K: tuple[float, float, float, float]) -> np.ndarray:
    """Pinhole back-projection: x=(u-cx)z/fx, y=(v-cy)z/fy."""
    fx, fy, cx, cy = K
    return np.stack([(us - cx) * z / fx, (vs - cy) * z / fy, z], axis=1).astype(np.float64)


# ---------------------------------------------------------------------------- depth filtering

def _depth_band_mask(zv: np.ndarray) -> np.ndarray:
    """Keep the connected histogram band around the dominant depth mode (drops bleed-through
    background / occluder depths inside a sloppy mask)."""
    lo, hi = np.quantile(zv, [0.005, 0.995])
    if hi - lo < 0.02:
        return np.ones(zv.size, dtype=bool)
    nbins = 48
    hist, edges = np.histogram(zv, bins=nbins, range=(float(lo), float(hi)))
    p = int(np.argmax(hist))
    thr = max(1.0, 0.05 * hist[p])
    left = right = p
    weak, i = 0, p - 1
    while i >= 0:
        if hist[i] >= thr:
            left, weak = i, 0
        else:
            weak += 1
            if weak > 1:
                break
        i -= 1
    weak, i = 0, p + 1
    while i < nbins:
        if hist[i] >= thr:
            right, weak = i, 0
        else:
            weak += 1
            if weak > 1:
                break
        i += 1
    return (zv >= edges[left]) & (zv <= edges[right + 1])


# ---------------------------------------------------------------------------- plane RANSAC

def estimate_plane(z: np.ndarray, K: tuple[float, float, float, float], rng: np.random.Generator) -> PlaneFit | None:
    """RANSAC the dominant plane (floor/table) from the FULL frame's depth, subsampled.
    Inlier threshold is depth-proportional (speckle grows with range)."""
    h, w = z.shape
    stride = max(1, int(math.sqrt(h * w / PLANE_SAMPLE_PTS)))
    vs, us = np.mgrid[0:h:stride, 0:w:stride]
    zz = z[vs, us].ravel().astype(np.float64)
    us, vs = us.ravel().astype(np.float64), vs.ravel().astype(np.float64)
    ok = np.isfinite(zz) & (zz > 0.1) & (zz < 12.0)
    if int(ok.sum()) < 300:
        return None
    pts = backproject(us[ok], vs[ok], zz[ok], K)
    n_pts = pts.shape[0]
    idx = rng.integers(0, n_pts, size=(PLANE_RANSAC_ITERS, 3))
    p0, p1, p2 = pts[idx[:, 0]], pts[idx[:, 1]], pts[idx[:, 2]]
    nrm = np.cross(p1 - p0, p2 - p0)
    ln = np.linalg.norm(nrm, axis=1)
    good = ln > 1e-9
    if not good.any():
        return None
    nrm = nrm[good] / ln[good, None]
    d = -np.einsum("ij,ij->i", nrm, p0[good])
    dist = np.abs(pts @ nrm.T + d[None, :])  # (N, iters)
    thr = (0.02 + 0.015 * pts[:, 2])[:, None]
    counts = (dist < thr).sum(axis=0)
    best = int(np.argmax(counts))
    if counts[best] < PLANE_MIN_INLIER_FRAC * n_pts:
        return None
    sel = dist[:, best] < thr[:, 0]
    inl = pts[sel]
    centroid = inl.mean(axis=0)
    _, _, vt = np.linalg.svd(inl - centroid, full_matrices=False)
    normal = vt[-1]
    dd = -float(normal @ centroid)
    if dd < 0:  # orient so the camera origin is on the positive side (normal points "up")
        normal, dd = -normal, -dd
    resid = inl @ normal + dd
    sigma = float(1.4826 * np.median(np.abs(resid))) or 0.01
    support = float(normal @ -_CAM_DOWN) > math.cos(math.radians(PLANE_MAX_TILT_DEG))
    return PlaneFit(normal=normal, d=dd, sigma=sigma, support=support)


# ---------------------------------------------------------------------------- clustering

_NEIGHBOR_OFFSETS = [
    (a, b, c)
    for a in (-1, 0, 1)
    for b in (-1, 0, 1)
    for c in (-1, 0, 1)
    if (a, b, c) > (0, 0, 0)
]  # half of the 26-neighborhood (union-find makes it symmetric)


def largest_cluster_mask(pts: np.ndarray, voxel: float) -> np.ndarray:
    """Boolean mask of the points in the largest 26-connected voxel component."""
    # np.floor_divide (direct ufunc) rather than floor(pts / voxel): the operator path is
    # subject to numpy's temporary-elision fast path, which can corrupt the caller's array
    # when the interpreter under-reports refcounts (seen on numpy 1.26 + python 3.14).
    ijk = np.floor_divide(pts, voxel).astype(np.int64)
    vox, inv = np.unique(ijk, axis=0, return_inverse=True)
    n = vox.shape[0]
    if n <= 1:
        return np.ones(pts.shape[0], dtype=bool)
    index = {tuple(v): i for i, v in enumerate(vox)}
    parent = list(range(n))

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for i in range(n):
        t = vox[i]
        for off in _NEIGHBOR_OFFSETS:
            j = index.get((int(t[0]) + off[0], int(t[1]) + off[1], int(t[2]) + off[2]))
            if j is not None:
                ra, rb = find(i), find(j)
                if ra != rb:
                    parent[ra] = rb
    roots = np.fromiter((find(i) for i in range(n)), dtype=np.int64, count=n)
    counts = np.bincount(roots[inv])
    return roots[inv] == int(np.argmax(counts))


# ---------------------------------------------------------------------------- yaw (rect fit)

def _rect_extents(hc: np.ndarray, thetas: np.ndarray) -> np.ndarray:
    """(len(thetas), 2) robust extents of the horizontal cloud in each candidate rotation."""
    c, s = np.cos(thetas), np.sin(thetas)
    proj_a = hc[:, 0:1] * c[None, :] + hc[:, 1:2] * s[None, :]
    proj_b = -hc[:, 0:1] * s[None, :] + hc[:, 1:2] * c[None, :]
    qa = np.quantile(proj_a, [0.02, 0.98], axis=0)
    qb = np.quantile(proj_b, [0.02, 0.98], axis=0)
    return np.stack([qa[1] - qa[0], qb[1] - qb[0]], axis=1)


def _rect_yaw(hc: np.ndarray) -> tuple[float, float]:
    """Yaw of the best-fit rectangle over the horizontal projection (min robust area). PCA
    fails on L-shaped visible clouds (edge mass from the front/side faces skews the covariance
    axis); a rotating search over the box's 90°-symmetric orientations does not. Returns
    (yaw of the MAJOR axis, anisotropy = major/minor extent ratio)."""
    if hc.shape[0] < 8:
        return 0.0, 1.0
    coarse = np.radians(np.arange(0.0, 90.0, 1.5))
    ext = _rect_extents(hc, coarse)
    areas = ext[:, 0] * ext[:, 1]
    t0 = float(coarse[int(np.argmin(areas))])
    fine = t0 + np.radians(np.arange(-1.5, 1.5, 0.25))
    ext_f = _rect_extents(hc, fine)
    i = int(np.argmin(ext_f[:, 0] * ext_f[:, 1]))
    theta = float(fine[i])
    ea, eb = float(ext_f[i, 0]), float(ext_f[i, 1])
    if ea >= eb:
        yaw, aniso = theta, ea / max(eb, 1e-6)
    else:  # the major axis is the perpendicular one
        yaw, aniso = theta + math.pi / 2.0, eb / max(ea, 1e-6)
    return wrap_half_pi(yaw), aniso


# ---------------------------------------------------------------------------- amodal priors

def _match_prior_horizontal(prior: tuple[float, float, float], ext_w: float, ext_l: float) -> tuple[float, float]:
    """Assign the prior's two horizontal dims to the fitted (w, l) axes so the assignment
    best explains the CONSTRAINED (well-measured) axes — handles seeing the short side."""
    pw, _, pl = prior
    # cost of an assignment = relative error summed over axes that look constrained
    def cost(a_w: float, a_l: float) -> float:
        c = 0.0
        if ext_w > 0.45 * a_w:
            c += abs(ext_w - a_w) / a_w
        if ext_l > 0.45 * a_l:
            c += abs(ext_l - a_l) / a_l
        return c

    return (pw, pl) if cost(pw, pl) <= cost(pl, pw) else (pl, pw)


def _amodal_correct(
    label: str,
    dims: np.ndarray,
    center: np.ndarray,
    axes: np.ndarray,
    view_dir: np.ndarray,
    gravity_down: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, list[str]]:
    """Blend visible extents toward class-prior dims along underconstrained axes; extend the
    box away from the camera (the hidden side). Returns (dims, center, flagged_axes)."""
    prior = CLASS_PRIORS.get(label)
    if prior is None:
        return dims, center, []
    pw, pl = _match_prior_horizontal(prior, float(dims[0]), float(dims[2]))
    prior_per_axis = (pw, prior[1], pl)
    names = ("w", "h", "l")
    flags: list[str] = []
    dims = dims.copy()
    center = center.copy()
    for i in range(3):
        e, pr = float(dims[i]), float(prior_per_axis[i])
        align = abs(float(axes[i] @ view_dir))
        under = e < 0.45 * pr and (align > 0.55 or e < 0.18 * pr)
        if not under:
            continue
        corrected = AMODAL_BLEND * pr + (1.0 - AMODAL_BLEND) * e
        shift = (corrected - e) / 2.0
        if i == 1:  # vertical: the hidden part is below (occluded base) → extend down
            center = center + gravity_down * shift
        else:  # horizontal: extend away from the camera along this axis
            sign = 1.0 if float(axes[i] @ view_dir) >= 0 else -1.0
            center = center + axes[i] * (sign * shift * align)
        dims[i] = corrected
        flags.append(names[i])
    return dims, center, flags


# ---------------------------------------------------------------------------- the fit

def _fit_one(
    pts: np.ndarray,
    label: str,
    score: float,
    gravity_down: np.ndarray,
    plane: PlaneFit | None,
    metric: bool,
    intrinsics_assumed: bool,
    from_mask: bool,
    valid_frac: float,
) -> BoxFit:
    g = gravity_down / (np.linalg.norm(gravity_down) + 1e-12)
    up = -g
    e1, e2 = _horizontal_basis(g)
    med = np.median(pts, axis=0)
    medz = float(med[2])

    rot_invariant = label in ROTATION_INVARIANT
    if rot_invariant:
        yaw, l_axis, aniso = 0.0, e1, 1.0
    else:
        hc = np.stack([np.dot(pts, e1) - float(med @ e1), np.dot(pts, e2) - float(med @ e2)], axis=1)
        yaw, aniso = _rect_yaw(hc)
        l_axis = math.cos(yaw) * e1 + math.sin(yaw) * e2
    w_axis = np.cross(g, l_axis)
    w_axis = w_axis / (np.linalg.norm(w_axis) + 1e-12)
    axes = np.stack([w_axis, up, l_axis])  # rows: w, h, l

    coords = (pts - med) @ axes.T
    q_lo = np.quantile(coords, EXTENT_QLO, axis=0)
    q_hi = np.quantile(coords, EXTENT_QHI, axis=0)
    dims = np.maximum((q_hi - q_lo) * EXTENT_CORRECTION, 0.01)

    # Center: the quantile MIDPOINT is biased toward the camera along view-aligned axes (the
    # dense visible face dominates the mass; the far edge is sparsely sampled). The near edge,
    # however, is sharply defined by that same face — so along axes with a viewing component,
    # anchor the box at the near edge and extend by the fitted extent.
    view0 = med / (np.linalg.norm(med) + 1e-12)
    mids = (q_hi + q_lo) / 2.0
    for i in (0, 2):  # horizontal axes (vertical is handled by the support snap below)
        a = float(axes[i] @ view0)
        w_anchor = float(np.clip((abs(a) - 0.25) / 0.5, 0.0, 1.0))
        if w_anchor <= 0.0:
            continue
        if a >= 0:  # axis points away from the camera → near edge is the low quantile
            anchored = q_lo[i] + dims[i] / 2.0
        else:
            anchored = q_hi[i] - dims[i] / 2.0
        mids[i] = (1.0 - w_anchor) * mids[i] + w_anchor * anchored
    center = med + axes.T @ mids

    n_pts = pts.shape[0]
    n_eff = min(n_pts, 4000)
    spread = 1.4826 * np.median(np.abs(coords - np.median(coords, axis=0)), axis=0) + 1e-4

    # amodal correction (visible box → object box), flagged per axis
    view_dir = center / (np.linalg.norm(center) + 1e-12)
    dims, center, amodal_flags = _amodal_correct(label, dims, center, axes, view_dir, g)

    # support snap: objects rest on their support plane — if the box bottom floats slightly
    # above the detected floor/table (plane-removal clipped it), extend it down to touch.
    if plane is not None and plane.support:
        bottom = center - up * (float(dims[1]) / 2.0)
        d_bot = float(plane.normal @ bottom + plane.d)
        if 0.005 < d_bot < 0.12:
            dims = dims.copy()
            dims[1] += d_bot
            center = center - up * (d_bot / 2.0)

    # uncertainty — derived from point count + depth spread; never fake precision
    scale_term = 0.01 * medz * (0.5 if metric else 1.0)
    sig_center_box = spread / math.sqrt(n_eff) + 0.004 + scale_term
    sigma_xyz = np.sqrt((axes.T ** 2) @ (sig_center_box ** 2))
    sig_dims = dims * 0.04 + spread * 3.3 / math.sqrt(n_eff) + 0.008
    for i, name in enumerate(("w", "h", "l")):
        if name in amodal_flags:  # a prior-corrected axis is a guess, say so
            prior = CLASS_PRIORS.get(label)
            sig_dims[i] = max(float(sig_dims[i]), 0.25 * float(prior[i] if prior else dims[i]))
    if rot_invariant:
        yaw_sigma = math.pi / 2.0
        yaw_conf = 0.0
    else:
        yaw_sigma = float(np.clip(0.03 + 0.5 / (max(aniso ** 2 - 1.0, 0.08) * math.sqrt(n_eff)), 0.02, math.pi / 2))
        yaw_conf = float(np.clip(1.0 - yaw_sigma / (math.pi / 2.0), 0.0, 1.0))
    sigma7 = np.concatenate([sigma_xyz, sig_dims, [yaw_sigma]])

    conf = score
    conf *= 1.0 if from_mask else BBOX_ONLY_CONF
    conf *= float(np.clip(valid_frac * 1.5, 0.2, 1.0))
    conf *= float(np.clip(n_pts / 300.0, 0.25, 1.0))
    metric_scale = "calibrated" if (metric and not intrinsics_assumed) else "assumed"
    if metric_scale == "assumed":
        conf *= 0.85
    conf *= 0.85 ** len(amodal_flags)
    conf = float(np.clip(conf, 0.02, 0.99))

    return BoxFit(
        center=center.astype(np.float64),
        dims=dims.astype(np.float64),
        yaw=yaw,
        yaw_sigma=yaw_sigma,
        yaw_conf=yaw_conf,
        sigma=sigma7.astype(np.float64),
        conf=conf,
        axes=axes.astype(np.float64),
        pts=n_pts,
        amodal=amodal_flags,
        metric_scale=metric_scale,
        from_mask=from_mask,
    )


def fit_frame(
    z: np.ndarray,
    segments,
    K: tuple[float, float, float, float],
    *,
    metric: bool = False,
    intrinsics_assumed: bool = True,
    tracker: "TrackManager | None" = None,
    now: float = 0.0,
    rng: np.random.Generator | None = None,
) -> list[FitResult]:
    """Fit a 7-DoF cuboid per segment from a depth image. `z` is (h, w) meters (or
    relative-normalized — pass metric=False and the boxes are flagged metricScale="assumed").
    `segments` need .id/.label/.score/.bbox/(optional .mask). Honest: returns box=None with a
    reason instead of a garbage box."""
    rng = rng or np.random.default_rng(0)
    z = np.asarray(z, dtype=np.float64)
    h, w = z.shape
    plane = estimate_plane(z, K, rng) if segments else None
    gravity = -plane.normal if (plane is not None and plane.support) else _CAM_DOWN.copy()

    results: list[FitResult] = []
    for s in segments:
        res = FitResult(segment_id=int(s.id), label=str(s.label), score=float(s.score), bbox=tuple(s.bbox), box=None)
        mask = getattr(s, "mask", None)
        from_mask = mask is not None
        if from_mask:
            vs, us = np.nonzero(mask)
        else:  # bbox-only fallback — allowed, but its confidence is much lower
            x0, y0, bw, bh = s.bbox
            vv, uu = np.mgrid[max(0, y0) : min(h, y0 + bh), max(0, x0) : min(w, x0 + bw)]
            vs, us = vv.ravel(), uu.ravel()
        if us.size > MAX_OBJECT_PIXELS:
            sel = rng.choice(us.size, MAX_OBJECT_PIXELS, replace=False)
            us, vs = us[sel], vs[sel]
        zv = z[vs, us]
        ok = np.isfinite(zv) & (zv > 0.05)
        if int(ok.sum()) < MIN_PTS:
            res.reason = "no-depth"
            results.append(res)
            continue
        valid_frac = float(ok.mean())
        us2, vs2, zv2 = us[ok].astype(np.float64), vs[ok].astype(np.float64), zv[ok]
        band = _depth_band_mask(zv2)
        us2, vs2, zv2 = us2[band], vs2[band], zv2[band]
        if zv2.size >= MIN_PTS:  # 3% tail trim inside the band
            qlo, qhi = np.quantile(zv2, [DEPTH_TRIM, 1.0 - DEPTH_TRIM])
            keep = (zv2 >= qlo) & (zv2 <= qhi)
            us2, vs2, zv2 = us2[keep], vs2[keep], zv2[keep]
        if zv2.size < MIN_PTS:
            res.reason = "too-few-points"
            results.append(res)
            continue
        pts = backproject(us2, vs2, zv2, K)

        if plane is not None:
            thr_rm = float(np.clip(2.0 * plane.sigma, 0.02, 0.05))
            on_plane = np.abs(pts @ plane.normal + plane.d) < thr_rm
            frac = float(on_plane.mean())
            if frac < 0.6:  # >60% on-plane → the object likely IS the plane (table top); keep
                pts = pts[~on_plane]
        if pts.shape[0] < MIN_PTS:
            res.reason = "all-points-on-support"
            results.append(res)
            continue
        medz = float(np.median(pts[:, 2]))
        cl = largest_cluster_mask(pts, voxel=max(0.05, 0.025 * medz))
        pts = pts[cl]
        if pts.shape[0] < MIN_PTS:
            res.reason = "no-spatial-cluster"
            results.append(res)
            continue

        res.box = _fit_one(
            pts, res.label, res.score, gravity, plane, metric, intrinsics_assumed, from_mask, valid_frac
        )
        results.append(res)

    if tracker is not None:
        tracker.update(results, now)
    return results


# ---------------------------------------------------------------------------- temporal tracking

def _iou_2d(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> float:
    ax0, ay0, aw, ah = a
    bx0, by0, bw, bh = b
    ix0, iy0 = max(ax0, bx0), max(ay0, by0)
    ix1, iy1 = min(ax0 + aw, bx0 + bw), min(ay0 + ah, by0 + bh)
    iw, ih = max(0, ix1 - ix0), max(0, iy1 - iy0)
    inter = iw * ih
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0 else 0.0


@dataclass
class _Track:
    tid: int
    label: str
    bbox: tuple[int, int, int, int]
    center: np.ndarray
    vel: np.ndarray
    dims: np.ndarray
    yaw: float
    P: np.ndarray  # (7,) innovation-variance EWMA, order [x,y,z,w,h,l,yaw]
    hits: int
    misses: int
    last_t: float


class TrackManager:
    """Per-object track manager: associate by 2D IoU then 3D center distance, smooth with an
    alpha-beta filter over (x, y, z, w, h, l, yaw). Per-field sigma comes from the innovation
    EWMA (shrunk by the filter's steady-state factor), floored — never fake precision."""

    ALPHA = 0.35
    BETA = 0.10
    ALPHA_DIMS = 0.30
    ALPHA_YAW = 0.35
    P_DECAY = 0.75
    IOU_MIN = 0.30
    MAX_MISSES = 6
    MAX_AGE_SEC = 6.0
    _FLOORS = np.array([0.004, 0.004, 0.004, 0.005, 0.005, 0.005, 0.01])

    def __init__(self) -> None:
        self.tracks: list[_Track] = []
        self._next_id = 1

    def update(self, results: list[FitResult], now: float) -> None:
        dets = [r for r in results if r.box is not None]
        for tr in self.tracks:  # constant-velocity predict
            dt = float(np.clip(now - tr.last_t, 0.0, 2.0))
            tr.center = tr.center + tr.vel * dt

        unmatched_tracks = set(range(len(self.tracks)))
        unmatched_dets = set(range(len(dets)))
        pairs: list[tuple[float, int, int]] = []
        for di in unmatched_dets:
            for ti in unmatched_tracks:
                tr = self.tracks[ti]
                if tr.label != dets[di].label:
                    continue
                iou = _iou_2d(dets[di].bbox, tr.bbox)
                if iou >= self.IOU_MIN:
                    pairs.append((iou, di, ti))
        matched: list[tuple[int, int]] = []
        for iou, di, ti in sorted(pairs, reverse=True):
            if di in unmatched_dets and ti in unmatched_tracks:
                matched.append((di, ti))
                unmatched_dets.discard(di)
                unmatched_tracks.discard(ti)
        # second pass: 3D center distance for the leftovers
        for di in sorted(unmatched_dets):
            box = dets[di].box
            best_ti, best_d = -1, 1e9
            for ti in unmatched_tracks:
                tr = self.tracks[ti]
                if tr.label != dets[di].label:
                    continue
                d = float(np.linalg.norm(box.center - tr.center))
                gate = max(0.3, 0.15 * float(box.center[2]))
                if d < gate and d < best_d:
                    best_ti, best_d = ti, d
            if best_ti >= 0:
                matched.append((di, best_ti))
                unmatched_tracks.discard(best_ti)
        matched_dets = {di for di, _ in matched}

        for di, ti in matched:
            self._update_track(self.tracks[ti], dets[di], now)
        for di in range(len(dets)):
            if di not in matched_dets:
                self._new_track(dets[di], now)
        for ti in unmatched_tracks:
            self.tracks[ti].misses += 1
        self.tracks = [
            t for t in self.tracks if t.misses <= self.MAX_MISSES and (now - t.last_t) <= self.MAX_AGE_SEC
        ]

    def _new_track(self, det: FitResult, now: float) -> None:
        b = det.box
        tr = _Track(
            tid=self._next_id,
            label=det.label,
            bbox=det.bbox,
            center=b.center.copy(),
            vel=np.zeros(3),
            dims=b.dims.copy(),
            yaw=b.yaw,
            P=(b.sigma ** 2).copy(),
            hits=1,
            misses=0,
            last_t=now,
        )
        self._next_id += 1
        self.tracks.append(tr)
        b.track_id = tr.tid
        b.vel = tr.vel.copy()

    def _update_track(self, tr: _Track, det: FitResult, now: float) -> None:
        b = det.box
        dt = float(np.clip(now - tr.last_t, 0.05, 2.0))
        innov_c = b.center - tr.center
        tr.center = tr.center + self.ALPHA * innov_c
        tr.vel = (tr.vel + self.BETA * innov_c / dt) * 0.92
        innov_d = b.dims - tr.dims
        tr.dims = tr.dims + self.ALPHA_DIMS * innov_d
        if b.yaw_conf > 0.05:
            innov_y = wrap_half_pi(b.yaw - tr.yaw)
            tr.yaw = wrap_half_pi(tr.yaw + self.ALPHA_YAW * innov_y)
        else:
            innov_y = 0.0
        innov7 = np.concatenate([innov_c, innov_d, [innov_y]])
        tr.P = self.P_DECAY * tr.P + (1.0 - self.P_DECAY) * innov7 ** 2
        tr.hits += 1
        tr.misses = 0
        tr.last_t = now
        tr.bbox = det.bbox

        shrink = math.sqrt(self.ALPHA / (2.0 - self.ALPHA))  # EWMA steady-state variance factor
        sig = np.maximum(self._FLOORS, np.minimum(b.sigma, np.sqrt(tr.P) * shrink + self._FLOORS * 0.5))
        b.center = tr.center.copy()
        b.dims = tr.dims.copy()
        if b.yaw_conf > 0.05:
            b.yaw = tr.yaw
            b.yaw_sigma = float(sig[6])
        b.sigma = sig
        b.track_id = tr.tid
        b.vel = tr.vel.copy()
        b.conf = float(min(0.99, b.conf * (0.85 + 0.05 * min(tr.hits, 5))))


# ---------------------------------------------------------------------------- output helpers

_BOX_EDGES = [(i, j) for i in range(8) for j in range(i + 1, 8) if bin(i ^ j).count("1") == 1]


def corners_3d(box: BoxFit) -> np.ndarray:
    """(8,3) corners; index bits: b0 → w-axis sign, b1 → h-axis sign, b2 → l-axis sign."""
    half = box.dims / 2.0
    out = np.empty((8, 3))
    for i in range(8):
        sw = 1.0 if i & 1 else -1.0
        sh = 1.0 if i & 2 else -1.0
        sl = 1.0 if i & 4 else -1.0
        out[i] = box.center + sw * half[0] * box.axes[0] + sh * half[1] * box.axes[1] + sl * half[2] * box.axes[2]
    return out


def project_corners(box: BoxFit, K: tuple[float, float, float, float]) -> np.ndarray | None:
    """(8,2) pixel corners, or None when any corner is behind the camera."""
    fx, fy, cx, cy = K
    c = corners_3d(box)
    if (c[:, 2] < 0.05).any():
        return None
    return np.stack([fx * c[:, 0] / c[:, 2] + cx, fy * c[:, 1] / c[:, 2] + cy], axis=1)


def overlay_boxes(results: list[FitResult], K: tuple[float, float, float, float]) -> list[tuple[int, np.ndarray]]:
    """[(segment_id, (8,2) pixel corners)] for the overlay wireframes."""
    out = []
    for r in results:
        if r.box is None:
            continue
        c2 = project_corners(r.box, K)
        if c2 is not None:
            out.append((r.segment_id, c2))
    return out


def _r(x: float, nd: int = 4) -> float:
    return round(float(x), nd)


def box3d_json(box: BoxFit) -> dict:
    """Wire shape of `box3d` inside segments-v1 (meters / radians, camera frame)."""
    out = {
        "center": [_r(v) for v in box.center],
        "dims": [_r(v) for v in box.dims],
        "yaw": _r(box.yaw),
        "yawSigma": _r(box.yaw_sigma),
        "yawConf": _r(box.yaw_conf, 3),
        "sigma": [_r(v) for v in box.sigma],
        "conf": _r(box.conf, 3),
        "trackId": box.track_id,
        "amodal": list(box.amodal),
        "pts": int(box.pts),
        "metricScale": box.metric_scale,
    }
    if not box.from_mask:
        out["fromMask"] = False
    if box.vel is not None:
        out["vel"] = [_r(v) for v in box.vel]
    return out

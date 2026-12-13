"""Synthetic end-to-end tests for the v0 cuboid fitter (sam3d/cuboid.py).

Renders analytic depth images (ray-cast OBB + floor plane, ±1% depth speckle) with a known K and
a perfect mask, runs the FULL v0 pipeline (depth band → backproject → plane removal → cluster →
PCA fit → amodal → tracking), and asserts real numbers:

  1. known cuboid, full view  → center ≤ 5 cm, dims ≤ 10%, yaw ≤ 5°
  2. front face only          → amodal class prior kicks in on the depth axis + axis flagged
  3. 10 noisy frames, tracked → filtered variance shrinks vs single-frame fits

Run: `pytest tests/ -v`  or  `python tests/test_cuboid.py` (prints the numbers).
Pure numpy — no torch needed.
"""

from __future__ import annotations

import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from sam3d import cuboid  # noqa: E402


# ---------------------------------------------------------------------------- synthetic renderer

class FakeSegment:
    def __init__(self, sid: int, label: str, score: float, mask: np.ndarray) -> None:
        self.id = sid
        self.label = label
        self.score = score
        self.mask = mask
        ys, xs = np.nonzero(mask)
        self.bbox = (int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1))


def make_K(w: int = 640, h: int = 480, hfov_deg: float = 60.0) -> tuple[float, float, float, float]:
    fx = (w / 2.0) / math.tan(math.radians(hfov_deg / 2.0))
    return (fx, fx, w / 2.0, h / 2.0)


def render_scene(
    K,
    wh,
    *,
    cam_height: float,
    pitch_deg: float,
    box_center_w,  # world frame: y up, floor y=0, camera above origin looking +z
    box_dims_w,  # (lx, ly, lz) — ly is the vertical (height)
    box_yaw_deg: float,
    noise: float = 0.01,
    seed: int = 0,
):
    """Analytic ray-cast of one OBB resting on the floor plane. Returns (z, mask, gt) where z is
    the camera-frame depth image (meters, multiplicative speckle), mask the exact box pixels, and
    gt = dict(center, gravity_down, major_axis, dims_whl) in the CAMERA frame."""
    w, h = wh
    fx, fy, cx, cy = K
    th = math.radians(pitch_deg)
    # camera basis in world coords (camera +x right, +y down, +z forward; pitched down by th)
    x_c = np.array([1.0, 0.0, 0.0])
    y_c = np.array([0.0, -math.cos(th), -math.sin(th)])
    z_c = np.array([0.0, -math.sin(th), math.cos(th)])
    R_wc = np.stack([x_c, y_c, z_c])  # world → camera
    cam_pos = np.array([0.0, cam_height, 0.0])

    us, vs = np.meshgrid(np.arange(w, dtype=np.float64), np.arange(h, dtype=np.float64))
    d_cam = np.stack([(us - cx) / fx, (vs - cy) / fy, np.ones_like(us)], axis=-1)  # t == camera z
    d_w = d_cam @ R_wc  # = R_wc.T applied to each ray

    psi = math.radians(box_yaw_deg)
    bx = np.array([math.cos(psi), 0.0, -math.sin(psi)])
    by = np.array([0.0, 1.0, 0.0])
    bz = np.array([math.sin(psi), 0.0, math.cos(psi)])
    R_box = np.stack([bx, by, bz])  # world → box
    c = np.asarray(box_center_w, dtype=np.float64)
    half = np.asarray(box_dims_w, dtype=np.float64) / 2.0

    o_b = R_box @ (cam_pos - c)
    d_b = d_w @ R_box.T
    with np.errstate(divide="ignore", invalid="ignore"):
        t0 = (-half - o_b) / d_b
        t1 = (half - o_b) / d_b
    t_near = np.nanmax(np.minimum(t0, t1), axis=-1)
    t_far = np.nanmin(np.maximum(t0, t1), axis=-1)
    box_hit = (t_near < t_far) & (t_near > 0.05)
    t_box = np.where(box_hit, t_near, np.inf)

    dy = d_w[..., 1]
    with np.errstate(divide="ignore", invalid="ignore"):
        t_floor = np.where(dy < -1e-9, -cam_pos[1] / dy, np.inf)
    z = np.minimum(t_box, t_floor)
    mask = box_hit & (t_box <= t_floor)
    z = np.where(np.isfinite(z), z, 0.0)

    rng = np.random.default_rng(seed)
    z = z * (1.0 + noise * rng.standard_normal(z.shape))

    gravity_cam = R_wc @ np.array([0.0, -1.0, 0.0])
    major_w = bx if box_dims_w[0] >= box_dims_w[2] else bz
    gt = {
        "center": R_wc @ (c - cam_pos),
        "gravity_down": gravity_cam,
        "major_axis": R_wc @ major_w,
        # fitter convention dims=[w,h,l]: h vertical, l = major horizontal, w = minor horizontal
        "dims_whl": np.array(
            [min(box_dims_w[0], box_dims_w[2]), box_dims_w[1], max(box_dims_w[0], box_dims_w[2])]
        ),
    }
    return z.astype(np.float64), mask, gt


# ---------------------------------------------------------------------------- case 1: full view

def _fit_case1(seed: int = 0, tracker=None, now: float = 0.0):
    K = make_K()
    z, mask, gt = render_scene(
        K,
        (640, 480),
        cam_height=1.6,
        pitch_deg=25.0,
        box_center_w=(0.0, 0.25, 2.5),  # 0.6×0.4 footprint, 0.5 tall, resting on the floor
        box_dims_w=(0.6, 0.5, 0.4),
        box_yaw_deg=30.0,
        noise=0.01,
        seed=seed,
    )
    seg = FakeSegment(1, "crate", 0.95, mask)  # label without a class prior → pure geometry
    res = cuboid.fit_frame(z, [seg], K, metric=True, intrinsics_assumed=False, tracker=tracker, now=now)
    return res[0], gt


def test_full_view_accuracy():
    r, gt = _fit_case1(seed=0)
    assert r.box is not None, f"no box: {r.reason}"
    b = r.box
    center_err = float(np.linalg.norm(b.center - gt["center"]))
    dim_rel = np.abs(b.dims - gt["dims_whl"]) / gt["dims_whl"]
    exp_yaw = cuboid.yaw_of_axis(gt["major_axis"], gt["gravity_down"])
    yaw_err = abs(cuboid.wrap_half_pi(b.yaw - exp_yaw))
    print(
        f"\n[case 1: full view]  center err {center_err * 100:.1f} cm  "
        f"dims fit {np.round(b.dims, 3).tolist()} vs gt {gt['dims_whl'].tolist()} "
        f"(rel err {np.round(dim_rel * 100, 1).tolist()} %)  "
        f"yaw err {math.degrees(yaw_err):.2f}°  pts {b.pts}  conf {b.conf:.2f}  "
        f"metricScale {b.metric_scale}  amodal {b.amodal}"
    )
    assert center_err < 0.05, f"center error {center_err * 100:.1f} cm > 5 cm"
    assert (dim_rel < 0.10).all(), f"dim rel errors {dim_rel * 100} % > 10%"
    assert yaw_err < math.radians(5.0), f"yaw error {math.degrees(yaw_err):.2f}° > 5°"
    assert b.metric_scale == "calibrated"  # metric depth + declared K in this test
    assert b.amodal == []  # fully visible → no prior correction


# ---------------------------------------------------------------------------- case 2: front face only

def test_amodal_prior_front_face():
    # Camera level with the couch center → ONLY the front face is visible (plus the floor).
    K = make_K()
    dims_w = (1.8, 0.8, 0.9)  # couch: 1.8 wide, 0.8 tall, 0.9 deep
    z, mask, gt = render_scene(
        K,
        (640, 480),
        cam_height=0.4,
        pitch_deg=0.0,
        box_center_w=(0.0, 0.4, 3.0),
        box_dims_w=dims_w,
        box_yaw_deg=0.0,  # facing the camera dead-on → depth axis fully hidden
        noise=0.01,
        seed=1,
    )
    seg = FakeSegment(2, "couch", 0.9, mask)
    res = cuboid.fit_frame(z, [seg], K, metric=True, intrinsics_assumed=False)
    r = res[0]
    assert r.box is not None, f"no box: {r.reason}"
    b = r.box
    prior = cuboid.CLASS_PRIORS["couch"]
    print(
        f"[case 2: front face]  dims {np.round(b.dims, 3).tolist()} (couch prior {prior})  "
        f"amodal {b.amodal}  center {np.round(b.center, 3).tolist()} "
        f"(visible face at z≈{gt['center'][2] - dims_w[2] / 2:.2f}, gt center z {gt['center'][2]:.2f})  "
        f"sigma {np.round(b.sigma, 3).tolist()}"
    )
    # the depth axis (w in fit convention: the minor horizontal) must be prior-corrected + flagged
    assert "w" in b.amodal, f"amodal flags {b.amodal} missing 'w' (depth axis)"
    assert b.dims[0] > 0.45, f"depth-axis dim {b.dims[0]:.2f} m — prior did not kick in"
    # the corrected box must extend AWAY from the camera (visible face stays, center moves back)
    assert b.center[2] > gt["center"][2] - dims_w[2] / 2 + 0.15, "center not pushed behind the visible face"
    # prior-corrected axis must carry honest (inflated) uncertainty
    assert b.sigma[3] >= 0.20, f"sigma_w {b.sigma[3]:.3f} too confident for a prior-guessed axis"


# ---------------------------------------------------------------------------- case 3: temporal

def test_temporal_filter_variance_shrinks():
    tracker = cuboid.TrackManager()
    raw_centers, filt_centers, filt_sigma_z, track_ids = [], [], [], []
    single_sigma_z = None
    n_frames = 10
    for i in range(n_frames):
        raw, _ = _fit_case1(seed=100 + i)  # independent fit, no tracker
        raw_centers.append(raw.box.center.copy())
        if single_sigma_z is None:
            single_sigma_z = float(raw.box.sigma[2])
        tracked, _ = _fit_case1(seed=100 + i, tracker=tracker, now=0.5 * i)
        filt_centers.append(tracked.box.center.copy())
        filt_sigma_z.append(float(tracked.box.sigma[2]))
        track_ids.append(tracked.box.track_id)
    raw_centers = np.stack(raw_centers)
    filt_centers = np.stack(filt_centers)
    # skip the filter's warm-up frames when comparing scatter
    var_raw = float(raw_centers[2:].var(axis=0).sum())
    var_filt = float(filt_centers[2:].var(axis=0).sum())
    print(
        f"[case 3: temporal]  raw center var {var_raw:.3e}  filtered var {var_filt:.3e} "
        f"(ratio {var_filt / var_raw:.2f})  sigma_z single-frame {single_sigma_z:.4f} → "
        f"tracked@10 {filt_sigma_z[-1]:.4f}  track ids {sorted(set(track_ids))}"
    )
    assert len(set(track_ids)) == 1, f"track identity not stable: {track_ids}"
    assert var_filt < 0.6 * var_raw, f"filtered variance {var_filt:.3e} not < 0.6× raw {var_raw:.3e}"
    assert filt_sigma_z[-1] < single_sigma_z, "tracked sigma did not shrink vs single frame"


# ---------------------------------------------------------------------------- honest degradation

def test_no_depth_is_honest():
    K = make_K()
    z = np.zeros((480, 640))  # depth entirely invalid
    mask = np.zeros((480, 640), dtype=bool)
    mask[200:280, 280:360] = True
    seg = FakeSegment(3, "cup", 0.8, mask)
    res = cuboid.fit_frame(z, [seg], K, metric=True, intrinsics_assumed=False)
    assert res[0].box is None
    assert res[0].reason == "no-depth"
    print(f"[degradation]  zero depth → box=None, reason '{res[0].reason}' (no fake boxes)")


def test_assumed_scale_is_flagged():
    r, _ = _fit_case1(seed=7)
    K = make_K()
    z, mask, _ = render_scene(
        K, (640, 480), cam_height=1.6, pitch_deg=25.0,
        box_center_w=(0.0, 0.25, 2.5), box_dims_w=(0.6, 0.5, 0.4), box_yaw_deg=30.0, seed=7,
    )
    seg = FakeSegment(1, "crate", 0.95, mask)
    res = cuboid.fit_frame(z, [seg], K, metric=False, intrinsics_assumed=True)
    assert res[0].box is not None and res[0].box.metric_scale == "assumed"
    assert res[0].box.conf < r.box.conf  # assumed scale must cost confidence
    print(f"[degradation]  no intrinsics/relative depth → metricScale 'assumed', conf {res[0].box.conf:.2f} < {r.box.conf:.2f}")


if __name__ == "__main__":
    test_full_view_accuracy()
    test_amodal_prior_front_face()
    test_temporal_filter_variance_shrinks()
    test_no_depth_is_honest()
    test_assumed_scale_is_flagged()
    print("\nall cuboid tests passed")

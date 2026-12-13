"""One mesh level of a structural study: STEP -> Gmsh -> CalculiX -> results and the checks of that level.

`solve(step_path, study, params, work)` is the whole kernel op `fea/v1/solve` (main.py is its HTTP door). Units are
mm, N, MPa, t (tonnes): the only unit set a study may declare (docs/formats.md § studies).

`study` is the declared document of a `.study.tsx` (the SDK's `study` vocabulary, `fromTree`); `params` says what this
call solves: { loadCase, size, order, material: { grade, E, nu, yield?, source }, hotspotRadius }. E and yield are MPa.

The checks of one level are code here, and each is a record { id, status: pass | fail | unknown, value?, limit?,
detail }. What needs three levels (convergence, singularity, the criteria's verdict) is the caller's
(packages/domain/world/studies.js), from the quantities this returns. The solver's own words are never a check:
equilibrium and the residual are computed here from the forces CalculiX wrote, not read from its log.
"""
import json
import math
import os
import re
import signal
import subprocess
import time

import gmsh
import numpy as np

UNITS = "mm-N-MPa-t"
EQUILIBRIUM_TOL = 1e-3      # |sum of reactions + sum of loads| / |sum of loads|: 0.1%
# |K u - f| over the free degrees of freedom / |f|. K u is read from the .frd, which keeps 5 significant digits, so a
# right solve reads about 1e-6 here; the wrong multithreaded SPOOLES solves read 1e+3 (see ccx_env).
RESIDUAL_TOL = 1e-4
# The 3D document's face query (app-3d-design ui/model/select.ts), as this kernel reads it on a STEP sent alone.
FACE_TESTS = ("normal", "axis", "geometry", "radius", "area", "at", "inBox", "farthest", "any", "not")
SURFACE_TYPES = {"plane": "Plane", "cylinder": "Cylinder", "cone": "Cone", "sphere": "Sphere", "torus": "Torus",
                 "spline": "BSpline surface", "other": "Other"}
ALONG = 1e-3                # two directions are along one line within this sine (about 0.06°), as the 3D kernel's
CCX = os.environ.get("CCX_BIN", "ccx")
CCX_TIMEOUT_S = int(os.environ.get("FEA_TIMEOUT_S", "900"))


def ccx_threads():
    """FEA_THREADS caps the threads (the cores of this computer when not set)."""
    return max(1, int(os.environ.get("FEA_THREADS") or os.cpu_count() or 1))


# Each solver's peak memory grows as a power of the equations, fitted to two levels of the microfab team's 600 mm
# profile measured as the container's peak (docs/research/engineering-agents.md § 2026-10-21 (later)): (equations,
# bytes) at 1,703,874 and 6,544,038 equations. ccx hands PaStiX a general matrix and asks for LU in single precision;
# SPOOLES factors the symmetric matrix as LDLT in double.
PEAKS = {"pastix": ((1_703_874, 21.4e9), (6_544_038, 107.6e9)),
         "spooles": ((1_703_874, 12.9e9), (6_544_038, 73.4e9))}
# PaStiX runs only when its estimate times this fits: a stockier part than the profile fills more per equation, and a
# refinement that falls back to double precision factorises again.
PASTIX_MARGIN = 1.5


def peak_bytes(solver, equations):
    (n0, p0), (n1, p1) = PEAKS[solver]
    return p0 * (equations / n0) ** (math.log(p1 / p0) / math.log(n1 / n0))


def memory_available():
    """The bytes a solve may still take: FEA_MEMORY_GB when set; else the container's memory limit less what it holds
    (cgroup v2, else v1; the file cache it may drop does not count), and never more than the system's MemAvailable."""
    if os.environ.get("FEA_MEMORY_GB"):
        return float(os.environ["FEA_MEMORY_GB"]) * 1e9

    def read(path):
        try:
            with open(path) as f:
                return f.read()
        except OSError:
            return None

    def stat(text, key):
        m = re.search(rf"^{key} (\d+)", text or "", re.M)
        return int(m.group(1)) if m else 0

    m = re.search(r"^MemAvailable:\s+(\d+) kB", read("/proc/meminfo") or "", re.M)
    system = int(m.group(1)) * 1024 if m else float("inf")
    limit = read("/sys/fs/cgroup/memory.max")
    if limit is not None:                           # cgroup v2
        if limit.strip() == "max":
            return system
        return min(system, int(limit) - stat(read("/sys/fs/cgroup/memory.stat"), "anon"))
    limit = read("/sys/fs/cgroup/memory/memory.limit_in_bytes")
    if limit is not None and int(limit) < 1 << 60:  # cgroup v1; no limit reads as a huge number
        used = int(read("/sys/fs/cgroup/memory/memory.usage_in_bytes") or 0)
        used -= stat(read("/sys/fs/cgroup/memory/memory.stat"), "total_inactive_file")
        return min(system, int(limit) - used)
    return system


def choose_solver(equations, available, threads):
    """('pastix' | 'spooles' | 'iterative cholesky', why): PaStiX on every core when its estimated peak, with the
    margin, fits in what is available; else SPOOLES with its solver on one thread, the safe answer (two thirds of
    PaStiX's memory on the largest level, and about four times its time); else CalculiX's own conjugate gradient with an
    incomplete Cholesky preconditioner, which holds the matrix and no factor (far less memory than either direct solver,
    measured on Cloudflare's 12 GiB instance: docs/next/serverless.md § B, the FEA). The residual check holds its answer
    to the same bound as a direct solve's. FEA_SOLVER names one of the three for a measurement."""
    need, spooles = peak_bytes("pastix", equations), peak_bytes("spooles", equations)

    def gb(v):
        return f"{v / 1e9:.3g} GB"

    forced = os.environ.get("FEA_SOLVER")
    if forced in ("pastix", "spooles", "iterative cholesky"):
        return forced, f"{forced}, named by FEA_SOLVER ({gb(available)} available)"
    if need * PASTIX_MARGIN <= available:
        return "pastix", f"pastix, {threads} threads, est {gb(need)} of {gb(available)}"
    if spooles <= available:
        return "spooles", f"spooles, est {gb(spooles)} of {gb(available)}: pastix would need about {gb(need)}"
    return "iterative cholesky", f"iterative cholesky: spooles would need about {gb(spooles)} of {gb(available)}"


def ccx_env(solver):
    """CalculiX's threads. The stiffness assembly and the stresses use every core. The equation solver is the one
    choose_solver names, and the deck names it too: PaStiX on every core, or SPOOLES on one thread. This ccx is built
    without SPOOLES's threads (USE_MT), and the variable says one as well: SPOOLES on several threads gave wrong answers
    with a clean log (the 3,251-node beam deck, 10 runs each: 7 of 10 wrong at 4 threads, 8 of 10 at 20). PaStiX on 20
    threads gave the one-thread SPOOLES answer on 70 of 70 runs of the spike beam (docs/research/engineering-agents.md
    § 2026-10-21 (later)). PaStiX factorises in single precision and refines in double to a backward error of 1e-12;
    when that does not converge it factorises again in double, and when that fails ccx stops. The residual and
    equilibrium checks remain the guard. OpenMP's idle threads sleep (OMP_WAIT_POLICY): spinning, they take the cores
    from PaStiX's own threads (the 569,000-node profile deck: 68 s against 50 s on 20 cores)."""
    n = str(ccx_threads())
    return {**os.environ, "OMP_NUM_THREADS": n, "OMP_WAIT_POLICY": "PASSIVE", "NUMBER_OF_CPUS": n, "CCX_NPROC_STIFFNESS": n,
            "CCX_NPROC_RESULTS": n, "CCX_NPROC_EQUATION_SOLVER": n if solver == "pastix" else "1"}


class Refused(Exception):
    """A study this kernel cannot answer as asked. The message says why and what to change."""

    def __init__(self, message, correction=None):
        super().__init__(message)
        self.correction = correction


def parallel(a, b):
    return float(np.linalg.norm(np.cross(a, b))) <= ALONG


def unit(v):
    v = np.asarray(v, dtype=float)
    n = np.linalg.norm(v)
    if n == 0:
        raise Refused("a direction of length 0", "give a direction such as [0, 0, 1]")
    return v / n


# ── geometry: the part's faces, and the selectors that pick them ────────────────────────────────────────────────


class Part:
    """The part as Gmsh holds it after the STEP import: its volumes, its boundary faces with their facts."""

    def __init__(self, step_path):
        gmsh.option.setString("Geometry.OCCTargetUnit", "MM")
        gmsh.model.add("part")
        gmsh.model.occ.importShapes(step_path)
        gmsh.model.occ.synchronize()
        vols = gmsh.model.getEntities(3)
        if not vols:
            raise Refused("the STEP holds no solid", "export the part's bodies as solids")
        if len(vols) > 1:
            # Touching bodies are bonded: one mesh shares their common faces.
            gmsh.model.occ.fragment(vols[:1], vols[1:])
            gmsh.model.occ.synchronize()
            vols = gmsh.model.getEntities(3)
        self.volumes = [t for _, t in vols]
        lo, hi = np.array([np.inf] * 3), np.array([-np.inf] * 3)
        for t in self.volumes:
            b = gmsh.model.getBoundingBox(3, t)
            lo, hi = np.minimum(lo, b[:3]), np.maximum(hi, b[3:])
        self.bbox = (lo, hi)
        self.diag = float(np.linalg.norm(hi - lo))
        self.tol = max(1e-6, 1e-4 * self.diag)
        self.faces = {}
        for _, s in gmsh.model.getBoundary(vols, combined=True, oriented=False, recursive=False):
            s = abs(s)
            self.faces[s] = self._face(s)

    def _face(self, s):
        kind = gmsh.model.getType(2, s)
        center = np.array(gmsh.model.occ.getCenterOfMass(2, s))
        area = gmsh.model.occ.getMass(2, s)
        b = gmsh.model.getBoundingBox(2, s)
        on, uv = gmsh.model.getClosestPoint(2, s, center.tolist())
        on = np.array(on[:3])
        n = np.array(gmsh.model.getNormal(s, uv)[:3])
        n = n / (np.linalg.norm(n) or 1.0)
        # Gmsh's normal follows the surface's parametrisation; outward is the side that is not inside the part.
        eps = max(self.tol * 10, 1e-3)
        if self.inside(on + eps * n) and not self.inside(on - eps * n):
            n = -n
        radius = None
        if kind == "Cylinder":
            # A cylinder's principal curvatures are 1/r round it and 0 along it.
            k_max, k_min = gmsh.model.getPrincipalCurvatures(s, uv)[:2]
            k = max(abs(k_max[0]), abs(k_min[0]))
            radius = 1.0 / k if k > 1e-12 else None
        return {"tag": s, "type": kind, "center": center, "on": on, "normal": n, "area": area,
                "bbox": (np.array(b[:3]), np.array(b[3:])), "radius": radius}

    def inside(self, p):
        return any(gmsh.model.isInside(3, v, list(map(float, p))) for v in self.volumes)

    def matched(self, entries, what):
        """The faces the 3D kernel found for a pick (its `faces` op), matched here by centre of mass and area.

        The study runner sends every pick so: `{ kind: "face", match: [{ center, area }, …] }`. Both kernels read the
        same OCCT faces of the same STEP, so a face's centre agrees within the tolerance and its area within 0.1 %.
        A face found there and not here (two bodies fused at it, say) refuses the pick by name: a load spread over
        fewer faces than were picked would be a different load."""
        tags = []
        for e in entries:
            c = np.array(e.get("center"), float) if isinstance(e, dict) else None
            a = float(e.get("area", -1)) if isinstance(e, dict) else -1
            if c is None or c.shape != (3,) or a <= 0:
                raise Refused(f"{what}: match lists the 3D kernel's faces as {{ center: [x, y, z], area }}")
            near = max(self.tol * 10, 1e-3)
            best = None
            for f in self.faces.values():
                d = float(np.linalg.norm(f["center"] - c))
                if d <= near and abs(f["area"] - a) <= max(1e-6, 1e-3 * a) and (best is None or d < best[0]):
                    best = (d, f["tag"])
            if best is None:
                raise Refused(f"{what}: the 3D kernel's face at {np.round(c, 4).tolist()} (area {a:.6g} mm²) is not a "
                              "face of the meshed part", "bodies fused at a face lose it; pick a face of the outside")
            if best[1] not in tags:
                tags.append(best[1])
        return tags

    def select(self, pick, what):
        """The faces a pick names: `{ kind: "face", match: [ … ] }` (the 3D kernel's answer), or a geometric
        `{ kind: "face", select: { … } }` read here for a STEP sent with no 3D document (this kernel's selfcheck).
        Refuses a pick it cannot evaluate."""
        if not isinstance(pick, dict) or pick.get("kind") != "face":
            raise Refused(f"{what}: faces must be a face pick {{ kind: \"face\", select: {{ … }} }}",
                          "pick the faces in the study mode, or write a select")
        if isinstance(pick.get("match"), list):
            return self.matched(pick["match"], what)
        sel = pick.get("select")
        if not isinstance(sel, dict) or not sel:
            raise Refused(f"{what}: a face pick here needs select ({', '.join(FACE_TESTS)}) or match",
                          "a pick by signature or createdBy is resolved by the 3D kernel's faces op: run the study "
                          "through the study runner (the study mode, study_run, commandagi study run)")
        self._check(sel, what, "select")
        # The tests are the 3D document's face query (TopoQuery, app-3d-design ui/model/select.ts), read on this
        # kernel's own faces with the same tolerances.
        faces = [f for f in self.faces.values() if self._holds(f, sel, what)]
        if "farthest" in sel and faces:
            d = unit(sel["farthest"])
            proj = [float(np.dot(f["center"], d)) for f in faces]
            top = max(proj)
            faces = [f for f, x in zip(faces, proj) if x >= top - self.tol * 10]
        return [f["tag"] for f in faces]

    def _check(self, sel, what, where):
        if not isinstance(sel, dict) or not sel:
            raise Refused(f"{what}: {where} is a face query {{ … }}")
        for k in sel:
            if k == "createdBy":
                raise Refused(f"{what}: {where}.createdBy needs the 3D document's features, which a STEP does not hold",
                              "createdBy is resolved by the 3D kernel's faces op, which the study runner asks before it "
                              "solves; or choose the faces by what they are (normal, axis, geometry, at …)")
            if k not in FACE_TESTS:
                raise Refused(f"{what}: {where}.{k} is not a test of a face ({', '.join(FACE_TESTS)})")
        if "any" in sel:
            if not isinstance(sel["any"], list) or not sel["any"]:
                raise Refused(f"{what}: {where}.any lists at least one query")
            for i, sub in enumerate(sel["any"]):
                self._check(sub, what, f"{where}.any[{i}]")
        if "not" in sel:
            self._check(sel["not"], what, f"{where}.not")

    def _holds(self, f, q, what):
        def within(value, r, key):
            if not isinstance(r, dict) or any(k not in ("min", "max") for k in r):
                raise Refused(f"{what}: select.{key} is a range {{ min?, max? }}")
            return value is not None and value >= r.get("min", -math.inf) - 1e-9 and value <= r.get("max", math.inf) + 1e-9
        if "geometry" in q:
            want = SURFACE_TYPES.get(q["geometry"])
            if want is None:
                raise Refused(f"{what}: select.geometry is one of {', '.join(SURFACE_TYPES)}")
            if f["type"] != want and not (want == "Other" and f["type"] not in SURFACE_TYPES.values()):
                return False
        if "normal" in q:
            n = unit(q["normal"])
            if f["type"] != "Plane" or not parallel(f["normal"], n) or float(np.dot(f["normal"], n)) < 0:
                return False
        if "axis" in q:
            a = self.axis_of(f)
            if a is None or not parallel(a, unit(q["axis"])):
                return False
        if "radius" in q and not within(f["radius"], q["radius"], "radius"):
            return False
        if "area" in q and not within(f["area"], q["area"], "area"):
            return False
        if "inBox" in q:
            lo, hi = np.array(q["inBox"]["min"], float) - self.tol, np.array(q["inBox"]["max"], float) + self.tol
            if not (np.all(f["center"] >= lo) and np.all(f["center"] <= hi)):
                return False
        if "at" in q:
            p = np.array(q["at"], float)
            on, _ = gmsh.model.getClosestPoint(2, f["tag"], p.tolist())
            if float(np.linalg.norm(np.array(on[:3]) - p)) > max(1e-3, 1e-3 * self.diag):
                return False
        if "any" in q and not any(self._holds(f, sub, what) for sub in q["any"]):
            return False
        if "not" in q and self._holds(f, q["not"], what):
            return False
        return True

    def axis_of(self, f):
        """A cylinder's, cone's or torus's axis direction; None for any other face. OCCT parametrises a surface of
        revolution by its angle about the axis (u), and Gmsh keeps that parametrisation: on one circle of latitude every
        normal makes the same angle with the axis, so the axis is normal to the differences of three of them."""
        if f["type"] not in ("Cylinder", "Cone", "Torus"):
            return None
        if "axis" not in f:
            lo, hi = gmsh.model.getParametrizationBounds(2, f["tag"])
            v = (lo[1] + hi[1]) / 2
            ns = [np.array(gmsh.model.getNormal(f["tag"], [lo[0] + (hi[0] - lo[0]) * t, v])[:3]) for t in (0.1, 0.45, 0.8)]
            a = np.cross(ns[0] - ns[1], ns[0] - ns[2])
            f["axis"] = a / np.linalg.norm(a) if np.linalg.norm(a) > 1e-9 else None
        return f["axis"]


# ── the mesh ─────────────────────────────────────────────────────────────────────────────────────────────────


def mesh(part, size, order, coarsest=None):
    """Tetrahedra of about `size`, finer on curved faces: 20 elements around a circle on the coarsest level, and more
    on each finer one in the same ratio, so a hole is refined with the rest and its stress can converge."""
    gmsh.option.setNumber("Mesh.MeshSizeMax", size)
    gmsh.option.setNumber("Mesh.MeshSizeMin", size / 4.0)
    gmsh.option.setNumber("Mesh.MeshSizeFromCurvature", round(20 * (coarsest or size) / size))
    gmsh.option.setNumber("Mesh.SecondOrderLinear", 0)
    gmsh.model.mesh.generate(3)
    straightened = []
    if order == 2:
        gmsh.model.mesh.setOrder(2)
        straightened = straighten_inverted()
    etype = 11 if order == 2 else 4
    inverted = inverted_elements(etype)
    if inverted:
        at = "; ".join(f"[{', '.join(f'{x:.3f}' for x in p)}]" for p in inverted[:5])
        raise Refused(f"the mesher made {len(inverted)} tetrahedra with a nonpositive Jacobian (inside out) at {at}",
                      "a sliver face or a gap thinner than the element size is there: change <mesh size>, or remove "
                      "the sliver from the part")
    n_per = 10 if order == 2 else 4
    elems = []
    for v in part.volumes:
        tags, nodes = gmsh.model.mesh.getElementsByType(etype, v)
        nodes = np.asarray(nodes, dtype=np.int64).reshape(-1, n_per)
        elems.append(nodes)
    elems = np.vstack(elems) if elems else np.zeros((0, n_per), np.int64)
    if not len(elems):
        raise Refused("the mesher made no tetrahedra", "check that the part is a closed solid, or change the mesh size")
    if order == 2:
        # Gmsh's tet10 edge nodes 8 and 9 are (2,3), (1,3); CalculiX's C3D10 wants (1,3), (2,3) (the spike's finding).
        elems[:, [8, 9]] = elems[:, [9, 8]]
    tags, xyz, _ = gmsh.model.mesh.getNodes()
    coords = {int(t): np.array(xyz[3 * i:3 * i + 3]) for i, t in enumerate(tags)}
    used = np.unique(elems)
    nodes = {int(t): coords[int(t)] for t in used}
    return nodes, elems, straightened


# Gmsh's 10-node tetrahedron: corners 0-3, then the mid-edge nodes of these edges (Gmsh's own order, before the swap
# for CalculiX in mesh()).
TET10_EDGES = ((0, 1), (1, 2), (2, 0), (3, 0), (3, 2), (3, 1))


def corners_center(corner_tags):
    return np.mean([gmsh.model.mesh.getNode(int(n))[0] for n in corner_tags], axis=0)


def inverted_elements(etype):
    """The centres of the elements whose Jacobian determinant is not positive somewhere (Gmsh's minDetJac)."""
    tags, enodes = gmsh.model.mesh.getElementsByType(etype)
    if not len(tags):
        return []
    q = np.asarray(gmsh.model.mesh.getElementQualities(tags, "minDetJac"))
    per = len(enodes) // len(tags)
    en = np.asarray(enodes, dtype=np.int64).reshape(-1, per)
    return [corners_center(en[i, :4]) for i in np.where(q <= 0)[0]]


def straighten_inverted(passes=3):
    """A quadratic tetrahedron whose mid-edge nodes were moved onto a curved face can turn inside out where the face
    curves more than the element is small (a 1 mm fillet under a 6 mm element): CalculiX then stops with "nonpositive
    jacobian determinant". Its edges are made straight (each mid-edge node back to the middle of its edge), which is
    valid wherever the linear tetrahedron is, and costs only that element's fit to the curve. Deterministic and fast;
    Gmsh's HighOrder optimiser also repairs it but took 157 s on a 146,000-element mesh. → the centres of the elements
    straightened, so the level says where."""
    done = []
    for _ in range(passes):
        tags, enodes = gmsh.model.mesh.getElementsByType(11)
        if not len(tags):
            break
        q = np.asarray(gmsh.model.mesh.getElementQualities(tags, "minDetJac"))
        bad = np.where(q <= 0)[0]
        if not len(bad):
            break
        en = np.asarray(enodes, dtype=np.int64).reshape(-1, 10)
        for i in bad:
            e = en[i]
            corner = {k: np.array(gmsh.model.mesh.getNode(int(e[k]))[0]) for k in range(4)}
            for j, (a, b) in enumerate(TET10_EDGES):
                gmsh.model.mesh.setNode(int(e[4 + j]), ((corner[a] + corner[b]) / 2).tolist(), [])
            done.append(np.mean(list(corner.values()), axis=0))
    return done


def face_nodes(tag):
    t, _, _ = gmsh.model.mesh.getNodes(2, tag, includeBoundary=True)
    return {int(x) for x in t}


FIXTURE_TYPES = ("fixed", "roller", "spring", "pin")


def fixture_kind(fx):
    """Refuses a fixture whose type or fields this kernel does not read (studies.js `studyProblems` says the same)."""
    fid, kind = fx.get("id"), fx.get("type")
    if kind not in FIXTURE_TYPES:
        raise Refused(f"fixture {fid}: type is fixed, roller, spring or pin, not {kind}")
    k = fx.get("stiffness")
    if kind == "spring" and not (isinstance(k, (int, float)) and k > 0 and math.isfinite(k)):
        raise Refused(f"fixture {fid}: a spring needs stiffness, N/mm per mm² of its faces (more than 0)")
    if kind != "spring" and k is not None:
        raise Refused(f"fixture {fid}: stiffness is a spring's, not a {kind} fixture's")
    ax = fx.get("axis")
    if kind == "pin":
        ok = isinstance(ax, dict) and all(isinstance(ax.get(key), list) and len(ax[key]) == 3 and
                                          all(isinstance(x, (int, float)) for x in ax[key]) for key in ("point", "direction"))
        if not ok or not np.linalg.norm(np.array(ax["direction"], float)) > 0:
            raise Refused(f"fixture {fid}: a pin needs axis {{ point: [x, y, z], direction: [x, y, z] }}, the line it turns about")
    elif ax is not None:
        raise Refused(f"fixture {fid}: axis is a pin's, not a {kind} fixture's")


def fixture_box(fx):
    """A fixture's region: { inBox: { min, max } } (the criterion's region, the same words). → (lo, hi)."""
    box = (fx.get("region") or {}).get("inBox") if isinstance(fx.get("region"), dict) else None
    try:
        lo, hi = np.array(box["min"], float), np.array(box["max"], float)
        assert lo.shape == (3,) and hi.shape == (3,) and np.all(lo <= hi)
    except Exception:
        raise Refused(f"fixture {fx.get('id')}: region is {{ inBox: {{ min: [x, y, z], max: [x, y, z] }} }}",
                      "a box around the patch, line or point of its faces that is held")
    return lo, hi


def patch_boundary(tag, held):
    """The held nodes of a face that share a surface triangle with a node that is not held."""
    out = set()
    for t in face_triangles(tag):
        if any(n in held for n in t) and not all(n in held for n in t):
            out.update(n for n in t if n in held)
    return out


def face_triangles(tag):
    """The surface triangles of a face, as node lists: 3 corners, then the 3 mid-side nodes of a quadratic one."""
    types, _, nodes = gmsh.model.mesh.getElements(2, tag)
    out = []
    for et, ns in zip(types, nodes):
        n_per = {2: 3, 9: 6}.get(int(et))
        if not n_per:
            continue
        ns = np.asarray(ns, dtype=np.int64).reshape(-1, n_per)
        out.extend(ns.tolist())
    return out


def consistent_loads(tris, nodes, traction):
    """Nodal forces of a uniform traction (N/mm²) on triangles: corners A/3 each on a linear triangle; on a quadratic
    one the corners take nothing and each mid-side node A/3 (the consistent load of the 6-node triangle)."""
    f = {}
    for t in tris:
        a, b, c = (nodes[t[0]], nodes[t[1]], nodes[t[2]])
        nrm = np.cross(b - a, c - a)
        area = 0.5 * float(np.linalg.norm(nrm))
        tr = traction(nrm / (2 * area) if area > 0 else np.zeros(3)) * area
        carriers = t[3:6] if len(t) == 6 else t[:3]
        for n in carriers:
            f[n] = f.get(n, np.zeros(3)) + tr / 3.0
    return f


def tri_area(tris, nodes):
    s = 0.0
    for t in tris:
        a, b, c = (nodes[t[0]], nodes[t[1]], nodes[t[2]])
        s += 0.5 * float(np.linalg.norm(np.cross(b - a, c - a)))
    return s


# ── restraint: do the fixtures remove the six rigid-body modes ───────────────────────────────────────────────


def restraint_rank(rows):
    """Rows are (point, direction) of each constrained degree of freedom. A rigid motion (v, w) moves a point p by
    v + w × p, so the constraint d · (v + w × p) = 0 is the row [d, p × d]. Rank 6: no rigid motion is left."""
    if not rows:
        return 0
    m = np.array([np.concatenate([d, np.cross(p, d)]) for p, d in rows])
    return int(np.linalg.matrix_rank(m, tol=1e-9 * max(1.0, float(np.abs(m).max()))))


# ── CalculiX's files ─────────────────────────────────────────────────────────────────────────────────────────


FRD_ROW = re.compile(r"^ -1")


def read_frd(path):
    """The node blocks of an .frd: { "DISP": {node: [ux, uy, uz]}, "STRESS": {node: [sxx, syy, szz, sxy, syz, szx]},
    "FORC": {node: [fx, fy, fz]} }. A row is ' -1', the node in 10 columns, then values of 12 columns each."""
    blocks, name = {}, None
    with open(path) as f:
        for line in f:
            if line.startswith(" -4"):
                name = line.split()[1]
                blocks[name] = {}
                continue
            if line.startswith(" -3"):
                name = None
                continue
            if name and FRD_ROW.match(line):
                node = int(line[3:13])
                body = line[13:].rstrip("\n")
                vals = [float(body[i:i + 12]) for i in range(0, len(body) - len(body) % 12, 12)]
                blocks[name][node] = vals
    return blocks


def von_mises(s):
    sxx, syy, szz, sxy, syz, szx = s[:6]
    return math.sqrt(0.5 * ((sxx - syy) ** 2 + (syy - szz) ** 2 + (szz - sxx) ** 2) + 3 * (sxy ** 2 + syz ** 2 + szx ** 2))


def write_deck(path, nodes, elems, order, material, fixed, rollers, loads, springs=None, pins=(), solver="pastix"):
    """`springs`: { node: N/mm } in each direction (SPRING1 to the ground); `pins`: [(id, point, direction, nodes)],
    each a node of its own whose first freedom is the pin's angle θ, and each pinned node tied to it."""
    etype = "C3D10" if order == 2 else "C3D4"
    with open(path, "w") as f:
        f.write("** CommandAGI fea kernel: one load case at one mesh level. Units mm, N, MPa, t.\n")
        f.write("*NODE,NSET=NALL\n")
        f.write("".join(f"{n},{p[0]:.12g},{p[1]:.12g},{p[2]:.12g}\n" for n, p in sorted(nodes.items())))
        f.write(f"*ELEMENT,TYPE={etype},ELSET=EALL\n")
        f.write("".join(f"{i + 1}," + ",".join(str(int(x)) for x in e) + "\n" for i, e in enumerate(elems)))
        if fixed:
            f.write("*NSET,NSET=NFIX\n" + "".join(f"{n},\n" for n in sorted(fixed)))
        f.write(f"*MATERIAL,NAME=M\n*ELASTIC\n{material['E']:.12g},{material['nu']:.12g}\n")
        f.write("*SOLID SECTION,ELSET=EALL,MATERIAL=M\n")
        e = len(elems)
        for n, k in sorted((springs or {}).items()):
            for i in range(3):
                e += 1
                f.write(f"*ELEMENT,TYPE=SPRING1,ELSET=K{e}\n{e},{n}\n*SPRING,ELSET=K{e}\n{i + 1}\n{k:.12g}\n")
        top = max(nodes) if nodes else 0
        held, angles = [], []
        if pins:
            f.write("*NODE\n" + "".join(f"{top + j + 1},{c[0]:.12g},{c[1]:.12g},{c[2]:.12g}\n" for j, (_, c, _, _) in enumerate(pins)))
            f.write("*EQUATION\n")
            for j, (_, c, a, ns) in enumerate(pins):
                angles.append(top + j + 1)
                for n in ns:
                    t = np.cross(a, nodes[n] - c)
                    for i in range(3):
                        if abs(t[i]) <= 1e-12 * max(1.0, float(np.linalg.norm(nodes[n] - c))):
                            held.append((n, i + 1))
                        else:
                            f.write(f"2\n{n},{i + 1},1,{top + j + 1},1,{-t[i]:.12g}\n")
        if rollers:
            f.write("*EQUATION\n")
            for n, d in rollers:
                order_ = sorted(range(3), key=lambda i: -abs(d[i]))
                f.write("3\n" + ",".join(f"{n},{i + 1},{d[i]:.12g}" for i in order_) + "\n")
        f.write(f"*STEP\n*STATIC, SOLVER={solver.upper()}\n")
        if fixed or held or angles:
            f.write("*BOUNDARY\n" + ("NFIX,1,3\n" if fixed else "") + "".join(f"{n},{i},{i}\n" for n, i in held)
                    + "".join(f"{r},2,3\n" for r in angles))
        f.write("*CLOAD\n")
        for n, v in sorted(loads.items()):
            for i in range(3):
                if v[i] != 0.0:
                    f.write(f"{n},{i + 1},{v[i]:.15g}\n")
        f.write("*NODE FILE\nU,RF\n*EL FILE\nS\n*END STEP\n")


# ── the op ───────────────────────────────────────────────────────────────────────────────────────────────────


def check(id_, ok, detail, value=None, limit=None):
    status = "unknown" if ok is None else ("pass" if ok else "fail")
    rec = {"id": id_, "status": status, "detail": detail}
    if value is not None:
        rec["value"] = value
    if limit is not None:
        rec["limit"] = limit
    return rec


def region_mask(region, coords, part, picks):
    """Which nodes a criterion's region holds: { faces: <pick> } (nodes on those faces), { inBox: { min, max } },
    { not: <region> }; none: every node."""
    if not region:
        return np.ones(len(coords), bool)
    if "not" in region:
        return ~region_mask(region["not"], coords, part, picks)
    if "inBox" in region:
        lo, hi = np.array(region["inBox"]["min"], float), np.array(region["inBox"]["max"], float)
        return np.all((coords >= lo - part.tol) & (coords <= hi + part.tol), axis=1)
    if "faces" in region:
        tags = part.select(region["faces"], "a criterion's region")
        on = set()
        for t in tags:
            on |= face_nodes(t)
        return np.array([n in on for n in picks["order"]])
    raise Refused("a region is { faces }, { inBox } or { not: region }")


def hotspots(part, fixture_groups, load_groups):
    """Where a stress peak is a number of the mesh, not of the part: the edges of fixed faces, the edges of loaded
    faces, and re-entrant (concave) edges. Each is a list of sample points with its kind and, for a fixture's or a
    load's edge, what it is the edge of ("fixture ends"). A group is (label, face tags)."""
    spots = []
    edge_face = {}
    for s in part.faces:
        for _, c in gmsh.model.getBoundary([(2, s)], combined=False, oriented=False):
            edge_face.setdefault(abs(c), set()).add(s)

    def samples(c):
        lo, hi = gmsh.model.getParametrizationBounds(1, abs(c))
        ts = np.linspace(lo[0], hi[0], 9)
        pts = gmsh.model.getValue(1, abs(c), ts.tolist())
        return np.array(pts).reshape(-1, 3)

    for kind, groups in (("fixture edge", fixture_groups), ("load edge", load_groups)):
        tags = {t for _, ts in groups for t in ts}
        for label, ts in groups:
            for s in ts:
                for _, c in gmsh.model.getBoundary([(2, s)], combined=False, oriented=False):
                    # An edge between two faces of the same kind of patch is inside the patch, not its edge.
                    if edge_face.get(abs(c), set()) <= tags:
                        continue
                    spots.append({"kind": kind, "of": label, "curve": abs(c), "points": samples(c)})
    eps = max(part.tol * 10, 1e-3 * part.diag)
    for c, fs in edge_face.items():
        if len(fs) != 2:
            continue
        p = samples(c)[4]
        normals = []
        for s in fs:
            q, uv = gmsh.model.getClosestPoint(2, s, p.tolist())
            n = np.array(gmsh.model.getNormal(s, uv)[:3])
            n = n / (np.linalg.norm(n) or 1)
            if part.inside(np.array(q[:3]) + eps * n):
                n = -n
            normals.append(n)
        # Tangent faces (a fillet's edge) are not a corner.
        if float(np.dot(normals[0], normals[1])) > math.cos(math.radians(10)):
            continue
        bis = normals[0] + normals[1]
        if np.linalg.norm(bis) < 1e-9:
            continue
        # A convex edge has material behind the bisector of the outward normals; a re-entrant edge has it in front.
        if part.inside(p + eps * bis / np.linalg.norm(bis)):
            spots.append({"kind": "re-entrant edge", "curve": abs(c), "points": samples(c), "faces": list(fs),
                          "normals": normals})
    return spots


def face_width(s, c, mid, t, toward, tol):
    """How far face `s` reaches from its edge `c`, at the edge's middle `mid`: across the face, in the plane normal to
    the edge (`t`), to the face's next boundary on the face's own side (`toward`). None when no boundary crosses it."""
    best = None
    for _, b in gmsh.model.getBoundary([(2, s)], combined=False, oriented=False):
        b = abs(b)
        if b == c:
            continue
        lo, hi = gmsh.model.getParametrizationBounds(1, b)
        pts = np.array(gmsh.model.getValue(1, b, np.linspace(lo[0], hi[0], 65).tolist())).reshape(-1, 3)
        h = (pts - mid) @ t
        for i in range(len(pts) - 1):
            if h[i] * h[i + 1] > 0 or (h[i] == 0 and h[i + 1] == 0):
                continue
            f = h[i] / (h[i] - h[i + 1]) if h[i] != h[i + 1] else 0.0
            q = pts[i] + f * (pts[i + 1] - pts[i]) - mid
            if float(q @ toward) <= tol:
                continue
            d = float(np.linalg.norm(q))
            if best is None or d < best:
                best = d
    return best


def corner_room(part, spot):
    """What round a re-entrant edge can take: each face's width at the edge's middle (`face_width`), the open angle
    between the faces, and the radius a fillet of that edge may have, its tangent line on each face (r / tan(φ/2) from
    the edge) within the face's width. Pure geometry of the part; the remedy is the caller's (studies.js)."""
    pts = spot["points"]
    mid = pts[len(pts) // 2]
    t = pts[min(len(pts) - 1, len(pts) // 2 + 1)] - pts[max(0, len(pts) // 2 - 1)]
    t = t / (np.linalg.norm(t) or 1.0)
    # The normals `hotspots` kept point into the material at a re-entrant edge: its outward test probes from a point on
    # the edge, which lies on the other face, so it reads inside and turns them (and the bisector test relies on it).
    n1, n2 = -spot["normals"][0], -spot["normals"][1]
    # The open (air-side) angle of a re-entrant corner: π less the angle between the outward normals.
    phi = math.pi - math.acos(max(-1.0, min(1.0, float(n1 @ n2))))
    tol = max(part.tol * 10, 1e-3)
    widths = []
    for s, n, other in ((spot["faces"][0], n1, n2), (spot["faces"][1], n2, n1)):
        w = np.cross(n, t)
        # A face of a re-entrant corner runs away from the edge toward where the other face's normal points.
        w = w if float(w @ other) >= 0 else -w
        widths.append(face_width(s, spot["curve"], mid, t, w / (np.linalg.norm(w) or 1.0), tol))
    known = [x for x in widths if x is not None]
    room = min(known) * math.tan(phi / 2) if known else None
    return {"widths": [None if x is None else round(x, 4) for x in widths], "angle": round(math.degrees(phi), 2),
            **({"radius": round(room, 4)} if room is not None else {})}


def corner_chain(c, reentrant, limit=24):
    """The re-entrant edges joined to edge `c` through their ends, `c` first: a round of `c` alone would stop against a
    sharp inside edge at each end it shares (the end of a wall, as long as the wall is thick), so its remedy rounds the
    chain. At most `limit` edges."""
    chain, todo = [c], [c]
    while todo and len(chain) < limit:
        x = todo.pop()
        for _, v in gmsh.model.getBoundary([(1, x)], combined=False, oriented=False):
            up, _ = gmsh.model.getAdjacencies(0, abs(v))
            for y in up:
                y = abs(int(y))
                if y in reentrant and y not in chain and len(chain) < limit:
                    chain.append(y)
                    todo.append(y)
    return chain


def solve(step_path, study, params, work):
    """One load case of one study at one mesh level. Returns { outputs: {name: path}, result }."""
    t0 = time.time()
    if study.get("units", UNITS) != UNITS:
        raise Refused(f"units must be {UNITS} (mm, N, MPa, tonnes), not {study.get('units')}")
    kind = study.get("kind", "structural")
    if kind != "structural":
        raise Refused(f"this kernel answers structural studies, not {kind}")
    size = float(params["size"])
    order = int(params.get("order", 2))
    material = params.get("material") or {}
    case_id = params.get("loadCase")
    cases = study.get("loadCases") or []
    case = next((c for c in cases if c.get("id") == case_id), None) if case_id else (cases[0] if len(cases) == 1 else None)
    if case is None:
        raise Refused(f"no load case {case_id!r}: the study has {', '.join(c.get('id', '?') for c in cases) or 'none'}")
    checks = []

    checks.append(check("units", True, f"the study declares {UNITS}; material values were converted to it by code",
                        value=UNITS))
    mat_ok = all(isinstance(material.get(k), (int, float)) and material[k] > 0 for k in ("E",)) and \
        isinstance(material.get("nu"), (int, float)) and 0 <= material["nu"] < 0.5
    checks.append(check("material", mat_ok and bool(material.get("source")),
                        f"{material.get('grade', '?')}: E {material.get('E')} MPa, ν {material.get('nu')} "
                        f"({material.get('source') or 'no source'})"))
    if not mat_ok:
        raise Refused("the material needs E (MPa, > 0) and ν (0 ≤ ν < 0.5)", "name a grade of the materials table")
    checks.append(check("element", order == 2,
                        "quadratic tetrahedra (C3D10)" if order == 2 else
                        "linear tetrahedra (C3D4) lock in bending: 53% of a cantilever's deflection on a coarse mesh "
                        "(docs/research/engineering-agents.md § the spike); use order 2"))

    # Not interruptible: the service solves in a request thread, where Python refuses Gmsh's signal handler.
    gmsh.initialize(["gmsh", "-nopopup"], readConfigFiles=False, interruptible=False)
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        # One thread: Gmsh's threaded meshing gives a different mesh on each run, and the kernel contract promises the
        # same outputs for the same inputs and build.
        gmsh.option.setNumber("General.NumThreads", 1)
        part = Part(step_path)

        # References: every fixture and load names faces that exist on this build.
        refs, missing = [], []
        fixtures = study.get("fixtures") or []
        fix_tags, roller_tags, spring_tags, pin_tags = [], [], [], []
        for fx in fixtures:
            fixture_kind(fx)
            tags = part.select(fx.get("faces"), f"fixture {fx.get('id')}")
            refs.append({"id": fx.get("id"), "kind": "fixture", "faces": tags,
                         "area": sum(part.faces[t]["area"] for t in tags)})
            if not tags:
                missing.append(f"fixture {fx.get('id')}")
            {"roller": roller_tags, "spring": spring_tags, "pin": pin_tags}.get(fx["type"], fix_tags).extend((t, fx) for t in tags)
        loads = case.get("loads") or []
        load_tags, load_groups = [], []
        for ld in loads:
            tags = part.select(ld.get("faces"), f"load {ld.get('id')}")
            refs.append({"id": ld.get("id"), "kind": "load", "faces": tags,
                         "area": sum(part.faces[t]["area"] for t in tags)})
            if not tags:
                missing.append(f"load {ld.get('id')}")
            load_tags.extend(tags)
            load_groups.append((f"load {ld.get('id')}", tags))
        checks.append(check("references", not missing,
                            "every fixture and load picks faces of the built part" if not missing else
                            f"no face matches {', '.join(missing)}"))
        if missing:
            return {"outputs": {}, "result": {"checks": checks, "references": refs, "solved": False}}

        nodes, elems, straightened = mesh(part, size, order, params.get("coarsest"))
        checks.append(check("mesh", True, "every tetrahedron has a positive Jacobian" if not straightened else
                            f"{len(straightened)} quadratic tetrahedra were inside out where a face curves more than "
                            "the element is small; their edges were made straight (at "
                            + "; ".join(f"[{', '.join(f'{x:.3f}' for x in p)}]" for p in straightened[:5])
                            + ("…" if len(straightened) > 5 else "") + ")", value=len(straightened)))

        # A fixture with a region holds only the nodes of its faces inside it: a hinge leaf, a latch, a bolt's washer,
        # or a line of nodes (a hinge's axis: the part may turn about it) or one point.
        held, patch_edges = {}, {}
        for t, fx in fix_tags + roller_tags + spring_tags + pin_tags:
            ns = face_nodes(t)
            if fx.get("region") is not None:
                lo, hi = fixture_box(fx)
                ns = {n for n in ns if np.all(nodes[n] >= lo - part.tol) and np.all(nodes[n] <= hi + part.tol)}
                edge = patch_boundary(t, ns)
                if edge:
                    patch_edges.setdefault(f"fixture {fx.get('id')}", []).extend(nodes[n] for n in edge)
            held.setdefault(fx.get("id"), set()).update((t, n) for n in ns)
        for fx in fixtures:
            if fx.get("region") is not None and not held.get(fx.get("id")):
                raise Refused(f"fixture {fx.get('id')}: its region holds no node of its faces at h {size:g} mm",
                              "make the region reach the faces (a box around them), or the mesh finer")
        fixed = {n for t, fx in fix_tags for tt, n in held.get(fx.get("id"), ()) if tt == t}
        rollers = []
        roller_seen = set()
        for t, fx in roller_tags:
            n = part.faces[t]["normal"]
            for tt, nd in held.get(fx.get("id"), ()):
                if tt == t and nd not in fixed and nd not in roller_seen:
                    roller_seen.add(nd)
                    rollers.append((nd, n))
        # A spring holds each node of its patch with its stiffness per area times the node's share of the patch's area
        # (the share a uniform load gives it: the mid-side nodes of a quadratic triangle), in all three directions.
        springs = {}
        for fx in fixtures:
            if fx["type"] != "spring":
                continue
            tris = [tr for t, f2 in spring_tags if f2 is fx for tr in face_triangles(t)
                    if all((t, n) in held.get(fx.get("id"), ()) for n in tr)]
            share = consistent_loads(tris, nodes, lambda nrm: np.array([1.0, 0.0, 0.0]))
            got = {n: float(fx["stiffness"]) * float(v[0]) for n, v in share.items() if n not in fixed and v[0] > 0}
            if not got:
                raise Refused(f"fixture {fx.get('id')}: its spring holds no surface triangle of its faces at h {size:g} mm",
                              "make its region larger than one element")
            for n, k in got.items():
                springs[n] = springs.get(n, 0.0) + k
        # A pin holds its nodes to turning together about its axis: each node moves by θ a × (p − c), one θ per pin.
        pins = []
        for fx in fixtures:
            if fx["type"] != "pin":
                continue
            c, a = np.array(fx["axis"]["point"], float), unit(fx["axis"]["direction"])
            ns = sorted({n for _, n in held.get(fx.get("id"), ())} - fixed)
            pins.append((fx.get("id"), c, a, ns))
        seen = {n: "a roller" for n in roller_seen}
        for pid, _, _, ns in pins:
            for n in ns:
                if n in seen:
                    raise Refused(f"fixture {pid}: a node it holds ({np.round(nodes[n], 3).tolist()}) is also held by {seen[n]}",
                                  "a node takes one support besides fixed: make the regions apart")
                seen[n] = f"pin {pid}"
        rows = [(nodes[n], e) for n in fixed for e in np.eye(3)] + [(nodes[n], d) for n, d in rollers]
        rows += [(nodes[n], e) for n in springs for e in np.eye(3)]
        for _, c, a, ns in pins:
            for n in ns:
                t = np.cross(a, nodes[n] - c)
                if np.linalg.norm(t) < 1e-9:
                    rows += [(nodes[n], e) for e in np.eye(3)]
                else:
                    rows += [(nodes[n], a), (nodes[n], np.cross(t / np.linalg.norm(t), a))]
        rank = restraint_rank(rows)
        checks.append(check("restraint", rank == 6,
                            "the fixtures remove the six rigid-body modes" if rank == 6 else
                            f"the fixtures leave {6 - rank} rigid-body mode(s) free: add a fixture", value=rank, limit=6))
        if rank < 6:
            return {"outputs": {}, "result": {"checks": checks, "references": refs, "solved": False}}

        # Loads: a total force spread over its faces by area, or a pressure on them (positive pushes into the part).
        f_ext = {}
        applied = np.zeros(3)
        for ld in loads:
            tags = part.select(ld.get("faces"), f"load {ld.get('id')}")
            tris = [t for s in tags for t in face_triangles(s)]
            area = tri_area(tris, nodes)
            if ld.get("type") == "force":
                total = np.array(ld["total"], float)
                fl = consistent_loads(tris, nodes, lambda n, tr=total / area: tr)
            elif ld.get("type") == "pressure":
                p = float(ld["value"])
                fl = {}
                eps = max(part.tol * 10, 1e-3 * part.diag)
                for tr in tris:
                    # A triangle's winding may point either way: its outward side is the one outside the part.
                    a, b, c = (nodes[tr[0]], nodes[tr[1]], nodes[tr[2]])
                    nn = np.cross(b - a, c - a)
                    nn = nn / (np.linalg.norm(nn) or 1)
                    sgn = -1.0 if part.inside((a + b + c) / 3 + eps * nn) else 1.0
                    for k, v in consistent_loads([tr], nodes, lambda n, sg=sgn: -p * sg * n).items():
                        fl[k] = fl.get(k, np.zeros(3)) + v
            else:
                raise Refused(f"load {ld.get('id')}: type is force or pressure")
            for k, v in fl.items():
                f_ext[k] = f_ext.get(k, np.zeros(3)) + v
        for v in f_ext.values():
            applied += v
        # A load on a fixed node goes straight into the support: it is applied, and its reaction balances it.
        deck = os.path.join(work, "job.inp")
        # A place's bound on a level (FEA_MAX_NODES: Cloudflare's FeaSolver, 12 GiB, about 1.5 million nodes with the
        # iterative solver; docs/next/serverless.md § B, the FEA). A level over it is refused with both numbers: the
        # study reads that level not answered, and its evidence names the cap.
        cap = int(os.environ.get("FEA_MAX_NODES") or 0)
        if cap and len(nodes) > cap:
            raise Refused(f"this level's mesh has {len(nodes)} nodes, over this place's bound of {cap} nodes (12 GiB): coarsen the study's finest level, or give the loaded region a study of its own")
        # Every node's three displacements: an upper bound of the equations, known before the deck is written.
        solver, choice = choose_solver(3 * len(nodes), memory_available(), ccx_threads())
        write_deck(deck, nodes, elems, order, material, fixed, rollers, f_ext, springs, pins, solver)
        ran = {"equationSolver": solver, "threads": ccx_threads() if solver == "pastix" else 1, "choice": choice}

        timeout = float(params.get("timeout") or CCX_TIMEOUT_S)
        try:
            r = subprocess.run([CCX, "-i", "job"], cwd=work, capture_output=True, text=True, timeout=timeout, env=ccx_env(solver))
            log = (r.stdout or "") + (r.stderr or "")
        except subprocess.TimeoutExpired as e:
            out = e.stdout or ""
            r, log = None, out.decode(errors="replace") if isinstance(out, bytes) else out
        with open(os.path.join(work, "ccx.log"), "w") as f:
            f.write(log)
        frd = os.path.join(work, "job.frd")
        if r is None:
            checks.append(check("solve", False, f"CalculiX did not finish in {timeout:g} s ({len(nodes)} nodes): raise "
                                "<solver timeout={…}> (seconds), or make the finest level coarser"))
            return {"outputs": {"deck": deck}, "result": {"checks": checks, "references": refs, "solved": False, "solver": ran}}
        if r.returncode != 0 or not os.path.exists(frd) or "*ERROR" in log:
            singular = re.search(r"zero pivot|singular|nonpositive", log, re.I)
            detail = ("the stiffness matrix is singular: " if singular else "CalculiX failed: ") + " ".join(log.strip().splitlines()[-3:])
            if r.returncode == -signal.SIGKILL:
                # The kernel never kills ccx (a timeout is the TimeoutExpired above), so this is the system's OOM killer.
                # The level's line adds the solver choice and its estimate.
                detail = (f"CalculiX was killed (SIGKILL) at {len(nodes)} nodes: the computer ran out of memory, most "
                          "likely. Make the finest level coarser, or give the kernel more memory")
            rec = check("solve", False, detail)
            bad = re.search(r"jacobian determinant in element (\d+)", log)
            if bad and 0 < int(bad.group(1)) <= len(elems):
                # The deck numbers the elements from 1 in the order of `elems`.
                at = [round(float(x), 3) for x in np.mean([nodes[int(n)] for n in elems[int(bad.group(1)) - 1][:4]], axis=0)]
                rec["detail"] += f" (element {bad.group(1)} is at {at})"
                rec["where"] = {"at": at}
            checks.append(rec)
            return {"outputs": {"deck": deck}, "result": {"checks": checks, "references": refs, "solved": False, "solver": ran}}

        blocks = read_frd(frd)
        disp, stress, forc = blocks.get("DISP", {}), blocks.get("STRESS", {}), blocks.get("FORC", {})
        order_ = sorted(nodes)
        coords = np.array([nodes[n] for n in order_])
        u = np.array([disp.get(n, [np.nan] * 3)[:3] for n in order_])
        vm = np.array([von_mises(stress[n]) if n in stress else np.nan for n in order_])
        if np.isnan(u).any() or np.isnan(vm).any():
            checks.append(check("solve", False, "CalculiX wrote no displacement or stress for some nodes"))
            return {"outputs": {"deck": deck, "frd": frd}, "result": {"checks": checks, "references": refs, "solved": False, "solver": ran}}

        # Equilibrium and the residual, from the forces CalculiX wrote (RF: K u at every node), never from its log.
        rf = {n: np.array(forc.get(n, [0, 0, 0])[:3]) for n in order_}
        pinned = {n for _, _, _, ns in pins for n in ns}
        support = set(fixed) | roller_seen | pinned
        reac_f, reac_m = np.zeros(3), np.zeros(3)
        app_m = np.zeros(3)
        for n in support:
            # At a supported node K u = f_ext + reaction.
            rx = rf[n] - f_ext.get(n, np.zeros(3))
            reac_f += rx
            reac_m += np.cross(nodes[n], rx)
        # A spring's node is free: CalculiX's force there holds the spring's, and the spring's reaction is −k u.
        for n, k in springs.items():
            rx = -k * np.array(disp[n][:3])
            reac_f += rx
            reac_m += np.cross(nodes[n], rx)
        for n, v in f_ext.items():
            app_m += np.cross(nodes[n], v)
        # The loads' own size, not their sum: a couple (a servo's stall torque on two screws) sums to zero force.
        scale_f = max(np.linalg.norm(applied), sum(float(np.linalg.norm(v)) for v in f_ext.values()), 1e-30)
        scale_m = max(np.linalg.norm(app_m), scale_f * part.diag * 1e-3, 1e-30)
        eq_f = float(np.linalg.norm(reac_f + applied) / scale_f)
        eq_m = float(np.linalg.norm(reac_m + app_m) / scale_m)
        checks.append(check("equilibrium", eq_f <= EQUILIBRIUM_TOL and eq_m <= EQUILIBRIUM_TOL,
                            f"Σ reactions + Σ loads = {np.round(reac_f + applied, 6).tolist()} N "
                            f"({eq_f:.2e} of the load), moments {eq_m:.2e}",
                            value=max(eq_f, eq_m), limit=EQUILIBRIUM_TOL))
        # At a free node K u must equal the applied force; a roller node is free in its tangent plane.
        res_sq, f_sq = 0.0, 0.0
        for n in order_:
            fe = f_ext.get(n, np.zeros(3))
            f_sq += float(fe @ fe)
            if n in fixed or n in pinned:
                continue
            diff = rf[n] - fe
            if n in roller_seen:
                d = dict(rollers).get(n)
                diff = diff - np.dot(diff, d) * d
            res_sq += float(diff @ diff)
        # A pin's angle is free: the forces on its nodes have no moment about its axis.
        for _, c, ax, ns in pins:
            m = sum(float((rf[n] - f_ext.get(n, np.zeros(3))) @ np.cross(ax, nodes[n] - c)) for n in ns)
            res_sq += m * m / max(sum(float(np.cross(ax, nodes[n] - c) @ np.cross(ax, nodes[n] - c)) for n in ns), 1e-30)
        residual = math.sqrt(res_sq) / max(math.sqrt(f_sq), 1e-30)
        checks.append(check("residual", residual <= RESIDUAL_TOL,
                            f"|K u − f| over the free degrees of freedom is {residual:.2e} of |f|",
                            value=residual, limit=RESIDUAL_TOL))

        # Quantities: the global peaks, and each criterion's quantity in its region, with where it is.
        umag = np.linalg.norm(u, axis=1)
        picks = {"order": order_}
        fix_groups = {}
        for t, fx in fix_tags + roller_tags + spring_tags + pin_tags:
            if fx.get("region") is None:
                fix_groups.setdefault(f"fixture {fx.get('id')}", []).append(t)
        spots = hotspots(part, list(fix_groups.items()), load_groups)
        # A held patch's edge is where its nodes meet the free ones: its own nodes, spaced about one element apart.
        spots += [{"kind": "fixture edge", "of": label, "points": np.array(pts), "spacing": size}
                  for label, pts in patch_edges.items()]
        r_hot = float(params.get("hotspotRadius") or 2 * size)

        def near_spot(p):
            """(distance, kind of the nearest spot, what every spot as near is the edge of): a point at the corner of a
            load pad that a fixture also holds is on the edge of both, and both are named."""
            near = []
            for s in spots:
                if "curve" in s:
                    # The distance to the edge itself.
                    q, _ = gmsh.model.getClosestPoint(1, s["curve"], list(map(float, p)))
                    d, spacing = float(np.linalg.norm(np.array(q[:3]) - p)), 0.0
                else:
                    # A held patch's edge is its nodes: the distance to it is at most this plus half their spacing.
                    d, spacing = float(np.min(np.linalg.norm(s["points"] - p, axis=1))), s["spacing"]
                if d <= r_hot + spacing / 2:
                    near.append((d - spacing / 2, s))
            if not near:
                return None
            d0, s0 = min(near, key=lambda x: x[0])
            of = sorted({s["of"] for d, s in near if "of" in s and d <= d0 + max(part.tol * 10, 1e-6 * part.diag)})
            return (d0, s0["kind"], of, s0)

        reentrant = {s["curve"]: s for s in spots if s["kind"] == "re-entrant edge"}

        def signature(s):
            pts = s["points"]
            r4 = lambda p: [round(float(x), 4) for x in p]
            return {"from": r4(pts[0]), "to": r4(pts[-1]), "point": r4(pts[len(pts) // 2]),
                    "length": round(float(np.sum(np.linalg.norm(np.diff(pts, axis=0), axis=1))), 4),
                    "room": corner_room(part, s)}

        def edge_of(s):
            """A re-entrant edge by its ends, its middle and its length: what a fillet's edge pick reads (the SDK's
            edge signature { point, length, dir }), so a remedy names the edge, not a node beside it. With the room a
            round has there (`corner_room`) and the sharp inside edges it joins at its ends (`chain`, each with its
            own signature and room)."""
            rec = signature(s)
            chain = corner_chain(s["curve"], reentrant)
            if len(chain) > 1:
                rec["chain"] = [signature(reentrant[c]) for c in chain[1:]]
            return rec

        def node_spot_mask():
            m = np.zeros(len(coords), bool)
            for s in spots:
                pts = s["points"]
                # Dense enough: the edge sampled at 9 points; refine with linear interpolation between them.
                dense = pts if "spacing" in s or len(pts) < 2 else np.vstack([np.linspace(pts[i], pts[i + 1], 6) for i in range(len(pts) - 1)])
                for p in dense:
                    m |= np.linalg.norm(coords - p, axis=1) <= r_hot
            return m

        hot = node_spot_mask()

        def peak(values, mask, sign=1.0):
            idx = np.where(mask)[0]
            if not len(idx):
                return None
            i = idx[np.argmax(sign * values[idx])]
            return {"value": float(values[i]), "at": [round(float(x), 6) for x in coords[i]]}

        def quantity(q, mask):
            base, _, agg = q.rpartition(".")
            if q == "displacement.max":
                return peak(umag, mask)
            m = re.fullmatch(r"displacement\.([xyz])\.(max|min)", q)
            if m:
                comp = u[:, "xyz".index(m.group(1))]
                return peak(comp, mask, 1.0 if m.group(2) == "max" else -1.0)
            if q == "vonMises.max":
                return peak(vm, mask)
            raise Refused(f"quantity {q!r} is not computed: displacement.max, displacement.<x|y|z>.<max|min>, vonMises.max")

        quantities = []
        for cr in study.get("criteria") or []:
            if cr.get("loadCase") and cr["loadCase"] != case["id"]:
                continue
            mask = region_mask(cr.get("region"), coords, part, picks)
            q = quantity(cr["quantity"], mask)
            if q is None:
                quantities.append({"criterion": cr["id"], "quantity": cr["quantity"], "value": None,
                                   "detail": "its region holds no node"})
                continue
            rec = {"criterion": cr["id"], "quantity": cr["quantity"], **q}
            spot = near_spot(np.array(q["at"]))
            if spot:
                rec["near"] = spot[1]
                if spot[2]:
                    rec["of"] = spot[2]
                if spot[1] == "re-entrant edge" and "curve" in spot[3]:
                    rec["edge"] = edge_of(spot[3])
            if cr["quantity"].startswith("vonMises"):
                away = quantity(cr["quantity"], mask & ~hot)
                if away:
                    rec["away"] = away
            quantities.append(rec)

        g_u = peak(umag, np.ones(len(coords), bool))
        g_vm = peak(vm, np.ones(len(coords), bool))
        if g_vm:
            s = near_spot(np.array(g_vm["at"]))
            if s:
                g_vm["near"] = s[1]

        # The view's field: the boundary's triangles (corners), each node's displacement and von Mises stress.
        surf_nodes, tris = {}, []
        for s in part.faces:
            for t in face_triangles(s):
                tri = []
                for n in t[:3]:
                    if n not in surf_nodes:
                        surf_nodes[n] = len(surf_nodes)
                    tri.append(surf_nodes[n])
                tris.append(tri)
        index = {n: i for i, n in enumerate(order_)}
        field = {
            "units": UNITS,
            "positions": [round(float(x), 5) for n in surf_nodes for x in nodes[n]],
            "displacement": [float(f"{x:.6g}") for n in surf_nodes for x in u[index[n]]],
            "vonMises": [float(f"{vm[index[n]]:.6g}") for n in surf_nodes],
            "triangles": [i for t in tris for i in t],
        }
        field_path = os.path.join(work, "field.json")
        with open(field_path, "w") as f:
            json.dump(field, f, separators=(",", ":"))

        ver = re.search(r"Version\s+([\d.]+)", log)
        result = {
            "solved": True,
            "loadCase": case["id"],
            "level": {"size": size, "order": order, "nodes": len(nodes), "elements": int(len(elems))},
            "references": refs,
            "applied": {"force": applied.round(9).tolist(), "moment": app_m.round(9).tolist()},
            "reactions": {"force": reac_f.round(9).tolist(), "moment": reac_m.round(9).tolist()},
            "quantities": quantities,
            "peaks": {"displacement": g_u, "vonMises": g_vm},
            "hotspots": [{"kind": s["kind"], "at": [round(float(x), 6) for x in s["points"][len(s["points"]) // 2]]} for s in spots],
            "hotspotRadius": r_hot,
            "checks": checks,
            "solver": {"ccx": ver.group(1) if ver else None, **ran, "gmsh": gmsh.__version__, "seconds": round(time.time() - t0, 3)},
        }
        return {"outputs": {"deck": deck, "frd": frd, "field": field_path}, "result": result}
    finally:
        gmsh.finalize()

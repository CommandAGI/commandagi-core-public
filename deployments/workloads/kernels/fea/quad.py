"""A part's quad mesh from its exact B-rep: the fea kernel's `quadmesh` op (docs/formats.md § the quad mesh export).

Gmsh reads the STEP through OpenCASCADE and meshes each CAD face. `quad` is Gmsh's quasi-structured quad mesher
(Mesh.Algorithm 11; Reberol, Georgiadis, Remacle, arXiv 2103.04652): a cross field and a size field on each face, then
a quad mesh whose irregular vertices it moves and removes. `quad-dominant` is Frontal-Delaunay triangles recombined
into quads (Mesh.Algorithm 6, RecombineAll, the simple recombination): mostly quads, a triangle where two do not pair.

The mesh is one vertex set for the part: the faces share the nodes of their curves, so it is closed. Each face's
elements are a group named by its CAD face (the STEP's label, else `face-<n>` in the B-rep's face order, n from 1).
It is written as OBJ (millimetres; quads kept: `g` a face, `f` with four indices) and as GLB (metres, glTF's unit, Z up
as the editor's glTF export; glTF has triangles only: each quad is two triangles, one node a face).

`measure` gives the numbers of docs/research/quad-meshing.md: the share of quads, vertex valences and singularities,
the scaled Jacobian, edge rings on round faces, closure, volume against the B-rep, and a Catmull-Clark subdivision's
distance from the exact surface (without creases, and with the CAD's sharp edges as creases).

Gmsh is GPL-2.0-or-later with linking exceptions; it runs here, in the kernel's own process, never linked into
CommandAGI's code (the Dockerfile's licence list).
"""
import json
import math
import os
import signal
import struct
import subprocess
import sys
import time

import gmsh
import numpy as np

MODES = ("quad", "quad-dominant")
# A size relative to the part: its bounding box's diagonal over `density`.
DEFAULT_DENSITY = 40
MAX_ELEMENTS = 2_000_000
# Two faces that meet at more than this angle along a CAD curve meet at a sharp edge: a crease for subdivision.
CREASE_DEGREES = 25.0


# Gmsh options over the op's own, for a measurement from the command line only (below): never from a request.
EXTRA = {}


class Refused(Exception):
    """A request the op cannot answer as asked: 422 with its reason."""


def options(params):
    """The op's params → { mode, size?, density? }, or Refused."""
    mode = params.get("mode", "quad")
    if mode not in MODES:
        raise Refused(f"mode is one of {', '.join(MODES)}, not {mode!r}")
    size, density = params.get("size"), params.get("density")
    if size is not None and density is not None:
        raise Refused("give size (a target edge length in mm) or density (edges along the part's diagonal), not both")
    for k, v in (("size", size), ("density", density)):
        if v is not None and not (isinstance(v, (int, float)) and math.isfinite(v) and v > 0):
            raise Refused(f"{k} is a positive number")
    return {"mode": mode, "size": size, "density": density}


def mesh_step(step, params, threads=1):
    """Mesh a STEP's solids as asked → (mesh dict, seconds). Leaves the Gmsh model open (measure reads its geometry)."""
    o = options(params)
    gmsh.initialize(["gmsh", "-nopopup"], readConfigFiles=False)
    gmsh.option.setNumber("General.Terminal", 0)
    gmsh.option.setNumber("General.NumThreads", threads)
    gmsh.option.setNumber("Geometry.OCCImportLabels", 1)
    gmsh.model.add("part")
    gmsh.model.occ.importShapes(step)
    gmsh.model.occ.synchronize()
    vols = gmsh.model.getEntities(3)
    if not vols:
        raise Refused("the STEP has no solid: a quad mesh is made of a closed part")
    x0, y0, z0, x1, y1, z1 = gmsh.model.getBoundingBox(-1, -1)
    diag = math.dist((x0, y0, z0), (x1, y1, z1))
    size = o["size"] or diag / (o["density"] or DEFAULT_DENSITY)
    # The largest edge. Gmsh's quad mesher sizes curved faces itself (Mesh.QuadqsSizemapMethod, its default): a size
    # from curvature on top of it gave 2.5 times the quads and 3 times the singularities on a filleted block, with no
    # nearer surface (docs/research/quad-meshing.md).
    gmsh.option.setNumber("Mesh.MeshSizeMax", size)
    if o["mode"] == "quad":
        gmsh.option.setNumber("Mesh.Algorithm", 11)
    else:
        # Frontal-Delaunay (6) and the simple recombination. Ubuntu's Gmsh 4.12.1 crashed (SIGSEGV) on every test part
        # with Frontal-Delaunay for quads (8), recombined or not.
        gmsh.option.setNumber("Mesh.Algorithm", 6)
        gmsh.option.setNumber("Mesh.RecombineAll", 1)
        gmsh.option.setNumber("Mesh.RecombinationAlgorithm", 0)
    for k, v in EXTRA.items():
        gmsh.option.setNumber(k, v)
    t0 = time.monotonic()
    gmsh.model.mesh.generate(2)
    seconds = time.monotonic() - t0
    return collect(vols, size, diag, o["mode"]), seconds


def face_names():
    """Each surface tag → its group name: the STEP's label when it names that face alone, else face-<n>."""
    tags = [t for _, t in gmsh.model.getEntities(2)]
    names = {t: (gmsh.model.getEntityName(2, t) or "").split("/")[-1] for t in tags}
    seen = {}
    for n in names.values():
        seen[n] = seen.get(n, 0) + 1
    return {t: (n if n and seen[n] == 1 and n.upper() not in ("SOLID", "FACE", "SHELL") else f"face-{i + 1}") for i, (t, n) in enumerate(names.items())}


def collect(vols, size, diag, mode):
    """The surface mesh: vertices, faces (lists of vertex indices), each face's CAD surface tag; oriented outward."""
    tags, coords, _ = gmsh.model.mesh.getNodes()
    index = {int(t): i for i, t in enumerate(tags)}
    V = np.asarray(coords, dtype=float).reshape(-1, 3)
    faces, owner = [], []
    for _, s in gmsh.model.getEntities(2):
        types, _, nodes = gmsh.model.mesh.getElements(2, s)
        for et, nn in zip(types, nodes):
            k = {2: 3, 3: 4}.get(int(et))
            if k is None:
                raise Refused(f"Gmsh made an element of type {et} on face {s}: only triangles and quads are surface elements")
            for e in np.asarray(nn, dtype=np.int64).reshape(-1, k):
                faces.append([index[int(n)] for n in e])
                owner.append(s)
    if not faces:
        raise Refused("Gmsh made no surface elements from the STEP")
    if len(faces) > MAX_ELEMENTS:
        raise Refused(f"{len(faces)} elements is past the op's {MAX_ELEMENTS}: ask a larger size")
    # Only the vertices the faces use (Gmsh also keeps the nodes of points and curves no face holds).
    used = sorted({v for f in faces for v in f})
    remap = {v: i for i, v in enumerate(used)}
    faces = [[remap[v] for v in f] for f in faces]
    V = V[used]
    orient(V, faces)
    # The volume each solid's surface encloses, from Gmsh's B-rep.
    brep_volume = sum(gmsh.model.occ.getMass(3, t) for _, t in vols)
    # Which mesh vertices lie on a CAD curve or point (a face's boundary), which inside a face.
    on_curve = np.zeros(len(V), dtype=bool)
    on_point = np.zeros(len(V), dtype=bool)
    for dim, flag in ((1, on_curve), (0, on_point)):
        for _, c in gmsh.model.getEntities(dim):
            ct, _, _ = gmsh.model.mesh.getNodes(dim, c, includeBoundary=True)
            for t in ct:
                i = index.get(int(t))
                if i is not None and i in remap:
                    flag[remap[i]] = True
    on_curve |= on_point
    names = face_names()
    types = {s: gmsh.model.getType(2, s) for _, s in gmsh.model.getEntities(2)}
    return {"V": V, "F": faces, "owner": owner, "names": names, "types": types, "size": size, "diag": diag, "mode": mode,
            "brepVolume": brep_volume, "onCurve": on_curve, "onPoint": on_point, "solids": len(vols)}


def edges_of(F):
    """{ (a, b) sorted → [(face, i)] } over every face's edges."""
    E = {}
    for fi, f in enumerate(F):
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            E.setdefault((a, b) if a < b else (b, a), []).append((fi, i))
    return E


def orient(V, F):
    """Turn faces so neighbours agree (each shared edge run both ways), then each piece so its volume is positive."""
    E = edges_of(F)
    seen = [False] * len(F)
    for start in range(len(F)):
        if seen[start]:
            continue
        seen[start] = True
        piece, stack = [start], [start]
        while stack:
            fi = stack.pop()
            f = F[fi]
            for i in range(len(f)):
                a, b = f[i], f[(i + 1) % len(f)]
                for gj, _ in E[(a, b) if a < b else (b, a)]:
                    if seen[gj]:
                        continue
                    g = F[gj]
                    # Agreeing neighbours run the shared edge the other way: b → a.
                    runs_same = any(g[k] == a and g[(k + 1) % len(g)] == b for k in range(len(g)))
                    if runs_same:
                        g.reverse()
                    seen[gj] = True
                    piece.append(gj)
                    stack.append(gj)
        if signed_volume(V, [F[i] for i in piece]) < 0:
            for i in piece:
                F[i].reverse()


def signed_volume(V, F):
    vol = 0.0
    for f in F:
        a = V[f[0]]
        for k in range(1, len(f) - 1):
            vol += np.dot(a, np.cross(V[f[k]], V[f[k + 1]])) / 6.0
    return float(vol)


# ── writers ──────────────────────────────────────────────────────────────────────────────────────────────────────

def write_obj(mesh, path, title="part"):
    V, F, owner, names = mesh["V"], mesh["F"], mesh["owner"], mesh["names"]
    with open(path, "w") as out:
        out.write(f"# {title}: a quad mesh from the exact B-rep (Gmsh {gmsh.__version__}, {mesh['mode']}, {mesh['size']:.4g} mm)\n")
        out.write(f"o {title}\n")
        for x, y, z in V:
            out.write(f"v {x:.6f} {y:.6f} {z:.6f}\n")
        by = {}
        for fi, s in enumerate(owner):
            by.setdefault(s, []).append(fi)
        for s, fis in by.items():
            out.write(f"g {names[s]}\n")
            for fi in fis:
                out.write("f " + " ".join(str(v + 1) for v in F[fi]) + "\n")


def write_glb(mesh, path, title="part"):
    """One GLB: one POSITION and NORMAL buffer for the part, one node and mesh a CAD face (its triangles). In metres,
    glTF's unit, with the design's Z up, as the editor's glTF export writes them (docs/next/gltf-up-axis.md)."""
    F, owner, names = mesh["F"], mesh["owner"], mesh["names"]
    V = mesh["V"] / 1000.0
    N = np.zeros_like(V)
    for f in F:
        n = np.cross(V[f[1]] - V[f[0]], V[f[-1]] - V[f[0]])
        if len(f) == 4:
            n = np.cross(V[f[2]] - V[f[0]], V[f[3]] - V[f[1]])
        for v in f:
            N[v] += n
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-30)
    pos = V.astype(np.float32).tobytes()
    nor = N.astype(np.float32).tobytes()
    by = {}
    for fi, s in enumerate(owner):
        f = F[fi]
        by.setdefault(s, []).extend([f[0], f[1], f[2]] + ([f[0], f[2], f[3]] if len(f) == 4 else []))
    blob = bytearray(pos + nor)
    views = [{"buffer": 0, "byteOffset": 0, "byteLength": len(pos), "target": 34962},
             {"buffer": 0, "byteOffset": len(pos), "byteLength": len(nor), "target": 34962}]
    lo, hi = V.min(axis=0).tolist(), V.max(axis=0).tolist()
    accessors = [{"bufferView": 0, "componentType": 5126, "count": len(V), "type": "VEC3", "min": lo, "max": hi},
                 {"bufferView": 1, "componentType": 5126, "count": len(V), "type": "VEC3"}]
    meshes, nodes = [], []
    for s, idx in by.items():
        b = np.asarray(idx, dtype=np.uint32).tobytes()
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(b), "target": 34963})
        blob += b
        accessors.append({"bufferView": len(views) - 1, "componentType": 5125, "count": len(idx), "type": "SCALAR"})
        meshes.append({"name": names[s], "primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": len(accessors) - 1}]})
        nodes.append({"name": names[s], "mesh": len(meshes) - 1})
    while len(blob) % 4:
        blob.append(0)
    gltf = {"asset": {"version": "2.0", "generator": f"CommandAGI quad mesh (Gmsh {gmsh.__version__})"},
            "scene": 0, "scenes": [{"name": title, "nodes": [len(nodes)]}],
            "nodes": nodes + [{"name": title, "children": list(range(len(nodes)))}],
            "meshes": meshes, "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(blob)}]}
    js = json.dumps(gltf, separators=(",", ":")).encode()
    while len(js) % 4:
        js += b" "
    with open(path, "wb") as out:
        out.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)))
        out.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        out.write(struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))


# ── measures ─────────────────────────────────────────────────────────────────────────────────────────────────────

def scaled_jacobians(V, F):
    """Each quad's least corner scaled Jacobian (1 a square corner, 0 a degenerate one, < 0 a fold), as an array."""
    Q = np.asarray([f for f in F if len(f) == 4], dtype=np.int64)
    if not len(Q):
        return np.zeros(0)
    P = V[Q]
    normal = np.cross(P[:, 2] - P[:, 0], P[:, 3] - P[:, 1])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-30)
    worst = np.full(len(Q), np.inf)
    for i in range(4):
        e1 = P[:, (i + 1) % 4] - P[:, i]
        e2 = P[:, (i + 3) % 4] - P[:, i]
        c = np.einsum("ij,ij->i", np.cross(e1, e2), normal)
        sj = c / np.maximum(np.linalg.norm(e1, axis=1) * np.linalg.norm(e2, axis=1), 1e-30)
        worst = np.minimum(worst, sj)
    return worst


def ring_bands(mesh, E):
    """Round faces (cylinder, cone, torus, sphere): whether each one's quads run in unbroken edge loops.

    A round face is structured when every vertex of it is regular there: inside, four quads of the face; on its
    boundary, two; at a CAD corner, one or two. Then its edge loops run from one end of it to the other with no
    singularity on them. A structured face whose boundary is two closed loops (a hole's or a round boss's two
    edges) is a closed ring: every loop around it closes on itself.
    """
    F, owner, types = mesh["F"], mesh["owner"], mesh["types"]
    by = {}
    for fi, s in enumerate(owner):
        by.setdefault(s, []).append(fi)
    out = []
    for s, fis in by.items():
        kind = types.get(s, "")
        if kind not in ("Cylinder", "Cone", "Torus", "Sphere", "SurfaceOfRevolution"):
            continue
        mine = set(fis)
        boundary, count = {}, {}
        for fi in fis:
            f = F[fi]
            for i in range(len(f)):
                a, b = f[i], f[(i + 1) % len(f)]
                count[a] = count.get(a, 0) + 1
                users = [g for g, _ in E[(a, b) if a < b else (b, a)] if g in mine]
                if len(users) == 1:
                    boundary.setdefault(a, []).append(b)
        loops = 0
        left = set(boundary)
        while left:
            v = left.pop()
            loops += 1
            nxt = boundary.get(v, [])
            while nxt and nxt[0] in left:
                v = nxt[0]
                left.discard(v)
                nxt = boundary.get(v, [])
        quads = all(len(F[fi]) == 4 for fi in fis)
        # Regular here: four quads of the face inside it, two on its boundary, one or two at a CAD corner of it.
        corner = mesh["onPoint"]
        irregular = sum(1 for v, c in count.items() if not (c in (1, 2) if corner[v] else c == (2 if v in boundary else 4)))
        structured = quads and irregular == 0
        out.append({"face": mesh["names"][s], "kind": kind, "quads": len(fis), "loops": loops, "irregular": irregular,
                    "structured": structured, "ring": structured and loops == 2})
    return out


def measure(mesh, subdivide=(1, 2)):
    V, F = mesh["V"], mesh["F"]
    E = edges_of(F)
    quads = sum(1 for f in F if len(f) == 4)
    closed = all(len(u) == 2 for u in E.values())
    # An oriented manifold: every edge has two faces and they run it opposite ways.
    oriented = closed and all(F[a][ia] != F[b][ib] for (a, ia), (b, ib) in E.values())
    valence = np.zeros(len(V), dtype=np.int64)
    for a, b in E:
        valence[a] += 1
        valence[b] += 1
    regular = valence == 4
    inner = ~mesh["onCurve"]
    sj = scaled_jacobians(V, F)
    euler = len(V) - len(E) + len(F)
    volume = signed_volume(V, F)
    rings = ring_bands(mesh, E)
    out = {
        "mode": mesh["mode"], "size": round(mesh["size"], 4), "solids": mesh["solids"],
        "vertices": int(len(V)), "faces": len(F), "quads": quads, "triangles": len(F) - quads,
        "quadShare": round(quads / len(F), 4),
        "valence4Share": round(float(regular.mean()), 4),
        "singularities": int((~regular).sum()),
        "singularitiesInsideFaces": int((~regular & inner).sum()),
        "singularitiesOnCadCurves": int((~regular & mesh["onCurve"] & ~mesh["onPoint"]).sum()),
        "singularitiesAtCadCorners": int((~regular & mesh["onPoint"]).sum()),
        "valences": {str(k): int(v) for k, v in zip(*np.unique(valence, return_counts=True))},
        "scaledJacobian": {"min": round(float(sj.min()), 4), "mean": round(float(sj.mean()), 4),
                           "below0_3": int((sj < 0.3).sum())} if len(sj) else None,
        "closed": closed, "oriented": oriented, "euler": int(euler),
        "volume": round(volume, 4), "brepVolume": round(mesh["brepVolume"], 4),
        "volumeError": round(abs(volume - mesh["brepVolume"]) / mesh["brepVolume"], 6) if mesh["brepVolume"] else None,
        "roundFaces": len(rings), "structuredRoundFaces": sum(1 for r in rings if r["structured"]),
        "annularRoundFaces": sum(1 for r in rings if r["loops"] == 2), "closedRings": sum(1 for r in rings if r["ring"]),
        "rings": rings,
    }
    if subdivide:
        out["subdivision"] = subdivision_deviation(mesh, E, levels=max(subdivide))
    return out


def crease_edges(mesh, E):
    """The mesh edges on CAD curves where the two faces meet at more than CREASE_DEGREES: the part's sharp edges."""
    V, F, owner = mesh["V"], mesh["F"], mesh["owner"]
    normals = []
    for f in F:
        n = np.cross(V[f[2]] - V[f[0]], V[f[-1]] - V[f[1]]) if len(f) == 4 else np.cross(V[f[1]] - V[f[0]], V[f[2]] - V[f[0]])
        normals.append(n / max(np.linalg.norm(n), 1e-30))
    cos = math.cos(math.radians(CREASE_DEGREES))
    out = set()
    for key, users in E.items():
        if len(users) != 2:
            continue
        (a, _), (b, _) = users
        if owner[a] != owner[b] and np.dot(normals[a], normals[b]) < cos:
            out.add(key)
    return out


def catmull_clark(V, F, owner, creases, anchor):
    """One Catmull-Clark step (sharp creases: an edge point at the edge's middle; a vertex on two creases by the
    crease rule, on three or more fixed). `anchor`: each vertex's vertex of the first mesh, where the search for its
    nearest surface point starts. → (V, F, owner, creases, anchor)."""
    nV = len(V)
    E = edges_of(F)
    keys = list(E)
    eid = {k: i for i, k in enumerate(keys)}
    fpts = np.asarray([V[f].mean(axis=0) for f in F])
    epts = np.empty((len(keys), 3))
    for i, (a, b) in enumerate(keys):
        users = E[(a, b)]
        if (a, b) in creases or len(users) != 2:
            epts[i] = (V[a] + V[b]) / 2
        else:
            epts[i] = (V[a] + V[b] + fpts[users[0][0]] + fpts[users[1][0]]) / 4
    # Per vertex: its faces' points, its edges' midpoints, its crease neighbours.
    fsum = np.zeros((nV, 3))
    fcount = np.zeros(nV)
    for fi, f in enumerate(F):
        for v in f:
            fsum[v] += fpts[fi]
            fcount[v] += 1
    msum = np.zeros((nV, 3))
    n = np.zeros(nV)
    crease_nb = [[] for _ in range(nV)]
    for (a, b) in keys:
        mid = (V[a] + V[b]) / 2
        msum[a] += mid
        msum[b] += mid
        n[a] += 1
        n[b] += 1
        if (a, b) in creases:
            crease_nb[a].append(b)
            crease_nb[b].append(a)
    nn = np.maximum(n, 1)[:, None]
    vpts = (fsum / np.maximum(fcount, 1)[:, None] + 2 * msum / nn + (nn - 3) * V) / nn
    for v in range(nV):
        c = crease_nb[v]
        if len(c) == 2:
            vpts[v] = (V[c[0]] + 6 * V[v] + V[c[1]]) / 8
        elif len(c) > 2:
            vpts[v] = V[v]
    NV = np.vstack([vpts, epts, fpts])
    NA = np.concatenate([anchor, anchor[[a for a, _ in keys]], anchor[[f[0] for f in F]]])
    eo, fo = nV, nV + len(keys)
    NF, NO = [], []
    for fi, f in enumerate(F):
        k = len(f)
        for i in range(k):
            a, b, p = f[i], f[(i + 1) % k], f[(i - 1) % k]
            e_out = eid[(a, b) if a < b else (b, a)]
            e_in = eid[(p, a) if p < a else (a, p)]
            NF.append([a, eo + e_out, fo + fi, eo + e_in])
            NO.append(owner[fi])
    NC = set()
    for (a, b) in creases:
        m = eo + eid[(a, b)]
        NC.add((a, m) if a < m else (m, a))
        NC.add((b, m) if b < m else (m, b))
    return NV, NF, NO, NC, NA


def distance_to_surface(points, tags, anchors, V0):
    """Each point's distance to the exact B-rep face its element came from.

    Two surface points are tried and the nearer kept (each is a point of the face, so the distance is never less than
    the true one): Gmsh's getClosestPoint, and Gauss-Newton on the face's parametrization from the point's anchor (a
    vertex of the first mesh, on the surface). getClosestPoint alone answered a point 0.5 mm off a torus with a point
    on its far side, 10 mm away (2026-11-23).
    """
    d = np.zeros(len(points))
    by = {}
    for i, s in enumerate(tags):
        by.setdefault(s, []).append(i)
    for s, idx in by.items():
        idx = np.asarray(idx)
        p = points[idx]
        c, _ = gmsh.model.getClosestPoint(2, s, p.reshape(-1).tolist())
        best = np.linalg.norm(np.asarray(c).reshape(-1, 3) - p, axis=1)
        a = anchors[idx]
        ua, inverse = np.unique(a, return_inverse=True)
        uv = np.asarray(gmsh.model.getParametrization(2, s, V0[ua].reshape(-1).tolist())).reshape(-1, 2)[inverse]
        for _ in range(12):
            S = np.asarray(gmsh.model.getValue(2, s, uv.reshape(-1).tolist())).reshape(-1, 3)
            D = np.asarray(gmsh.model.getDerivative(2, s, uv.reshape(-1).tolist())).reshape(-1, 2, 3)
            r = S - p
            JtJ = np.einsum("nik,njk->nij", D, D) + 1e-12 * np.eye(2)
            step = np.linalg.solve(JtJ, -np.einsum("nik,nk->ni", D, r)[..., None])[..., 0]
            uv = uv + step
        S = np.asarray(gmsh.model.getValue(2, s, uv.reshape(-1).tolist())).reshape(-1, 3)
        d[idx] = np.minimum(best, np.linalg.norm(S - p, axis=1))
    return d


def deviation(V, F, owner, anchor, V0, diag, size):
    """The largest and mean distance of the mesh's vertices and face centres from the exact surface."""
    vt = [None] * len(V)
    for fi, f in enumerate(F):
        for v in f:
            vt[v] = owner[fi]
    cent = np.asarray([V[f].mean(axis=0) for f in F])
    d = np.concatenate([distance_to_surface(V, vt, anchor, V0), distance_to_surface(cent, owner, anchor[[f[0] for f in F]], V0)])
    return {"max": round(float(d.max()), 5), "mean": round(float(d.mean()), 5),
            "maxOverSize": round(float(d.max() / size), 4), "maxOverDiagonal": round(float(d.max() / diag), 6)}


def subdivision_deviation(mesh, E, levels=2):
    V, F, owner, diag, size = mesh["V"], [list(f) for f in mesh["F"]], mesh["owner"], mesh["diag"], mesh["size"]
    creases = crease_edges(mesh, E)
    anchor = np.arange(len(V))
    out = {"creaseEdges": len(creases), "creaseDegrees": CREASE_DEGREES, "base": deviation(V, F, owner, anchor, V, diag, size)}
    for label, cr in (("smooth", set()), ("creased", creases)):
        v, f, o, c, a = V, F, owner, cr, anchor
        for level in range(1, levels + 1):
            v, f, o, c, a = catmull_clark(v, f, o, c, a)
            out[f"{label}{level}"] = deviation(v, f, o, a, V, diag, size)
    return out


def quadmesh(step, params, work, title="part"):
    """The op: → ({ obj, glb: paths }, result)."""
    t0 = time.monotonic()
    try:
        mesh, seconds = mesh_step(step, params, threads=int(os.environ.get("FEA_THREADS", "1")))
        result = measure(mesh, subdivide=(1, 2) if params.get("subdivisionCheck") else ())
        obj, glb = os.path.join(work, "quad.obj"), os.path.join(work, "quad.glb")
        write_obj(mesh, obj, title)
        write_glb(mesh, glb, title)
    finally:
        if gmsh.isInitialized():
            gmsh.finalize()
    result["meshSeconds"] = round(seconds, 3)
    result["seconds"] = round(time.monotonic() - t0, 3)
    result["gmsh"] = gmsh.__version__
    return {"obj": obj, "glb": glb}, result


def run_isolated(step, params, work, title="part", timeout=900, attempts=2):
    """The op in a process of its own (`python3 -I quad.py --op …`) → ({ obj, glb }, result). Gmsh's quad mesher can
    crash on a part (SIGSEGV or SIGBUS on 2 of 13 test parts in one pass, and not on the next: its meshes differ from
    run to run, docs/research/quad-meshing.md), and a crash must not take the kernel's server with it. A crash is run
    again, up to `attempts` runs, and the result says how many ran; a refusal or a time-out is not."""
    request = os.path.join(work, "quad-request.json")
    with open(request, "w") as f:
        json.dump({"step": step, "params": params, "work": work, "title": title}, f)
    answer = os.path.join(work, "quad-answer.json")
    crashes = []
    for attempt in range(1, attempts + 1):
        if os.path.exists(answer):
            os.remove(answer)
        try:
            p = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "--op", request, answer], timeout=timeout,
                               stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        except subprocess.TimeoutExpired:
            raise Refused(f"Gmsh did not finish the quad mesh in {timeout} s: ask a larger edge size")
        if p.returncode == 0 or p.returncode == 3:
            with open(answer) as f:
                out = json.load(f)
            if "refused" in out:
                raise Refused(out["refused"])
            out["result"]["attempts"] = attempt
            return out["files"], out["result"]
        if p.returncode > 0:
            raise RuntimeError(f"the quad mesher failed: {p.stderr.decode(errors='replace')[-600:]}")
        crashes.append(signal.Signals(-p.returncode).name)
    raise RuntimeError(f"Gmsh stopped on this part {len(crashes)} times ({', '.join(crashes)}): ask another edge size or quad-dominant")


if __name__ == "__main__" and len(sys.argv) > 1 and sys.argv[1] == "--op":
    # The op's own process (run_isolated): the request's file in, the answer's file out; exit 3 is a refusal.
    with open(sys.argv[2]) as f:
        req = json.load(f)
    try:
        files, result = quadmesh(req["step"], req["params"], req["work"], req["title"])
    except Refused as e:
        with open(sys.argv[3], "w") as f:
            json.dump({"refused": str(e)}, f)
        sys.exit(3)
    with open(sys.argv[3], "w") as f:
        json.dump({"files": files, "result": result}, f)
elif __name__ == "__main__":
    # python3 quad.py <part.step> [params JSON] [out dir] [Gmsh options JSON]: the measures as JSON
    # (docs/research/quad-meshing.md).
    step = sys.argv[1]
    params = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    work = sys.argv[3] if len(sys.argv) > 3 else os.path.dirname(os.path.abspath(step))
    params.setdefault("subdivisionCheck", True)
    EXTRA.update(json.loads(sys.argv[4]) if len(sys.argv) > 4 else {})
    _, r = quadmesh(step, params, work, os.path.splitext(os.path.basename(step))[0])
    json.dump(r, sys.stdout, indent=1)
    print()

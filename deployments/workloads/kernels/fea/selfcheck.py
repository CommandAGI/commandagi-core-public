"""The kernel's own proof, run when the image is built and by `commandagi fea install`: three parts with analytic answers,
through the same `solve` the service runs. A wrong answer fails the build.

  cantilever   100 × 10 × 10 mm steel, root fixed, 100 N down on the tip: tip deflection against Timoshenko
               (0.19196 mm) within 2%; Σ reactions balance the load; the root's peak stress sits at the fixture edge.
  plate        120 × 60 × 3 mm, a 6 mm hole in the middle, 10 MPa tension on the ends: the peak stress at the hole
               against Kirsch with Heywood's finite-width factor (Kt gross 3.03) within 3%.
  quadmesh     a block with a hole and rounded edges as a quad mesh: all quads, closed, its volume within 1%.
  supported    200 × 10 × 10 mm steel on a hinge line and a roller line (fixtures with a region), 400 N over its top:
               midspan deflection against Timoshenko (0.23958 mm) within 3%.

Usage: python3 -I selfcheck.py [<work dir>]
"""
import json
import math
import os
import sys
import tempfile

import gmsh

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fea import Part, Refused, solve  # noqa: E402
import quad  # noqa: E402

E, NU = 210000.0, 0.3
STEEL = {"grade": "steel (selfcheck)", "E": E, "nu": NU, "source": "the selfcheck's own constants"}


def step_of(make, path):
    gmsh.initialize(["gmsh", "-nopopup"], readConfigFiles=False)
    gmsh.option.setNumber("General.Terminal", 0)
    gmsh.model.add("s")
    make()
    gmsh.model.occ.synchronize()
    gmsh.write(path)
    gmsh.finalize()


def face(**select):
    return {"kind": "face", "select": select}


def cantilever(work):
    L, B, H, F = 100.0, 10.0, 10.0, 100.0
    I = B * H ** 3 / 12
    G = E / (2 * (1 + NU))
    tim = F * L ** 3 / (3 * E * I) + F * L / (5 / 6 * G * B * H)
    step = os.path.join(work, "beam.step")
    step_of(lambda: gmsh.model.occ.addBox(0, -B / 2, -H / 2, L, B, H), step)
    study = {"kind": "structural", "units": "mm-N-MPa-t",
             "fixtures": [{"id": "root", "type": "fixed", "faces": face(normal=[-1, 0, 0])}],
             "loadCases": [{"id": "tip", "loads": [{"id": "down", "type": "force", "faces": face(normal=[1, 0, 0]), "total": [0, 0, -F]}]}],
             "criteria": [{"id": "tip", "quantity": "displacement.z.min", "region": {"faces": face(normal=[1, 0, 0])}},
                          {"id": "root", "quantity": "vonMises.max"}]}
    lw = os.path.join(work, "beam")
    os.makedirs(lw, exist_ok=True)
    out = solve(step, study, {"size": 5.0, "order": 2, "material": STEEL, "loadCase": "tip"}, lw)
    r = out["result"]
    failed = [c for c in r["checks"] if c["status"] != "pass"]
    assert not failed, failed
    tip = next(q for q in r["quantities"] if q["criterion"] == "tip")
    # The tip face's mean deflection is the beam's; its extreme corner moves a little more.
    ratio = -tip["value"] / tim
    assert 0.98 < ratio < 1.02, f"tip deflection {-tip['value']:.5f} mm is {ratio:.4f} of Timoshenko's {tim:.5f}"
    assert abs(r["reactions"]["force"][2] - F) < 1e-3 * F, r["reactions"]
    root = next(q for q in r["quantities"] if q["criterion"] == "root")
    assert root.get("near") == "fixture edge", root
    # A place's bound on a level (FEA_MAX_NODES): the same level over it is refused, naming both numbers.
    held = os.environ.get("FEA_MAX_NODES")
    os.environ["FEA_MAX_NODES"] = str(r["level"]["nodes"] - 1)
    try:
        solve(step, study, {"size": 5.0, "order": 2, "material": STEEL, "loadCase": "tip"}, lw)
        raise AssertionError("a level over FEA_MAX_NODES was solved")
    except Refused as e:
        assert f"bound of {r['level']['nodes'] - 1} nodes" in str(e), e
    finally:
        if held is None:
            del os.environ["FEA_MAX_NODES"]
        else:
            os.environ["FEA_MAX_NODES"] = held
    return {"tipOverTimoshenko": round(ratio, 4), "reactionZ": r["reactions"]["force"][2], "rootPeakNear": root["near"],
            "nodes": r["level"]["nodes"], "seconds": r["solver"]["seconds"], "boundRefused": True}


def plate(work):
    L, W, T, D, S = 120.0, 60.0, 3.0, 6.0, 10.0
    step = os.path.join(work, "plate.step")

    def make():
        p = gmsh.model.occ.addBox(0, 0, 0, L, W, T)
        h = gmsh.model.occ.addCylinder(L / 2, W / 2, -1, 0, 0, T + 2, D / 2)
        gmsh.model.occ.cut([(3, p)], [(3, h)])
    step_of(make, step)
    kt = (2 + (1 - D / W) ** 3) / (1 - D / W)  # Heywood's net-section factor, on the gross stress
    study = {"kind": "structural", "units": "mm-N-MPa-t",
             "fixtures": [{"id": "left", "type": "fixed", "faces": face(normal=[-1, 0, 0])}],
             "loadCases": [{"id": "pull", "loads": [{"id": "right", "type": "pressure", "faces": face(normal=[1, 0, 0]), "value": -S}]}],
             "criteria": [{"id": "hole", "quantity": "vonMises.max",
                           "region": {"inBox": {"min": [L / 2 - D, W / 2 - D, -1], "max": [L / 2 + D, W / 2 + D, T + 1]}}}]}
    lw = os.path.join(work, "plate")
    os.makedirs(lw, exist_ok=True)
    out = solve(step, study, {"size": 3.0, "order": 2, "material": STEEL, "loadCase": "pull"}, lw)
    r = out["result"]
    failed = [c for c in r["checks"] if c["status"] != "pass"]
    assert not failed, failed
    hole = r["quantities"][0]
    ratio = hole["value"] / S / kt
    assert 0.97 < ratio < 1.03, f"peak at the hole {hole['value']:.2f} MPa is {ratio:.3f} of Kt·σ = {kt * S:.2f}"
    assert hole.get("near") is None, hole
    return {"ktMeasured": round(hole["value"] / S, 3), "ktHeywood": round(kt, 3), "ratio": round(ratio, 4),
            "nodes": r["level"]["nodes"], "seconds": r["solver"]["seconds"]}


def supported(work):
    """A 200 mm beam held only on the two lines of its bottom face at its ends (fixtures with a region): a hinge at one
    end, a roller at the other, 400 N spread over its top. Midspan deflection against Timoshenko's simply supported
    beam under a uniform load. A line of held nodes lets the part turn about it, as a hinge does; a 2 mm strip instead
    holds the end against turning (0.62 of the sag at h 4 mm), which is what a flat strip support does."""
    L, B, H, F = 200.0, 10.0, 10.0, 400.0
    I, G, w = B * H ** 3 / 12, E / (2 * (1 + NU)), F / L
    tim = 5 * w * L ** 4 / (384 * E * I) + w * L ** 2 / (8 * 5 / 6 * G * B * H)
    step = os.path.join(work, "supported.step")
    step_of(lambda: gmsh.model.occ.addBox(0, -B / 2, -H / 2, L, B, H), step)
    line = lambda x: {"inBox": {"min": [x, -B, -H], "max": [x, B, -H / 2]}}  # noqa: E731
    study = {"kind": "structural", "units": "mm-N-MPa-t",
             "fixtures": [{"id": "hinge", "type": "fixed", "faces": face(normal=[0, 0, -1]), "region": line(0)},
                          {"id": "slide", "type": "roller", "faces": face(normal=[0, 0, -1]), "region": line(L)}],
             "loadCases": [{"id": "deck", "loads": [{"id": "top", "type": "force", "faces": face(normal=[0, 0, 1]), "total": [0, 0, -F]}]}],
             "criteria": [{"id": "sag", "quantity": "displacement.z.min",
                           "region": {"inBox": {"min": [L / 2 - 1, -B, -H], "max": [L / 2 + 1, B, H]}}}]}
    lw = os.path.join(work, "supported")
    os.makedirs(lw, exist_ok=True)
    r = solve(step, study, {"size": 4.0, "order": 2, "material": STEEL, "loadCase": "deck"}, lw)["result"]
    failed = [c for c in r["checks"] if c["status"] != "pass"]
    assert not failed, failed
    ratio = -r["quantities"][0]["value"] / tim
    assert 0.97 < ratio < 1.03, f"midspan sag {-r['quantities'][0]['value']:.5f} mm is {ratio:.4f} of Timoshenko's {tim:.5f}"
    return {"sagOverTimoshenko": round(ratio, 4), "nodes": r["level"]["nodes"], "seconds": r["solver"]["seconds"]}


def couple(work):
    """A 100 mm bar fixed at one end and loaded by a couple at the other: +F and -F on its two side faces, a net force
    of zero (a servo's stall torque on its two ear screws is such a pair). Equilibrium is judged against the loads'
    own size, not their sum, which is zero: a couple that balances passes, one that does not still fails."""
    L, B, H, F = 100.0, 10.0, 10.0, 50.0
    step = os.path.join(work, "couple.step")
    step_of(lambda: gmsh.model.occ.addBox(0, -B / 2, -H / 2, L, B, H), step)
    study = {"kind": "structural", "units": "mm-N-MPa-t",
             "fixtures": [{"id": "root", "type": "fixed", "faces": face(normal=[-1, 0, 0])}],
             "loadCases": [{"id": "pair", "loads": [{"id": "up", "type": "force", "faces": face(normal=[0, 1, 0]), "total": [0, 0, F]},
                                                     {"id": "down", "type": "force", "faces": face(normal=[0, -1, 0]), "total": [0, 0, -F]}]}],
             "criteria": [{"id": "peak", "quantity": "vonMises.max"}]}
    lw = os.path.join(work, "couple")
    os.makedirs(lw, exist_ok=True)
    r = solve(step, study, {"size": 4.0, "order": 2, "material": STEEL, "loadCase": "pair"}, lw)["result"]
    eq = next(c for c in r["checks"] if c["id"] == "equilibrium")
    assert eq["status"] == "pass", eq
    return {"equilibrium": eq["status"], "nodes": r["level"]["nodes"]}


def selectors(work):
    """The 3D document's face query read on a STEP sent alone: a 40 × 20 × 5 plate with a Ø6 hole and a Ø8 boss 4 high,
    and a block turned 2° about z beside it. Every word holds as the 3D kernel's (ui/model/select.ts): `normal` within
    its 0.06°, not 5°; `axis`, `any`, `not`; `createdBy` is refused, since a STEP holds no features."""
    step = os.path.join(work, "selectors.step")

    def make():
        p = gmsh.model.occ.addBox(0, 0, 0, 40, 20, 5)
        h = gmsh.model.occ.addCylinder(10, 10, -1, 0, 0, 7, 3)
        b = gmsh.model.occ.addCylinder(30, 10, 5, 0, 0, 4, 4)
        t = gmsh.model.occ.addBox(60, 0, 0, 10, 10, 10)
        gmsh.model.occ.rotate([(3, t)], 65, 5, 0, 0, 0, 1, math.radians(2))
        fused, _ = gmsh.model.occ.fuse([(3, p)], [(3, b)])
        gmsh.model.occ.cut(fused, [(3, h)])
    step_of(make, step)
    gmsh.initialize(["gmsh", "-nopopup"], readConfigFiles=False)
    gmsh.option.setNumber("General.Terminal", 0)
    try:
        part = Part(step)
        pick = lambda **q: part.select(face(**q), "selfcheck")  # noqa: E731
        kinds = lambda tags: sorted(part.faces[t]["type"] for t in tags)  # noqa: E731
        # Round faces about z: the hole's wall and the boss's side.
        about_z = pick(axis=[0, 0, 1])
        assert kinds(about_z) == ["Cylinder", "Cylinder"], kinds(about_z)
        assert sorted(round(part.faces[t]["radius"], 3) for t in about_z) == [3.0, 4.0], [part.faces[t]["radius"] for t in about_z]
        assert pick(axis=[1, 0, 0]) == []
        # A +x face of the plate; the turned block's face is 2° off and is not chosen (the 5° tolerance is gone).
        px = pick(normal=[1, 0, 0])
        assert len(px) == 1 and abs(part.faces[px[0]]["center"][0] - 40) < 1e-6, [part.faces[t]["center"] for t in px]
        # any, not, farthest: the round faces that are not the hole (the boss); the top faces, the highest one.
        boss = pick(geometry="cylinder", **{"not": {"radius": {"max": 3.5}}})
        assert [round(part.faces[t]["radius"], 3) for t in boss] == [4.0]
        both = pick(**{"any": [{"normal": [1, 0, 0]}, {"normal": [-1, 0, 0]}]})
        assert len(both) == 2, both
        top = pick(normal=[0, 0, 1], farthest=[0, 0, 1])
        assert len(top) == 1 and abs(part.faces[top[0]]["center"][2] - 10) < 1e-6
        try:
            pick(createdBy="hole")
            raise AssertionError("createdBy was read on a STEP")
        except Refused as e:
            assert "createdBy" in str(e), e
        return {"aboutZ": len(about_z), "boss": len(boss), "anyOfTwo": len(both)}
    finally:
        gmsh.finalize()


def quadmesh(work):
    """The quad mesh op on a 40 × 30 × 12 mm block with a 10 mm hole, its vertical edges rounded 4 mm: every element a
    quad, the surface closed and oriented, its volume the B-rep's within 1%."""
    step = os.path.join(work, "quad.step")

    def make():
        b = gmsh.model.occ.addBox(0, 0, 0, 40, 30, 12)
        gmsh.model.occ.synchronize()
        vertical = [c for _, c in gmsh.model.getEntities(1)
                    if (lambda bb: bb[5] - bb[2] > 11 and bb[3] - bb[0] < 1e-3 and bb[4] - bb[1] < 1e-3)(gmsh.model.getBoundingBox(1, c))]
        rounded = gmsh.model.occ.fillet([b], vertical, [4])
        h = gmsh.model.occ.addCylinder(20, 15, -1, 0, 0, 14, 5)
        gmsh.model.occ.cut(rounded, [(3, h)])
    step_of(make, step)
    _, r = quad.run_isolated(step, {"mode": "quad", "density": 20}, work, "selfcheck")
    assert r["quadShare"] == 1.0, r["quadShare"]
    assert r["closed"] and r["oriented"], (r["closed"], r["oriented"])
    assert r["volumeError"] < 0.01, r["volumeError"]
    assert r["scaledJacobian"]["min"] > 0, r["scaledJacobian"]
    return {k: r[k] for k in ("faces", "quadShare", "singularities", "volumeError", "meshSeconds")}


if __name__ == "__main__":
    work = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="fea-selfcheck-")
    os.makedirs(work, exist_ok=True)
    print(json.dumps({"selectors": selectors(work), "cantilever": cantilever(work), "plate": plate(work), "supported": supported(work), "couple": couple(work), "quadmesh": quadmesh(work)}))

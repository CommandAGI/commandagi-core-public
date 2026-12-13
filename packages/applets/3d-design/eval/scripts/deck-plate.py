"""The deck plate of the 2026-10-13 SDK report: a 300 x 300 x 8 plate, a grid of 121 holes, four off-centre
counterbores, and its top edges broken. No feature names what it follows (`consumes`): the order of the file says it.
`scripts/deck-plate.test.ts` builds it."""
from commandagi.design.threed import chamfer, cylinder, extrude, hole, line, linearPattern, part, point, sketch

T = 8
TOP = {"kind": "face", "signature": {"point": [0, 0, T], "normal": [0, 0, 1]}}
EDGES = [{"kind": "edge", "signature": {"point": p}} for p in ([0, -150, T], [0, 150, T], [-150, 0, T], [150, 0, T])]

result = part(
    sketch(
        point(id="p1", x=-150, y=-150), point(id="p2", x=150, y=-150), point(id="p3", x=150, y=150), point(id="p4", x=-150, y=150),
        line(id="l1", a="p1", b="p2"), line(id="l2", a="p2", b="p3"), line(id="l3", a="p3", b="p4"), line(id="l4", a="p4", b="p1"),
        id="sketch1", plane={"type": "datum", "plane": "plane_xy"},
    ),
    extrude(id="plate", profile={"sketch": "sketch1"}, distance=T, operation="new"),
    cylinder(id="grid_hole", center=[-125, -125, 0], axis=[0, 0, 1], radius=3.3, height=T, operation="cut"),
    linearPattern(id="grid", seed_feature="grid_hole", direction=[1, 0, 0], spacing=25, count=11, direction2=[0, 1, 0], spacing2=25, count2=11),
    hole(id="counterbores", face=TOP, positions=[[137.5, 137.5, T], [-137.5, 137.5, T], [137.5, -137.5, T], [-137.5, -137.5, T]],
         diameter=5.5, depth=T, through=True, style="counterbore", head_diameter=10, head_depth=5),
    chamfer(id="edge_break", distance=0.5, edges=EDGES),
    name="Deck plate",
)

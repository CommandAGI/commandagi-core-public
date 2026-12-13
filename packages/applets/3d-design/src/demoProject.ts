// THE PUBLIC 3D DEMO — a reversible ducted-fan rotor, built the way the product builds one.
//
// Emitted to `Demos/Fan rotor.3d.tsx` by `deployments/platform/cloudflare/web-app-worker/scripts/author-demo-documents.ts`, which is the
// marketing surface: the object a stranger opens when a page says "this is what the 3D editor is".
// Before this there was no 3D document there at all — the demos could show a globe, a molecule, a
// human-body run and a video cut, and could not show a PART.
//
// It lives here, in the applet package, for the same reason `createDemoVideoProject` lives in
// `@commandagi/app-video/demoProject`: it is portable engine code, and the demo author script is only
// allowed to CALL product builders, never to author content of its own.
//
// ## Why a rotor, and why these numbers
//
// Every constant below is a published law rather than a shape that looked right.
//
// **The section is a NACA 0012**, from the four-digit thickness polynomial:
//
//     y_t/c = 5t (0.2969 sqrt(x/c) − 0.1260 (x/c) − 0.3516 (x/c)^2 + 0.2843 (x/c)^3 − 0.1036 (x/c)^4)
//
// with the closed-trailing-edge last coefficient (−0.1036 rather than −0.1015), because a sketch loop
// has to close: the open-TE form leaves y_t(c) = 0.0021c and the profile does not join. Symmetric
// because the fan is REVERSIBLE — a cambered section has a good direction, and this one has to pull
// as hard backwards as forwards.
//
// **The twist is the constant-pitch law**, theta(r) = atan(P / (2*pi*r)). A blade element at radius r
// advances P per revolution while travelling 2*pi*r around, so that angle is the one that gives every
// station the same helical pitch — which is why a propeller is twisted at all, and why the twist is
// so violent near the root: 64.2° at r = 20 against 23.5° at r = 95, for one and the same P.
//
// **The planform tapers linearly** from 26 mm at the root to 13 at the tip. The ideal is elliptical
// (Prandtl: elliptical loading minimises induced drag), and a straight taper is the standard
// manufacturing approximation to it — named here so a reader knows which one this is.
//
// **Five blades**, a prime, so the blade-passing frequency cannot lock to a stator vane count that
// shares a factor with it.
import { addFeature, newDocument, BASE_PLANE_IDS } from "@commandagi/3d-core/document";
import type { Sketch, SketchSegment } from "@commandagi/3d-core/sketch/types";
import type { Feature, ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";

/** NACA 0012: 12% thickness. */
const THICKNESS_RATIO = 0.12;
/** Geometric pitch — how far the rotor would advance per revolution through a solid. */
const PITCH = 260;
const BLADES = 5;

const HUB_RADIUS = 22;
const HUB_HEIGHT = 30;
const BORE_RADIUS = 8;

/** Spanwise stations the blade is lofted through, and the chord at each. */
const STATIONS = [
  { radius: 20, chord: 26 },
  { radius: 45, chord: 22 },
  { radius: 70, chord: 17 },
  { radius: 95, chord: 13 },
];

/** Points per surface. The section is drawn through them as an interpolating spline, not as chords. */
const SAMPLES = 18;

/** The four-digit thickness polynomial, with the closed-trailing-edge coefficient. */
function nacaHalfThickness(xc: number): number {
  return (
    5 *
    THICKNESS_RATIO *
    (0.2969 * Math.sqrt(xc) -
      0.126 * xc -
      0.3516 * xc * xc +
      0.2843 * xc * xc * xc -
      0.1036 * xc * xc * xc * xc)
  );
}

/** Geometric pitch angle at radius r — the whole reason a blade is twisted. */
export function pitchAngle(radius: number): number {
  return Math.atan(PITCH / (2 * Math.PI * radius));
}

/**
 * One blade section, in its own plane's (u, v).
 *
 * The plane is offset from YZ, so u is the part's +Y and v its +Z. The section is laid out along the
 * chord, then rotated by the local pitch angle ABOUT THE QUARTER-CHORD — which is where a blade's
 * structural axis goes, because it is close to the aerodynamic centre and a blade twisted about
 * anything else sweeps its own stack line sideways.
 */
function section(chord: number, theta: number): Sketch {
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const place = (xc: number, sign: number): [number, number] => {
    const along = (xc - 0.25) * chord;
    const across = sign * nacaHalfThickness(xc) * chord;
    return [along * cos - across * sin, along * sin + across * cos];
  };
  // Cosine spacing: a uniform x/c leaves the leading edge, where the curvature is, under-sampled.
  const xs = Array.from({ length: SAMPLES }, (_, i) => {
    const beta = (i / (SAMPLES - 1)) * Math.PI;
    return (1 - Math.cos(beta)) / 2;
  });

  const points: Sketch["points"] = {};
  const pointOrder: string[] = [];
  // Snapped to a picometre: Math.sin/cos/atan may differ in the last bit between x86 and arm64 builds, and the
  // committed demo must be the same bytes wherever it is authored and checked.
  const snap = (n: number) => Math.round(n * 1e9) / 1e9 + 0;
  const add = (id: string, [u, v]: [number, number]) => {
    points[id] = { id, x: snap(u), y: snap(v), fixed: true };
    pointOrder.push(id);
  };
  // Leading edge, then the upper surface aft to the trailing edge, then the lower surface forward.
  add("le", place(0, 1));
  const upper = ["le"];
  for (let i = 1; i < xs.length - 1; i++) {
    add(`u${i}`, place(xs[i]!, 1));
    upper.push(`u${i}`);
  }
  add("te", place(1, 1));
  upper.push("te");
  const lower = ["te"];
  for (let i = xs.length - 2; i >= 1; i--) {
    add(`l${i}`, place(xs[i]!, -1));
    lower.push(`l${i}`);
  }
  lower.push("le");

  const segments: Record<string, SketchSegment> = {
    upper: { id: "upper", type: "spline", points: upper },
    lower: { id: "lower", type: "spline", points: lower },
  } as Record<string, SketchSegment>;

  return {
    points,
    segments,
    constraints: {},
    pointOrder,
    segmentOrder: ["upper", "lower"],
    constraintOrder: [],
  } as Sketch;
}

/** The demo rotor. */
export function fanRotor(): ThreeDDocument {
  const features: Feature[] = [
    {
      id: "fan/hub",
      name: "Hub",
      type: "cylinder",
      center: [0, 0, -HUB_HEIGHT / 2],
      axis: [0, 0, 1],
      radius: HUB_RADIUS,
      height: HUB_HEIGHT,
      operation: "new",
    },
  ];

  for (const [i, station] of STATIONS.entries()) {
    features.push({
      id: `fan/plane${i}`,
      name: `Station r=${station.radius}`,
      type: "datumPlane",
      // Offset from YZ, whose normal is +X — so the plane sits at x = radius, normal to the span.
      base: BASE_PLANE_IDS.YZ,
      offset: station.radius,
    });
    features.push({
      id: `fan/section${i}`,
      name: `Aerofoil r=${station.radius}`,
      type: "sketch",
      plane: { type: "datum", plane: `fan/plane${i}` },
      sketch: section(station.chord, pitchAngle(station.radius)),
    });
  }

  features.push({
    id: "fan/blade",
    name: "Blade",
    type: "loft",
    profiles: STATIONS.map((_, i) => ({ sketch: `fan/section${i}` })),
    operation: "add",
  });
  features.push({
    id: "fan/blades",
    name: "Blade row",
    type: "circularPattern",
    seedFeature: "fan/blade",
    axis: { type: "datumAxis", axis: "Z" },
    count: BLADES,
  });
  features.push({
    id: "fan/bore",
    name: "Shaft bore",
    type: "cylinder",
    center: [0, 0, -HUB_HEIGHT / 2 - 1],
    axis: [0, 0, 1],
    radius: BORE_RADIUS,
    height: HUB_HEIGHT + 2,
    operation: "cut",
  });

  // Authored THROUGH `addFeature`, in sequence, because that is where the BODY-STATE EDGE is captured:
  // the bore cylinder is `operation: "cut"`, so it depends on the bodies that exist when it is added.
  // Dropping the features into a Record and listing them in `order` used to say the same thing by
  // implication and now says nothing at all — the cut would be unordered against the hub.
  let authored = { ...newDocument("Fan rotor"), id: "3d-demo-fan-rotor" };
  for (const f of features) authored = addFeature(authored, f);

  return {
    ...authored,
    parameters: {
      blade_count: {
        name: "blade_count",
        value: BLADES,
        comment: "Prime, so blade passing cannot lock to a stator vane count sharing a factor.",
        min: 2,
        max: 13,
        step: 1,
        bindings: [{ target: "fan/blades", field: "count" }],
      },
      bore_radius: {
        name: "bore_radius",
        value: BORE_RADIUS,
        unit: "mm",
        bindings: [{ target: "fan/bore", field: "radius" }],
      },
    },
  } as ThreeDDocument;
}

/** What `check-fixture-geometry` holds the committed bytes to. */
export const DEMO_EXPECTED = {
  bodies: 1,
  requireFeatures: ["loft", "circularPattern", "datumPlane", "cylinder"],
  /** Aerofoils, drawn as interpolating splines and not as chord chains. */
  requireSketchEntities: ["spline"],
  /** The blade's surfaces can only be splines; the hub and bore are cylinders. */
  requireFaceTypes: ["spline", "cylinder", "plane"],
  minSplineEdges: 4,
};

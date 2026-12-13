// A PICKED FACE, TURNED INTO A JOINT'S GEOMETRY (docs/worlds-and-runs.md § the 3D document, docs/engineering.md
// § joints and mates).
//
// A joint binds two bodies at the faces a person clicked: `refA` and `refB` record those faces in each body's own space,
// and the joint's anchor and axis are read from the first face picked (the moving body's), else from the second, where
// it is in the view. The functions are pure: the panel reads the geometry off the kernel's face and passes it here,
// places the bodies with the assembly solver (`@commandagi/3d-core/assembly` `solveAssembly`), and the result goes
// into the document through `commitDoc`, which writes the `<joint>` element and the placed body into the `.3d.tsx`.
import type { DynamicsJoint, JointReference, Vec3 } from "@commandagi/3d-core/types";
import type { AssemblyBody } from "@commandagi/3d-core/assembly";

/** A face a person picked: the body that holds it (as a joint names a body), and where it is. */
export interface PickedFace {
  /** The body, named as `DynamicsJoint.a` names one: the feature that makes it, else its id. */
  body: string;
  /** The point to bind: a hole's centre when the face has one hole, else the face's centre. @unit mm */
  point: Vec3;
  /** The direction to bind: the hole's axis, else the face's outward normal. */
  normal: Vec3;
  /** The same point and direction in the body's own space, when the body has been placed (`toComponentSpace`). */
  own?: { point: Vec3; normal: Vec3 };
  label?: string;
}

/** Which side of a joint a face was picked for. */
export type JointSide = "a" | "b";

const round = (v: readonly number[]): Vec3 => v.map((c) => Number(c.toFixed(4))) as Vec3;

function unit(v: readonly number[]): Vec3 {
  const n = Math.hypot(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);
  return n < 1e-9 ? [0, 0, 1] : round(v.map((c) => c / n));
}

/** The reference a face leaves in the joint: its centre, its normal and what a person calls it. */
export function faceReference(face: PickedFace): JointReference {
  const own = face.own ?? face;
  return { kind: "face", point: round(own.point), direction: unit(own.normal), ...(face.label ? { label: face.label } : {}) };
}

/**
 * The joint after a face was picked for one side. The side's body and reference are set; the anchor and axis follow the
 * moving body's face (side `a`), and follow side `b` only while `a` has no face. A face of the body the other side
 * already names turns the two sides round (bodies and references), as the Moves choice does: a joint never names one
 * body on both sides.
 */
export function jointWithFace(joint: DynamicsJoint, side: JointSide, face: PickedFace): DynamicsJoint {
  const other = side === "a" ? joint.b : joint.a;
  const { refA, refB, ...bare } = joint;
  const turned = other === face.body;
  const sides: { a: string | undefined; b: string | undefined; refA?: JointReference; refB?: JointReference } = turned
    ? { a: joint.b, b: joint.a, refA: refB, refB: refA }
    : { a: joint.a, b: joint.b, refA, refB };
  const ref = faceReference(face);
  const key = side === "a" ? "refA" : "refB";
  const { b: _b, ...head } = bare;
  const next: DynamicsJoint = { ...head, a: sides.a ?? joint.a, [side]: face.body, [key]: ref };
  const opposite = side === "a" ? "refB" : "refA";
  if (sides[opposite]) next[opposite] = sides[opposite];
  const otherBody = side === "a" ? sides.b : sides.a;
  if (otherBody !== undefined) next[side === "a" ? "b" : "a"] = otherBody;
  if (side === "a" || !sides.refA) {
    next.anchor = round(face.point);
    next.axis = unit(face.normal);
  }
  return next;
}

/** A rebuild's bodies as the assembly solver names and places them, each with its centre as drawn. */
export function assemblyBodies(
  rebuilt:
    | {
        occ?: { getBoundingBox(shape: never): { min: Vec3; max: Vec3 } } | null;
        bodies?: readonly { id: string; shape: unknown; featureIds: readonly string[] }[];
      }
    | null
    | undefined,
): AssemblyBody[] {
  return (rebuilt?.bodies ?? []).map((b) => {
    const box = rebuilt?.occ ? rebuilt.occ.getBoundingBox(b.shape as never) : null;
    const centre = box ? ([0, 1, 2].map((d) => (box.min[d]! + box.max[d]!) / 2) as Vec3) : undefined;
    return { id: b.id, featureIds: b.featureIds, ...(centre ? { centre } : {}) };
  });
}

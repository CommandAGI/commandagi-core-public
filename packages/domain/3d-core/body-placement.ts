import { Matrix4, Quaternion, Vector3 } from "three";

/** The editor gizmo placement: move the captured pivot, then rotate and scale around it. */
export function bodyPlacementMatrix(transform?: import("./materials").BodyTransform): Matrix4 {
  if (!transform) return new Matrix4();
  const values = [
    ...transform.position,
    ...transform.quaternion,
    transform.scale,
    ...transform.pivot,
  ];
  if (
    !values.every(Number.isFinite) ||
    transform.scale <= 0 ||
    Math.abs(Math.hypot(...transform.quaternion) - 1) > 1e-5
  )
    throw new Error("mesh modifier: invalid body placement");
  return new Matrix4()
    .compose(
      new Vector3(...transform.position),
      new Quaternion(...transform.quaternion),
      new Vector3().setScalar(transform.scale),
    )
    .multiply(
      new Matrix4().makeTranslation(-transform.pivot[0], -transform.pivot[1], -transform.pivot[2]),
    );
}

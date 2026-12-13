/**
 * A COSMETIC THREAD AS THE VIEW DRAWS IT: a tapped hole drilled at its tap drill, with a ring of the thread's major
 * diameter at its mouth and another where the thread ends, as a drawing shows a tapped hole. Made from the hole's record
 * (`HoleObservation.thread`), so the page draws the service's holes the same way the rebuild draws its own.
 */
import type { HoleObservation } from "@commandagi/3d-core/observation";
import type { Vec3 } from "@commandagi/3d-core/types";
import type { ExtraPrimitive } from "./rebuild";

const RING = 48;

export function cosmeticThreadRings(holes: readonly HoleObservation[]): ExtraPrimitive[] {
  const out: ExtraPrimitive[] = [];
  for (const hole of holes) {
    const thread = hole.thread;
    if (!thread || thread.kind !== "cosmetic") continue;
    const k = hole.axis;
    const ref: Vec3 = Math.abs(k[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u = unit([ref[1] * k[2] - ref[2] * k[1], ref[2] * k[0] - ref[0] * k[2], ref[0] * k[1] - ref[1] * k[0]]);
    const v: Vec3 = [k[1] * u[2] - k[2] * u[1], k[2] * u[0] - k[0] * u[2], k[0] * u[1] - k[1] * u[0]];
    const r = thread.major / 2;
    hole.centres.forEach((c, i) => {
      // A thread through the hole has no end ring: it ends where the hole leaves the body.
      for (const [end, depth] of thread.length === undefined ? ([["mouth", 0]] as const) : ([["mouth", 0], ["end", thread.length]] as const)) {
        const ring: number[] = [];
        for (let j = 0; j <= RING; j++) {
          const a = (j / RING) * Math.PI * 2;
          for (const axis of [0, 1, 2]) ring.push(c[axis]! + k[axis]! * depth + (u[axis]! * Math.cos(a) + v[axis]! * Math.sin(a)) * r);
        }
        out.push({ kind: "curve", id: `thread_${hole.feature}_${hole.body}_${i}_${end}`, featureId: hole.feature, positions: new Float32Array(ring), closed: true });
      }
    });
  }
  return out;
}

function unit(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

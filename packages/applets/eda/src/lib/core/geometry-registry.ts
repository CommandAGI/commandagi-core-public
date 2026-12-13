/**
 * EDA'S GEOMETRY REGISTRY — the one place this package's polygon booleans and region offsets run.
 *
 * `@commandagi/2d-core` declares `boolean`, `inset` and `outset` as class-C operators and ships no
 * implementation of them; `@commandagi/polygon-core` registers clipper-lib's. EDA is a build that CAN
 * afford the kernel (it has always carried clipper-lib), so its policy admits non-portable
 * implementations and this module composes the registry once.
 *
 * Before this, `lib/core/clipper.ts` called clipper-lib DIRECTLY while graphics declared the same
 * operator with no implementation — two boolean paths, one of them unregistered, and the registry's
 * "one definition per operator" true only on paper. Every EDA boolean now goes through
 * `evaluateGeometry`, so a refusal is a named error rather than an empty polygon, and a second domain
 * that registers the same kernel gets bit-identical answers.
 */

import { evaluateGeometry, type GeometryOperatorRegistry, type GeometryPolicy } from "@commandagi/2d-core/geometry";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import {
  type Chain,
  chainIsSimple,
  chainValue,
  regionValue,
  type Ring,
} from "@commandagi/2d-core/geometry/values";
import { registerClipperKernel } from "@commandagi/polygon-core";
import type { Pt } from "./geometry";

/** Local, deterministic, and non-portable allowed — EDA carries the kernel. */
const EDA_GEOMETRY_POLICY: GeometryPolicy = {
  allowNonPortable: true,
  allowRemote: false,
  determinism: "required",
};

let shared: GeometryOperatorRegistry | null = null;
function registry(): GeometryOperatorRegistry {
  // Millimetre documents on a nanometre grid — KiCad's internal unit, and what EDA has always used.
  return (shared ??= registerClipperKernel(builtinGeometryOperators(), { scale: 1e6 }));
}

/**
 * Evaluate a 2D → 2D operator over `rings`. THROWS on a refusal, naming the operator, the code and the
 * detail: a zone fill that silently received an empty polygon would be a board with no copper and no
 * error, which is the worst possible answer from this call.
 */
export function chainOp(op: "offset", params: Record<string, unknown>, chain: Chain): Pt[][] {
  const out = evaluateGeometry(
    registry(),
    op,
    params,
    chainValue(chain),
    // `simple` is DECIDED, never left undefined: the portable offset refuses a chain that crosses
    // itself, and the registry then hands it to polygon-core's clipper offset, which resolves the loop.
    { dim: "1D", vertexCount: chain.segments.length + 1, closed: chain.closed, simple: chainIsSimple(chain) },
    EDA_GEOMETRY_POLICY,
  );
  if (out.kind === "refuse") throw new Error(`geometry ${op} refused (${out.code}): ${out.detail}`);
  if (out.value.dim !== "2D") throw new Error(`geometry ${op} returned ${out.value.dim}, not a region`);
  return out.value.region.rings as Pt[][];
}

export function regionOp(
  op: "boolean" | "inset" | "outset",
  params: Record<string, unknown>,
  rings: readonly Ring[],
): Pt[][] {
  const vertexCount = rings.reduce((t, r) => t + r.length, 0);
  // The operands are moved by whole millimetres so their middle is near the origin, and the answer back. On the
  // nanometre grid a coordinate past 47.45 mm sends clipper-lib to its 128-bit arithmetic, several times slower; a
  // whole-millimetre move is a whole number of grid steps, so the answer is the same (microfab EDA-24: a 60 mm board's
  // pour fill took most of its check).
  const clip = (params.clip as { rings?: readonly Ring[] } | undefined)?.rings ?? [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of [...rings, ...clip]) for (const p of r) (minX = Math.min(minX, p.x)), (minY = Math.min(minY, p.y)), (maxX = Math.max(maxX, p.x)), (maxY = Math.max(maxY, p.y));
  const dx = Number.isFinite(minX) ? Math.round((minX + maxX) / 2) : 0, dy = Number.isFinite(minY) ? Math.round((minY + maxY) / 2) : 0;
  const move = (rs: readonly Ring[], sx: number, sy: number): Ring[] => rs.map((r) => r.map((p) => ({ x: p.x + sx, y: p.y + sy })));
  const moved = dx || dy;
  const out = evaluateGeometry(
    registry(),
    op,
    moved && clip.length ? { ...params, clip: { ...(params.clip as object), rings: move(clip, -dx, -dy) } } : params,
    regionValue({ rings: moved ? move(rings, -dx, -dy) : rings }),
    { dim: "2D", vertexCount },
    EDA_GEOMETRY_POLICY,
  );
  if (out.kind === "refuse") throw new Error(`geometry ${op} refused (${out.code}): ${out.detail}`);
  if (out.value.dim !== "2D") throw new Error(`geometry ${op} returned ${out.value.dim}, not a region`);
  // The kernel builds every ring and point fresh, so handing them on as mutable EDA rings aliases nothing.
  const result = out.value.region.rings as Pt[][];
  return moved ? (move(result, dx, dy) as Pt[][]) : result;
}

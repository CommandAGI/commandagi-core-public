// A corrugated sheet as ONE sketch, in a `.3d.tsx` (bunker's container walls and roof, 2026-11-04): `waves` half-waves,
// each a half ring of mean radius `radius` and thickness `thickness`, alternately up and down, so the closed profile is
// 2 × waves arcs (each side of the sheet) and the two end lines. Consecutive arcs meet tangent by construction; each
// arc's radius is constrained, as hardware/cad/solids.tsx states a profile. The section's area is waves × π × R × t, so
// the extruded sheet's volume is exact. Shared by its test (corrugated-sheet.test.ts) and the measurement:
//   SHEET_WAVES=250 tsx scripts/corrugated-sheet.ts       → time and PlaneGCS's peak heap for 500 arcs
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeDocument } from "@commandagi/3d-core/io";
import { readThreeD } from "./read-code.js";

/** The sheet's `.3d.tsx`: one sketch on the XZ plane, extruded `length` along Y. */
export function corrugatedSheetCode({ waves, radius = 18, thickness = 1.5, length = 200 }: { waves: number; radius?: number; thickness?: number; length?: number }): string {
  const points: string[] = [], segments: string[] = [], constraints: string[] = [];
  const point = (id: string, x: number, y: number) => points.push(`<point id="${id}" x={${x}} y={${y}} />`);
  // The joints on the axis: k at 2Rk − t/2 ("m") and 2Rk + t/2 ("p"). Half ring i spans joints i and i + 1.
  for (let k = 0; k <= waves; k++) {
    point(`m${k}`, 2 * radius * k - thickness / 2, 0);
    point(`p${k}`, 2 * radius * k + thickness / 2, 0);
  }
  for (let i = 0; i < waves; i++) {
    point(`c${i}`, 2 * radius * i + radius, 0);
    const up = i % 2 === 0;
    // An arc runs counter-clockwise from its start: an upper half ring from its right end, a lower one from its left.
    for (const [side, left, right, r] of [["o", `m${i}`, `p${i + 1}`, radius + thickness / 2], ["i", `p${i}`, `m${i + 1}`, radius - thickness / 2]] as const) {
      const id = `${side}${i}`;
      segments.push(`<arc id="${id}" center="c${i}" start="${up ? right : left}" end="${up ? left : right}" radius={${r}} />`);
      constraints.push(`<constraint id="r${id}" kind="radius" entities={["${id}"]} value={${r}} />`);
    }
  }
  segments.push(`<line id="start" a="m0" b="p0" />`, `<line id="end" a="m${waves}" b="p${waves}" />`);
  return `export default () => (
  <part name="Sheet">
    <sketch id="profile" plane={{ type: "datum", plane: "plane_xz" }}>
      ${[...points, ...segments, ...constraints].join("\n      ")}
    </sketch>
    <extrude id="sheet" profile={{ sketch: "profile" }} distance={${length}} operation="new" />
  </part>
);
`;
}

/** The volume the sheet's code declares: its section's area times its length. */
export const corrugatedSheetVolume = ({ waves, radius = 18, thickness = 1.5, length = 200 }: { waves: number; radius?: number; thickness?: number; length?: number }) =>
  waves * Math.PI * radius * thickness * length;

/** The document the code declares, read as the editor and the service read a `.3d.tsx`. */
export async function corrugatedSheetDocText(code: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "corrugated-sheet-"));
  try {
    const file = join(dir, "Sheet.3d.tsx");
    await writeFile(file, code);
    return serializeDocument(await readThreeD(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { observeThreeD } = await import("../src/observe.js");
  const { observeResult } = await import("../src/observe-core.js");
  const { nodePlaneGcsHeapBytes } = await import("@commandagi/gcs-core/node");
  const waves = Number(process.env.SHEET_WAVES ?? 85);
  const text = await corrugatedSheetDocText(corrugatedSheetCode({ waves }));
  const started = performance.now();
  const { observation } = observeResult(await observeThreeD(text, `sheet-${waves}`)) as { observation: { errors: Record<string, string>; bodies: { mass: { volume: number } }[] } };
  console.log(JSON.stringify({
    arcs: 2 * waves,
    ms: Math.round(performance.now() - started),
    planegcsHeapMiB: Math.round(nodePlaneGcsHeapBytes() / 2 ** 20),
    errors: observation.errors,
    volumeRatio: observation.bodies[0] ? observation.bodies[0].mass.volume / corrugatedSheetVolume({ waves }) : null,
  }));
}

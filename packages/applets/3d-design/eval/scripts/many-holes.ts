// A sketched plate with an N-hole field (a perforated panel, a speaker grille), in the three forms a person writes it:
// one sketch of N circles cut through (`sketch`), one sketched hole cut and a linear pattern of it (`pattern`), and one
// `<hole>` of N places (`hole`). `many-holes-bench.ts` times them; `many-holes.test.ts` holds their booleans and mesh.

/** Columns and rows of a field of `n` holes, about twice as wide as deep. */
export function grid(n: number): { cols: number; rows: number } {
  const rows = Math.max(1, Math.round(Math.sqrt(n / 2)));
  return { cols: Math.ceil(n / rows), rows };
}

export const PITCH = 10;
export const RADIUS = 3;
export const THICKNESS = 2;

export function plateSize(n: number): { w: number; d: number } {
  const { cols, rows } = grid(n);
  return { w: cols * PITCH + 20, d: rows * PITCH + 20 };
}

/** The hole centres, the first at the field's lower left corner. */
export function centres(n: number): [number, number][] {
  const { cols, rows } = grid(n);
  const out: [number, number][] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push([(c - (cols - 1) / 2) * PITCH, (r - (rows - 1) / 2) * PITCH]);
  return out;
}

const outline = (n: number) => {
  const { w, d } = plateSize(n);
  return `    <sketch id="outline" name="Outline" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="p1" x={${-w / 2}} y={${-d / 2}} />
      <point id="p2" x={${w / 2}} y={${-d / 2}} />
      <point id="p3" x={${w / 2}} y={${d / 2}} />
      <point id="p4" x={${-w / 2}} y={${d / 2}} />
      <line id="l1" a="p1" b="p2" />
      <line id="l2" a="p2" b="p3" />
      <line id="l3" a="p3" b="p4" />
      <line id="l4" a="p4" b="p1" />
    </sketch>
    <extrude id="plate" name="Plate" profile={{ sketch: "outline" }} distance={${THICKNESS}} operation="new" />
`;
};

export type Form = "sketch" | "pattern" | "hole";

/** The source of the plate of `n` holes (`grid(n)`: a full grid, so `n` is rounded up to it) in one form. */
export function manyHoles(n: number, form: Form): string {
  const { cols, rows } = grid(n);
  const at = centres(n);
  let field: string;
  if (form === "sketch") {
    const points = at.map(([x, y], i) => `      <point id="c${i}" x={${x}} y={${y}} />\n      <circle id="h${i}" center="c${i}" radius={${RADIUS}} />`).join("\n");
    field = `    <sketch id="field" name="Holes" plane={{ type: "datum", plane: "plane_xy" }}>
${points}
    </sketch>
    <extrude id="holes" name="Holes" profile={{ sketch: "field" }} distance={${THICKNESS}} operation="cut" through consumes={["plate"]} />
`;
  } else if (form === "pattern") {
    const [x, y] = at[0]!;
    field = `    <sketch id="seed" name="Hole" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="c0" x={${x}} y={${y}} />
      <circle id="h0" center="c0" radius={${RADIUS}} />
    </sketch>
    <extrude id="hole" name="Hole" profile={{ sketch: "seed" }} distance={${THICKNESS}} operation="cut" through consumes={["plate"]} />
    <linearPattern id="grid" seedFeature="hole" direction={[1, 0, 0]} spacing={${PITCH}} count={${cols}} direction2={[0, 1, 0]} spacing2={${PITCH}} count2={${rows}} consumes={["hole"]} />
`;
  } else {
    const places = JSON.stringify(at.map(([x, y]) => [x, y, THICKNESS]));
    field = `    <hole id="holes" face={{ kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } }} positions={${places}} diameter={${2 * RADIUS}} through={true} />
`;
  }
  return `export default () => (
  <part name="Perforated panel">
${outline(n)}${field}  </part>
);
`;
}

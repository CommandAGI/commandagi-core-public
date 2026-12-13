// A bracket of 40 features that ends in a fillet: the part the feature cache's speed is measured on
// (docs/research/cad-kernels.md § 2026-11-03). `bracket40(lastRadius)` is its .3d.tsx text; the last fillet's radius
// is the edit.
export function bracket40(lastRadius = 1): string {
  const lines: string[] = [];
  const add = (s: string) => lines.push(`    ${s}`);
  add(`<box id="plate" center={[0, 0, 5]} size={[160, 100, 10]} operation="new" />`);
  // Four corner rounds, one feature each.
  [[80, 50], [-80, 50], [-80, -50], [80, -50]].forEach(([x, y], i) =>
    add(`<fillet id="corner${i}" radius={6} edges={[{ kind: "edge", select: { parallel: [0, 0, 1], inBox: { min: [${x! - 1}, ${y! - 1}, -1], max: [${x! + 1}, ${y! + 1}, 11] } } }]} />`),
  );
  // Eight bosses, each with its hole.
  const bosses = [[-60, 30], [-20, 30], [20, 30], [60, 30], [-60, -30], [-20, -30], [20, -30], [60, -30]];
  bosses.forEach(([x, y], i) => {
    add(`<cylinder id="boss${i}" center={[${x}, ${y}, 10]} axis={[0, 0, 1]} radius={7} height={8} operation="add" />`);
    add(`<hole id="hole${i}" face={{ kind: "face", select: { normal: [0, 0, 1], at: [${x! + 5}, ${y}, 18] } }} positions={[[${x}, ${y}, 18]]} diameter={4} through={true} />`);
  });
  // Six slots, each cut and its floor's edges broken.
  [-50, -30, -10, 10, 30, 50].forEach((x, i) => {
    add(`<box id="slot${i}" center={[${x}, 0, 8]} size={[6, 30, 6]} operation="cut" />`);
    add(`<chamfer id="slotEdge${i}" distance={0.5} edges={[{ kind: "edge", select: { parallel: [0, 1, 0], length: { min: 29 }, inBox: { min: [${x - 4}, -16, 9], max: [${x + 4}, 16, 11] } } }]} />`);
  });
  // The outer rims of five bosses' tops.
  bosses.slice(0, 5).forEach(([x, y], i) =>
    add(`<chamfer id="bossEdge${i}" distance={0.6} edges={[{ kind: "edge", select: { radius: { min: 6.9, max: 7.1 }, inBox: { min: [${x! - 8}, ${y! - 8}, 17.9], max: [${x! + 8}, ${y! + 8}, 18.1] } } }]} />`),
  );
  // The plate's bottom edges, then the last fillet: where the eight bosses meet the plate.
  add(`<chamfer id="bottom" distance={0.8} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, -1] } } }]} />`);
  add(`<fillet id="roots" radius={${lastRadius}} edges={[{ kind: "edge", select: { radius: { min: 6.9, max: 7.1 }, inBox: { min: [-100, -100, 9.9], max: [100, 100, 10.1] } } }]} />`);
  return `export default () => (\n  <part name="Bracket 40">\n${lines.join("\n")}\n  </part>\n);\n`;
}

// K branches: each a plate with a hole, a slot and a fillet of its own, joined by one union when `join`
// (bench-docs.ts `branches`). Here, beside the bracket, because a browser journey reads both texts with nothing else
// (tests/workbench/browser_cad_realtime_measure.mjs).
/** The `.3d.tsx` text of K branches. */
export function branchesSource(k: number, { width0 = 40, join = true }: { width0?: number; join?: boolean } = {}): string {
  const lines: string[] = [];
  for (let i = 0; i < k; i++) {
    const x = i * 50;
    const w = i === 0 ? width0 : 40;
    lines.push(
      `<box id="p${i}" center={[${x}, 0, 5]} size={[${w}, 30, 10]} operation="new" />`,
      `<cylinder id="h${i}" center={[${x}, 0, -1]} axis={[0, 0, 1]} radius={5} height={12} operation="cut" consumes={["p${i}"]} />`,
      `<fillet id="f${i}" radius={1.5} consumes={["p${i}"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />`,
      `<box id="s${i}" center={[${x}, 12, 10]} size={[30, 4, 6]} operation="cut" consumes={["p${i}"]} />`,
      `<chamfer id="c${i}" distance={0.5} consumes={["p${i}"]} edges={[{ kind: "edge", select: { parallel: [1, 0, 0], inBox: { min: [${x - 20}, 9, 6.9], max: [${x + 20}, 15, 7.1] } } }]} />`,
      `<box id="t${i}" center={[${x + 22}, 0, 5]} size={[8, 10, 4]} operation="add" consumes={["p${i}"]} />`,
    );
  }
  if (join) lines.push(`<combine id="join" operation="union" consumes={[${Array.from({ length: k }, (_, i) => `"p${i}"`).join(", ")}]} />`);
  return `export default () => (\n  <part name="branches">\n${lines.map((l) => `    ${l}`).join("\n")}\n  </part>\n);\n`;
}

/**
 * ONE COLOUR PER LAYER, AND THE GUARD THAT SAYS SO.
 *
 * The values below are quoted from KiCad's default pcbnew dark theme. They are anchored OUTSIDE this
 * repository on purpose: this table used to exist twice (once in `lib/render/pcb-scene.ts` keyed by
 * name, once in `model/layer-planes.ts` derived from the cross-section), the two disagreed about the
 * same board, and both were rendered in one editor — F.Cu was `#C83434` on the 2D canvas and
 * `#cf3030` in the 3D tab. Reading the answer back out of one of them would have locked that in.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { layerColor, UNNAMED_LAYER_COLOR, type CrossSectionPosition } from "./layer-color";
import { pcbLayerRows } from "./layer-planes";
import type { LayerStack } from "./layer-stack";

const conductor = (i: number, n: number): CrossSectionPosition => ({
  role: "conductor",
  conductorIndex: i,
  conductorCount: n,
});

test("a board layer is KiCad's published colour, and the cross-section does not override it", () => {
  assert.equal(layerColor("F.Cu"), "#C83434");
  assert.equal(layerColor("B.Cu"), "#4D7FC4");
  assert.equal(layerColor("In1.Cu"), "#7FC87F");
  assert.equal(layerColor("Edge.Cuts"), "#D0D000");
  // Stating where it sits changes nothing — the published convention is the answer where it exists.
  assert.equal(layerColor("F.Cu", conductor(0, 4)), "#C83434");
  assert.equal(layerColor("In1.Cu", conductor(1, 4)), "#7FC87F");
});

test("a level no convention names is coloured by where it sits, red at the top and blue at the bottom", () => {
  // Closed form, computed by hand rather than read back: h=0, s=0.62, l=0.5 → c=0.62, x=0, m=0.19 →
  // (0.81, 0.19, 0.19) → cf 30 30. And h=220 → hp=11/3, x=0.62/3 → (0.19, 0.3967, 0.81) → 30 65 cf.
  assert.equal(layerColor("M1", conductor(0, 4)), "#cf3030");
  assert.equal(layerColor("M4", conductor(3, 4)), "#3065cf");
  // A single-level stack does not divide by zero.
  assert.equal(layerColor("M1", conductor(0, 1)), "#cf3030");
  // The two ends hold when a level is inserted; the middles move, because the cross-section did.
  const four = [0, 1, 2, 3].map((i) => layerColor(`X${i}`, conductor(i, 4)));
  const five = [0, 1, 2, 3, 4].map((i) => layerColor(`X${i}`, conductor(i, 5)));
  assert.equal(four[0], five[0]);
  assert.equal(four[3], five[4]);
  assert.notEqual(four[1], five[1]);
  assert.equal(new Set(five).size, 5);
});

test("a layer with neither a convention nor a position gets an explicit no-opinion grey", () => {
  assert.equal(layerColor("Nonsense.Layer"), UNNAMED_LAYER_COLOR);
  assert.equal(UNNAMED_LAYER_COLOR, "#888888");
});

test("the 3D layer list renders the SAME hex the 2D canvas paints with", () => {
  const stack: LayerStack = {
    id: "drift",
    domain: "pcb",
    units: "mm",
    layers: [
      { name: "F.Mask", role: "mask", thickness: 0.01 },
      { name: "F.Cu", role: "conductor", thickness: 0.035 },
      { name: "CORE", role: "dielectric", thickness: 1.51 },
      { name: "In2.Cu", role: "conductor", thickness: 0.035 },
      { name: "B.Cu", role: "conductor", thickness: 0.035 },
    ],
  };
  for (const row of pcbLayerRows(stack, undefined)) {
    assert.equal(row.color, layerColor(row.name), `${row.name} must be one colour, not two`);
  }
});

test("no second PCB layer colour table has grown anywhere in this package", () => {
  // The mechanism the old duplicate did not have. `pcb-scene.ts`'s own docblock said it: "Two copies
  // of a colour table is two boards, and there was no mechanism that would ever have told us they had
  // drifted." This is that mechanism — any file that maps a KiCad layer name to a hex fails it.
  const root = fileURLToPath(new URL("..", import.meta.url));
  const mine = join(root, "model", "layer-color.ts");
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== "node_modules") walk(path);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry) || path === mine) continue;
      const source = readFileSync(path, "utf8");
      if (/["']?(F|B)\.(Cu|Mask|SilkS|Paste)["']?\s*:\s*["']#[0-9A-Fa-f]{6}/.test(source)) {
        offenders.push(path.slice(root.length));
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, [], "a layer name mapped to a hex outside model/layer-color.ts");
});

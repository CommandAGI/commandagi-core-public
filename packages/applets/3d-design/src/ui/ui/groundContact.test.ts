import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTACT_BELOW_MM, groundContact, type ContactBody } from "./groundContact";

/** A box's 12 triangles (mm), wound outward unless `flip` (a mesher may wind a body either way). */
function box([x0, y0, z0]: number[], [x1, y1, z1]: number[], flip = false): ContactBody {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const index = faces.flatMap((f) => (flip ? [f[0]!, f[2]!, f[1]!] : f)) as number[];
  return { positions: v.flat() as number[], index };
}

const at = (c: NonNullable<ReturnType<typeof groundContact>>, x: number, y: number) => {
  const k = Math.floor((y - c.y0) / c.cell) * c.nx + Math.floor((x - c.x0) / c.cell);
  return { z: c.z[k]!, dist: c.dist[k]! };
};

test("a warehouse's yard slab is its ground contact: the ground meets the yard's top, not the floor's, the roof's or a machine's (TalOS, Le Mose, 2026-11-07)", () => {
  const yard = box([-60000, -40000, -3900], [60000, 40000, -1300]);
  const floor = box([-50000, -30000, -1300], [50000, 30000, 0], true);
  const machine = box([0, 0, 0], [2000, 2000, 1000]);
  const roof = box([-54000, -30000, 12000], [54000, 30000, 12300]);
  const c = groundContact([yard, floor, machine, roof])!;
  assert.ok(c);
  // Under the hall the yard is the lower of the two pavements: the hall stands on it.
  assert.equal(at(c, 1000, 1000).z, -1300 - CONTACT_BELOW_MM);
  assert.equal(at(c, 1000, 1000).dist, 0);
  assert.equal(at(c, -58000, 38000).z, -1300 - CONTACT_BELOW_MM, "the yard's edge");
  // Round it, the band takes the edge's height, at its distance: the embankment's start.
  const out = at(c, 70500, 0);
  assert.equal(out.z, -1300 - CONTACT_BELOW_MM);
  assert.ok(Math.abs(out.dist - 10000) <= 1000, `10 m out (${out.dist})`);
  assert.equal(at(c, 60000 + 25000, 40000 + 25000).dist, Infinity, "past the band (35 m off the corner) the ground is the photo's own");
});

test("a design with no pavement leaves the ground as it is: a machine stands on the natural ground", () => {
  assert.equal(groundContact([box([0, 0, 0], [2000, 2000, 1000]), box([0, 3000, 0], [1000, 4000, 2000])]), null);
  assert.equal(groundContact([]), null);
});

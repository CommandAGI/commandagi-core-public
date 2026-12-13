import assert from "node:assert/strict";
import test from "node:test";
import { packageBody } from "./package-body";
import type { FootprintView, PadView } from "./types";

function footprint(
  libId: string,
  pads: Array<Pick<PadView, "local" | "at" | "size" | "padType">>,
  overrides: Partial<FootprintView> = {},
): FootprintView {
  return {
    id: "fp",
    node: "fp",
    foreign: [],
    uuid: "fp",
    libId,
    ref: "U1",
    value: libId,
    layer: "F.Cu",
    at: { x: 10, y: 20 },
    rot: 0,
    pads: pads.map((pad, index) => ({
      id: `fp/${index}`,
      node: "fp",
      footprint: "fp",
      number: "1",
      shape: "rect",
      rot: 0,
      layers: ["F.Cu"],
      net: 0,
      netName: "",
      ...pad,
    })),
    attr: [],
    ...overrides,
  };
}

test("mechanical mounting holes do not get fake component boxes", () => {
  const fp = footprint("MountingHole_3.2mm_M3", [
    {
      local: { x: 0, y: 0 },
      at: { x: 10, y: 20 },
      size: { w: 6, h: 6 },
      padType: "np_thru_hole",
    },
  ]);
  assert.equal(packageBody(fp), null);
});

test("package families derive distinct physically plausible materials", () => {
  const pads = [
    {
      local: { x: -2, y: 0 },
      at: { x: 8, y: 20 },
      size: { w: 1, h: 1.5 },
      padType: "smd",
    },
    {
      local: { x: 2, y: 0 },
      at: { x: 12, y: 20 },
      size: { w: 1, h: 1.5 },
      padType: "smd",
    },
  ];
  const ic = packageBody(footprint("SOIC-8", pads));
  const crystal = packageBody(footprint("Crystal_SMD_3.2x2.5mm", pads));
  const connector = packageBody(footprint("PinHeader_1x02", pads));
  assert.equal(ic?.kind, "ic");
  assert.equal(crystal?.kind, "crystal");
  assert.equal(connector?.kind, "connector");
  assert.ok((crystal?.metalness ?? 0) > (ic?.metalness ?? 1));
});

test("asymmetric package bodies use the transformed local pad bounds center", () => {
  const fp = footprint(
    "SOT-23",
    [
      {
        local: { x: -1, y: -1 },
        at: { x: 11, y: 19 },
        size: { w: 0.6, h: 1 },
        padType: "smd",
      },
      {
        local: { x: -1, y: 1 },
        at: { x: 9, y: 19 },
        size: { w: 0.6, h: 1 },
        padType: "smd",
      },
      {
        local: { x: 1, y: 0 },
        at: { x: 10, y: 21 },
        size: { w: 0.6, h: 1 },
        padType: "smd",
      },
    ],
    { rot: 90 },
  );
  const body = packageBody(fp);
  assert.ok(body);
  assert.equal(body.cx, 10);
  assert.equal(body.cy, 20);
  assert.equal(body.rotDeg, 90);
});

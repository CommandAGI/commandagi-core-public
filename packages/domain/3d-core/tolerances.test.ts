// Tolerances against numbers typed here from the standards' own tables (ISO 286-2, ISO 492 Normal) and a stack-up
// worked by hand. The whole path (a document's dimensions, `<check kind="fit|stackup|tolerances">`, the real 3D
// service, `commandagi check`) is tests/workbench/design-checks.test.mjs over examples/design-checks/3d.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classDeviations, fitOf, stackup, toleranceLimits, toleranceSuffix, type StackInput } from "./tolerances";
import { TOLERANCE_TABLES } from "./tolerance-tables";

const limits = (nominal: number, tol: Parameters<typeof toleranceLimits>[1]) => {
  const l = toleranceLimits(nominal, tol);
  if ("error" in l) throw new Error(l.error);
  return l;
};

test("a class is the table's row at the size, with its source; a size on a range's edge belongs to the lower range", () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  const h7 = limits(25, { class: "H7" });
  near(h7.upper, 0.021); near(h7.lower, 0);
  assert.ok(h7.source && h7.source.length > 0);
  const g6 = limits(25, { class: "g6" });
  near(g6.upper, -0.007); near(g6.lower, -0.02);
  near(limits(10, { class: "H7" }).upper, 0.015); // 6 < 10 <= 10
  near(limits(10.01, { class: "H7" }).upper, 0.018); // 10 < 10.01 <= 18
  near(limits(15, { class: "ISO 492 bore" }).lower, -0.008);
  assert.match(String((toleranceLimits(25, { class: "H77" }) as { error: string }).error), /no tolerance class "H77": a class is an ISO 286 class/);
  assert.match(String((toleranceLimits(3200, { class: "H7" }) as { error: string }).error), /H7: ISO 286 gives sizes over 0 up to 3150 mm, not 3200 mm/);
  assert.match(String((toleranceLimits(900, { class: "x7" }) as { error: string }).error), /x7: ISO 286-1 gives no fundamental deviation x at 900 mm/);
  assert.match(String((toleranceLimits(0.8, { class: "H14" }) as { error: string }).error), /IT14 to IT18 are not used at 1 mm and below/);
  assert.match(String((toleranceLimits(5, { class: "H7", upper: 0.1, lower: 0 }) as { error: string }).error), /give the class \(H7\) or the deviations, not both/);
  assert.match(String((toleranceLimits(5, { upper: -0.1, lower: 0.1 }) as { error: string }).error), /upper deviation \(-0.1\) is below the lower \(0.1\)/);
});

// The published ISO 286-2 limit deviations, as read: fixtures/iso-286-2-misumi.csv (27 classes to 120 mm, µm, each row
// with its source) and fixtures/iso-286-2-ansi-b4.2.csv (ANSI B4.2 Tables 6-6 to 6-29, every letter, grades 1 to 16, to
// 500 mm, mm as printed; extracted from https://kiralytool.com/wp-content/uploads/2017/05/hole-shaft-tolerance-chart.pdf
// with pdftotext -layout; a sign the extraction lost is absent).
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim().split("\n").slice(1).map((l) => l.split(","));
// Misprints of the ANSI chart, each against its own neighbours: the band of each is not its grade's IT.
const MISPRINTS = new Set([
  "A9,10,14", // +0.338: the 14-18 row prints +0.333 (290 + IT9 43)
  "T5,65,80", // -0.088: a band of 18 µm; IT5 is 13 (-70 - 13 = -83)
  "s5,30,40", "s5,40,50", // 0.540: the decimal point moved (0.054 = 43 + IT5 11)
]);

test("every ISO 286 class is computed from its fundamental deviation and grade, and agrees with the published ISO 286-2 tables", () => {
  let checked = 0;
  for (const [cls, , upto, upper, lower] of fixture("iso-286-2-misumi.csv")) {
    const d = classDeviations(cls!, Number(upto));
    assert.ok(!("error" in d), `${cls} at ${upto}: ${JSON.stringify(d)}`);
    assert.ok(Math.abs(d.upper * 1000 - Number(upper)) < 1e-6 && Math.abs(d.lower * 1000 - Number(lower)) < 1e-6, `${cls} at ${upto}: ${d.upper}/${d.lower}`);
    checked++;
  }
  for (const [cls, over, upto, upper, lower] of fixture("iso-286-2-ansi-b4.2.csv")) {
    if (MISPRINTS.has(`${cls},${over},${upto}`)) continue;
    const d = classDeviations(cls!, Number(upto));
    assert.ok(!("error" in d), `${cls} at ${upto}: ${JSON.stringify(d)}`);
    for (const [text, got] of [[upper!, d.upper], [lower!, d.lower]] as const) {
      // A printed value is good to half its last digit; js and JS of an odd IT are printed as ±(IT - 1)/2 or rounded.
      const digits = (text.split(".")[1] ?? "").length;
      const tol = Math.max(0.5 * 10 ** -digits, /^js/i.test(cls!) ? 0.0005 : 0) + 1e-9;
      const signed = /^[+-]/.test(text) || Number(text) === 0;
      const ok = signed ? Math.abs(Number(text) - got) <= tol : Math.abs(Math.abs(Number(text)) - Math.abs(got)) <= tol;
      assert.ok(ok, `${cls} over ${over} to ${upto}: printed ${upper}/${lower}, computed ${d.upper}/${d.lower}`);
    }
    checked++;
  }
  assert.ok(checked > 7000, `${checked} published classes checked`);
});

test("the fundamental deviations over 500 mm hold to the formulas of ISO 286-1 they were rounded from", () => {
  const rows = TOLERANCE_TABLES["iso-286-1-deviations"]!.filter((r) => Number(r.overMm) >= 500);
  const grades = TOLERANCE_TABLES["iso-286-1-grades"]!;
  assert.equal(rows.length, 16);
  for (const r of rows) {
    // D is the geometric mean of the range: the main range (500-630 …) for d to p, the intermediate one for s, t, u.
    const g = grades.find((x) => Number(r.uptoMm) > Number(x.overMm) && Number(r.uptoMm) <= Number(x.uptoMm))!;
    const M = Math.sqrt(Number(g.overMm) * Number(g.uptoMm)), D = Math.sqrt(Number(r.overMm) * Number(r.uptoMm));
    const it7 = Number(g.it7);
    const formula: Record<string, number> = {
      d: -16 * M ** 0.44, e: -11 * M ** 0.41, f: -5.5 * M ** 0.41, g: -2.5 * M ** 0.34,
      m: 0.024 * M + 12.6, n: 0.04 * M + 21, p: 0.072 * M + 37.8, s: it7 + 0.4 * D, t: it7 + 0.63 * D, u: it7 + D,
    };
    for (const [k, v] of Object.entries(formula))
      assert.ok(Math.abs(Number(r[k]) - v) <= 0.05 * Math.abs(v), `${k} over ${r.overMm} to ${r.uptoMm}: ${r[k]} against ${v.toFixed(1)}`);
  }
});

test("the classes the microfab designs name: E10, e8 and H9 at chamber sizes, H13, and ISO 2768-1", () => {
  const um = (cls: string, size: number) => {
    const d = classDeviations(cls, size);
    if ("error" in d) throw new Error(d.error);
    return [Math.round(d.upper * 1000), Math.round(d.lower * 1000)];
  };
  assert.deepEqual(um("E10", 6), [68, 20]);
  assert.deepEqual(um("H9", 255), [130, 0]);
  assert.deepEqual(um("e8", 250), [-100, -172]);
  assert.deepEqual(um("H13", 31.7), [390, 0]);
  assert.deepEqual(um("g6", 30.8), [-9, -25]);
  assert.deepEqual(um("H7", 2800), [210, 0]);
  assert.deepEqual(um("ISO 2768-m", 50), [300, -300]);
  assert.match(String((classDeviations("ISO 2768-v", 2) as { error: string }).error), /ISO 2768-v gives no deviation at 2 mm/);
});

test("a fit's kind is read from both ends: H7/g6 clears, H7/p6 interferes, H7/k6 is a transition, zero clearance clears", () => {
  const fit = (h: string, s: string, d = 25) => fitOf(limits(d, { class: h }), limits(d, { class: s }));
  assert.equal(fit("H7", "g6").kind, "clearance");
  assert.equal(fit("H7", "p6").kind, "interference");
  assert.equal(fit("H7", "k6").kind, "transition");
  assert.equal(fit("H7", "h6").kind, "clearance"); // the least clearance is 0
  const bearing = fitOf(limits(15, { class: "ISO 492 bore" }), limits(15, { class: "k5" }));
  assert.equal(bearing.kind, "interference");
});

test("a stack-up: worst case, RSS and seeded Monte Carlo, with each contributor's sensitivity and share", () => {
  // gap = +A - B - C; A = 11.5 +0.1/0, B = 11 0/-0.12, C = 0.2 ±0.05 (worked by hand).
  const input = (ref: string, coefficient: number, nominal: number, upper: number, lower: number): StackInput =>
    ({ term: `${coefficient > 0 ? "+" : "-"}${ref}`, ref, coefficient, of: "dimension", limits: { nominal, upper, lower, min: nominal + lower, max: nominal + upper } });
  const chain = [input("A", 1, 11.5, 0.1, 0), input("B", -1, 11, 0, -0.12), input("C", -1, 0.2, 0.05, -0.05)];
  const r = stackup(chain, { limit: { min: 0.05, max: 0.6 } });
  assert.deepEqual([r.nominal, r.worstCase.min, r.worstCase.max], [0.3, 0.25, 0.57]);
  assert.equal(r.within, true);
  // RSS: mean 0.41, half band √(0.05² + 0.06² + 0.05²) = √0.0086 = 0.092736.
  assert.deepEqual([r.rss.mean, r.rss.min, r.rss.max], [0.41, 0.317264, 0.502736]);
  assert.deepEqual(r.contributors.map((c) => [c.ref, c.sensitivity, c.worstCaseShare]), [["A", 1, 0.3125], ["B", -1, 0.375], ["C", -1, 0.3125]]);
  const mc = stackup(chain, { limit: { min: 0.05, max: 0.6 }, method: "monte-carlo", samples: 50000, seed: 7 });
  assert.ok(Math.abs(mc.monteCarlo!.mean - 0.41) < 0.002 && Math.abs(mc.monteCarlo!.max - 0.5027) < 0.01, JSON.stringify(mc.monteCarlo));
  assert.deepEqual(stackup(chain, { method: "monte-carlo", samples: 50000, seed: 7 }).monteCarlo!.max, mc.monteCarlo!.max, "one seed, one answer");
  const loose = stackup([input("A", 1, 11.5, 0.3, -0.3), chain[1]!, chain[2]!], { limit: { min: 0.05, max: 0.6 } });
  assert.equal(loose.within, false);
  assert.deepEqual([loose.worstCase.min, loose.worstCase.max], [-0.05, 0.77]);
});

test("a drawing writes a tolerance after its nominal", () => {
  assert.equal(toleranceSuffix(12, { upper: 0.05, lower: -0.05 }), " ±0.05");
  assert.equal(toleranceSuffix(11.5, { upper: 0.1, lower: 0 }), " +0.1/0");
  assert.equal(toleranceSuffix(35, { class: "H7" }), " H7 (+0.025/0)");
  assert.equal(toleranceSuffix(20, { basic: true }), "");
});

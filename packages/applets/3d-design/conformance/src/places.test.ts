// The places agree (docs/geometry-conformance.md § the places agree): the case found Printer-001's printed parts with
// 52 overhangs and 32 sweep clashes at the cloud and 63 overhangs and no clash at a local service built from main. The
// comparison must name each such difference, and must not call two runs different for what varies from run to run.
import assert from "node:assert/strict";
import test from "node:test";
import { compareVerdicts, verdictOf } from "./places";

const finding = (check: string, rule: string, extra: Record<string, unknown> = {}) => ({ check, rule, severity: "error", message: `${rule} somewhere ${Math.random()}`, ...extra });
const report = (overhangs: number, clashes: number, build: string) => ({
  file: "Printed parts.3d.tsx",
  kind: "3d",
  checks: [{ id: "fdm", kind: "printability", status: "failed", ms: Math.random() * 1000 }, { id: "sweep", kind: "interference", status: clashes ? "failed" : "passed" }],
  findings: [
    ...Array.from({ length: overhangs }, () => finding("fdm", "print.overhang")),
    ...Array.from({ length: clashes }, () => finding("sweep", "clash")),
    // Accepted findings are not the verdict: an accept covers them at every place.
    finding("fdm", "print.hole", { suppressedBy: "holesUnjudged" }),
  ],
  ran: { kernel: "3d", place: "local", build, calls: 3 },
});

test("two places that measured the same are one verdict, whatever their times and messages", () => {
  const a = verdictOf(report(63, 0, "source:aaaaaaaaaaaaaaaa"));
  const b = verdictOf(report(63, 0, "source:aaaaaaaaaaaaaaaa"));
  assert.deepEqual(compareVerdicts({ place: "local", verdict: a }, { place: "cloud", verdict: b }), []);
  assert.deepEqual(a, { checks: { fdm: { status: "failed", findings: { "error print.overhang": 63 } }, sweep: { status: "passed", findings: {} } } });
});

test("the Printer-001 difference is named rule by rule", () => {
  const cloud = verdictOf(report(52, 32, "sha256:d6a53c265c337e0e"));
  const local = verdictOf(report(63, 0, "source:aaaaaaaaaaaaaaaa"));
  assert.deepEqual(compareVerdicts({ place: "cloud", verdict: cloud }, { place: "local", verdict: local }), [
    "fdm: error print.overhang: 52 at cloud, 63 at local",
    "sweep: failed at cloud, passed at local",
    "sweep: error clash: 32 at cloud, 0 at local",
  ]);
});

test("a place that refuses the document differs from one that checks it", () => {
  const refused = verdictOf({ error: "the 3D build is not whole" });
  const checked = verdictOf(report(1, 0, "source:aaaaaaaaaaaaaaaa"));
  assert.deepEqual(compareVerdicts({ place: "cloud", verdict: refused }, { place: "local", verdict: checked }), ["the document: refused (the 3D build is not whole) at cloud, checked at local"]);
});

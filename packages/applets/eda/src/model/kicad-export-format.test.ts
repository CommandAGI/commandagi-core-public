// THE EXPORTED BOARD IS A FILE KICAD OPENS. Two format faults were found by loading the demo board's export in KiCad
// 10's `kicad-cli` (wave F `domains`), and both are pinned here with the structural fact and, where kicad-cli is
// installed, with KiCad's own answer:
//
//   • a via names TWO layers (where it starts, where it ends); the exporter wrote every copper layer the barrel crosses,
//     and KiCad's parser stops at the third: `Expecting ')'`. A blind or buried via says which.
//   • a board graphic's `(start …)`/`(end …)` are the first forms after the tag; the exporter wrote the exchange extras
//     (`(stroke (type solid))`) before them, and KiCad refuses it: `Expecting 'start'`.
//
// Run: node --import tsx --test packages/applets/eda/src/model/kicad-export-format.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { demoBoard } from "../demoBoard";
import { exportKicadPcb } from "./kicad-export";

const text = exportKicadPcb(demoBoard()) as string;

/** The balanced form starting at `at`, as text. */
function form(source: string, at: number): string {
  let depth = 0;
  for (let i = at; i < source.length; i++) {
    if (source[i] === "(") depth++;
    else if (source[i] === ")" && --depth === 0) return source.slice(at, i + 1);
  }
  throw new Error("unbalanced");
}
const forms = (tag: string): string[] => {
  const out: string[] = [];
  for (let i = text.indexOf(`(${tag}`); i >= 0; i = text.indexOf(`(${tag}`, i + 1))
    if (/[\s()]/.test(text[i + tag.length + 1] ?? "")) out.push(form(text, i));
  return out;
};

test("every via names exactly two layers, the ones it starts and ends on", () => {
  const vias = forms("via");
  assert.ok(vias.length >= 5, "the demo board has vias");
  for (const v of vias) {
    const layers = /\(layers ([^)]*)\)/.exec(v)?.[1]?.match(/"[^"]+"/g) ?? [];
    assert.deepEqual(layers, ['"F.Cu"', '"B.Cu"'], v);
    assert.doesNotMatch(v, /In\d\.Cu/, "the inner layers are implied, never listed");
    assert.doesNotMatch(v, /blind|buried/, "a through via says nothing more");
  }
});

test("a board graphic starts with its geometry: start and end come before the stroke", () => {
  const lines = forms("gr_line");
  assert.equal(lines.length, 4);
  for (const l of lines) {
    const inner = l.slice("(gr_line".length).trimStart();
    assert.match(inner, /^\(start /, l);
    assert.ok(inner.indexOf("(end ") < inner.indexOf("(stroke"), l);
  }
});

const cli = process.env.COMMANDAGI_KICAD_CLI || ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"].find((p) => existsSync(p));
test("KiCad's own kicad-cli loads the exported board and finds only the net the demo leaves unrouted", { skip: cli ? false : "kicad-cli is not installed" }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "eda-export-"));
  try {
    writeFileSync(path.join(dir, "rail.kicad_pcb"), text);
    writeFileSync(path.join(dir, "rail.kicad_pro"), "{}");
    const run = (args: string[]) => {
      try {
        return execFileSync(cli!, args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        // A DRC run exits non-zero when it reports violations; it still writes its report.
        return String((e as { stdout?: string }).stdout ?? "") + String((e as { stderr?: string }).stderr ?? "");
      }
    };
    const out = run(["pcb", "drc", "--format", "json", "--severity-all", "--refill-zones", "-o", "drc.json", "rail.kicad_pcb"]);
    assert.doesNotMatch(out, /Failed to load board/, out);
    const report = JSON.parse(readFileSync(path.join(dir, "drc.json"), "utf8")) as {
      violations: { type: string }[];
      unconnected_items: { items: { description: string }[] }[];
    };
    // The board opens. What it says about the design is the design's (SENSE is deliberately left unrouted, and the
    // parts name a footprint library this project has no table for): nothing about the file's own form.
    const types = new Set(report.violations.map((v) => v.type));
    for (const t of types) assert.ok(["lib_footprint_issues", "silk_over_copper"].includes(t), `unexpected DRC finding ${t}`);
    assert.equal(report.unconnected_items.length, 1, "only SENSE, which the demo leaves unrouted");
    assert.match(JSON.stringify(report.unconnected_items[0]), /SENSE/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

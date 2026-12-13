// Two engines' corpus runs (`corpus.ts --out`) against the phase-2 go/no-go (docs/research/cad-kernels.md § design
// (c)): how many of the documents the reference builds the other one builds, how many of those agree in volume
// within 1e-6 relative, and the cold start, rebuild CPU and memory of each.
//
//   npx tsx scripts/corpus-compare.ts REFERENCE.jsonl OTHER.jsonl [--json]
//
// "Builds" means: no feature failed and at least one body came out. A document the reference does not build is not
// counted. Volumes are compared body by body in order; a document agrees when every body does and the counts match.
import { readFileSync } from "node:fs";

interface Doc {
  document: string;
  failures?: number;
  errors?: Record<string, string>;
  bodies?: { volume: number; faces: number; edges: number; vertices: number }[];
  rebuildMs?: number;
  memoryMiB?: number;
  error?: string;
}

function load(path: string) {
  const lines = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const head = lines.find((l) => l.engine) ?? {};
  const docs = new Map<string, Doc>(lines.filter((l) => l.document).map((l) => [l.document, l]));
  return { head, docs };
}

const builds = (d?: Doc) => !!d && !d.error && (d.failures ?? 0) === 0 && (d.bodies?.length ?? 0) > 0;

const [refPath, otherPath] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!refPath || !otherPath) {
  console.error("usage: npx tsx scripts/corpus-compare.ts REFERENCE.jsonl OTHER.jsonl [--json]");
  process.exit(2);
}
const ref = load(refPath);
const other = load(otherPath);
const built = [...ref.docs.values()].filter(builds);
const rows = built.map((r) => {
  const o = other.docs.get(r.document);
  if (!builds(o)) {
    const why = o?.error ?? Object.values(o?.errors ?? {})[0] ?? (o ? "no body" : "not run");
    return { document: r.document, builds: false, agrees: false, rel: null as number | null, why };
  }
  const same = o!.bodies!.length === r.bodies!.length;
  const rel = same
    ? Math.max(...r.bodies!.map((b, i) => Math.abs(b.volume - o!.bodies![i]!.volume) / Math.max(Math.abs(b.volume), 1e-300)))
    : null;
  return { document: r.document, builds: true, agrees: rel !== null && rel <= 1e-6, rel, why: same ? "" : `${r.bodies!.length} bodies against ${o!.bodies!.length}` };
});
const sum = (m: Map<string, Doc>, docs: string[], k: "rebuildMs") => docs.reduce((s, d) => s + (m.get(d)?.[k] ?? 0), 0);
const both = rows.filter((r) => r.builds).map((r) => r.document);
const peak = (m: Map<string, Doc>) => Math.max(...[...m.values()].map((d) => d.memoryMiB ?? 0));
const result = {
  reference: ref.head,
  other: other.head,
  referenceBuilds: built.length,
  otherBuilds: both.length,
  buildShare: both.length / built.length,
  agree: rows.filter((r) => r.agrees).length,
  agreeShare: both.length ? rows.filter((r) => r.agrees).length / both.length : 0,
  rebuildCpuMs: { reference: sum(ref.docs, both, "rebuildMs"), other: sum(other.docs, both, "rebuildMs"), documents: both.length },
  memoryMiB: { reference: peak(ref.docs), other: peak(other.docs) },
  rows,
};
if (process.argv.includes("--json")) console.log(JSON.stringify(result, null, 1));
else {
  for (const r of rows)
    console.log(`${r.builds ? (r.agrees ? "agree " : "differ") : "fails "} ${r.rel === null ? "".padEnd(9) : r.rel.toExponential(1).padEnd(9)} ${r.document}${r.why ? `  — ${r.why.slice(0, 140)}` : ""}`);
  console.log(
    `\n${result.other.engine} builds ${both.length} of the ${built.length} documents ${result.reference.engine} builds (${(100 * result.buildShare).toFixed(1)}%, go/no-go ≥ 95%); ` +
      `${result.agree} of those ${both.length} agree in volume within 1e-6 (${(100 * result.agreeShare).toFixed(1)}%, go/no-go ≥ 99%).`,
  );
  console.log(
    `cold start ${result.reference.startMs} ms / ${result.other.startMs} ms; rebuild CPU over the ${both.length} both build: ` +
      `${result.rebuildCpuMs.reference} ms / ${result.rebuildCpuMs.other} ms; WebAssembly memory after the corpus ${result.memoryMiB.reference} / ${result.memoryMiB.other} MiB`,
  );
}

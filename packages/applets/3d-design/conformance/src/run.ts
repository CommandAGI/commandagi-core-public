// The geometry conformance runner (docs/geometry-conformance.md).
//
//   npm run gate --prefix packages/applets/3d-design/conformance            the CI gate: OCCT and SMLib, 3 fresh processes each
//   npm run full --prefix packages/applets/3d-design/conformance            the nightly run: every engine, N = 100, the full sweeps
//   npx tsx src/run.ts --fixtures F09,F10 --runs 20                         some fixtures
//   npx tsx src/run.ts --engines smlib-fork-asan --runs 1                   the sanitizer column: reports counted by source line
//   npx tsx src/run.ts --write-baseline                                     record the OCCT column as the gate's baseline
//
// Engines: occt (OCCT 8.0.1 through occt-wasm, the 3D service's kernel), smlib (npm's @classcad/smlibwasm 0.3.0), and the
// builds of packages/kernels/smlib-fork when they exist: smlib-fork (our patches) and smlib-upstream (the same
// recipe without them). Each run is a fresh process; run 0 takes the fixtures in order, the others in a shuffled
// order, so a later fixture also runs after unrelated parts have moved the allocator. A manifest per engine goes to
// results/<engine>.json. The gate fails when an OCCT fixture that passes in baseline.json does not pass now, or
// when OCCT lies on a fixture where baseline.json records no lie.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Geometry } from "../../src/ui/model/geometry";
import { FIXTURES } from "./fixtures";
import { type Outcome, type Status, runFixture } from "./harness";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const FORK_BUILD = join(ROOT, "../../../kernels/smlib-fork/build");

const ENGINES: Record<string, { available: () => boolean; make: () => Promise<Geometry> }> = {
  occt: { available: () => true, make: async () => (await import("./engines/occt")).occtEngine() },
  smlib: { available: () => true, make: async () => (await import("./engines/smlib")).smlibEngine("smlib") },
  "smlib-fork": {
    available: () => existsSync(join(FORK_BUILD, "fork/smlibwasm.wasm")),
    make: async () => (await import("./engines/smlib")).smlibEngine("smlib-fork", join(FORK_BUILD, "fork")),
  },
  // The fork under AddressSanitizer and UndefinedBehaviorSanitizer (build.mjs wasm --asan): a report ends the
  // process, so a fixture that touches freed memory shows as a crash. Not in the default set: it is slow.
  "smlib-fork-asan": {
    available: () => existsSync(join(FORK_BUILD, "fork-asan/smlibwasm.wasm")),
    make: async () => (await import("./engines/smlib")).smlibEngine("smlib-fork-asan", join(FORK_BUILD, "fork-asan")),
  },
  "smlib-upstream": {
    available: () => existsSync(join(FORK_BUILD, "upstream/smlibwasm.wasm")),
    make: async () => (await import("./engines/smlib")).smlibEngine("smlib-upstream", join(FORK_BUILD, "upstream")),
  },
};

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(name);

// ── the child: one engine, a list of fixtures, one JSON line each ──────────────────────────────────────

async function child() {
  const engine = await ENGINES[arg("--child")!].make();
  const full = arg("--sweeps") === "full";
  console.log(JSON.stringify({ engine: engine.engine, build: engine.build }));
  for (const id of arg("--fixtures")!.split(",")) {
    const f = FIXTURES.find((x) => x.id === id)!;
    console.log(JSON.stringify({ start: id }));
    console.log(JSON.stringify({ outcome: runFixture(engine, f, { full }) }));
  }
}

// ── the parent ─────────────────────────────────────────────────────────────────────────────────────────

interface RunResult {
  build: string;
  outcomes: Map<string, Outcome>;
  /** Sanitizer reports (UBSan "runtime error", AddressSanitizer "ERROR") per fixture, by source location. */
  sanitizer: Map<string, Record<string, number>>;
}

// A sanitizer build is many times slower: its fixtures get this many times their time.
const SLOWDOWN = (engine: string) => (engine.endsWith("-asan") ? 10 : 1);

/** The source location of one sanitizer report line, or null when the line is not one. */
export function sanitizerSite(line: string): string | null {
  const ub = /([^\s:]+\.(?:cpp|h|hpp|c)):(\d+):\d+: runtime error: ([^']*?)(?: of type| for type|$|')/.exec(line);
  if (ub) return `${ub[1]}:${ub[2]} ${ub[3]!.trim()}`;
  if (/ERROR: AddressSanitizer/.test(line)) return line.replace(/^.*ERROR: AddressSanitizer: /, "asan: ").replace(/ on address.*$/, "");
  return null;
}

/** Runs the fixtures in one fresh process per attempt; a hang or a crash ends that fixture and a new process takes the rest. */
async function runOnce(engine: string, ids: string[], full: boolean): Promise<RunResult> {
  const outcomes = new Map<string, Outcome>();
  const sanitizer = new Map<string, Record<string, number>>();
  let build = "";
  let rest = [...ids];
  while (rest.length) {
    const { done, current, status, b, stderr } = await new Promise<{ done: string[]; current: string | null; status: Status | null; b: string; stderr: string }>((resolve) => {
      const p = spawn(process.execPath, ["--import", "tsx", join(HERE, "run.ts"), "--child", engine, "--fixtures", rest.join(","), "--sweeps", full ? "full" : "gate"], {
        cwd: ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const done: string[] = [];
      let current: string | null = null;
      let timer: NodeJS.Timeout | null = null;
      let killedFor: Status | null = null;
      let buf = "";
      let b = "";
      let stderr = "";
      const arm = (id: string) => {
        if (timer) clearTimeout(timer);
        const f = FIXTURES.find((x) => x.id === id)!;
        timer = setTimeout(() => {
          killedFor = "hang";
          p.kill("SIGKILL");
        }, (f.timeoutMs ?? 120_000) * SLOWDOWN(engine));
      };
      let errLine = "";
      p.stdout.on("data", (d) => {
        buf += d;
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.startsWith("{")) continue;
          let msg: any;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.build) b = msg.build;
          if (msg.start) {
            current = msg.start;
            arm(msg.start);
          }
          if (msg.outcome) {
            outcomes.set(msg.outcome.fixture, msg.outcome);
            done.push(msg.outcome.fixture);
            current = null;
          }
        }
      });
      p.stderr.on("data", (d) => {
        stderr = (stderr + d).slice(-2000);
        // A report is charged to the fixture running when it arrives (the child writes it before its outcome line).
        errLine += d;
        let nl;
        while ((nl = errLine.indexOf("\n")) >= 0) {
          const site = sanitizerSite(errLine.slice(0, nl));
          errLine = errLine.slice(nl + 1);
          if (!site) continue;
          const key = current ?? "(between fixtures)";
          const sites = sanitizer.get(key) ?? {};
          sites[site] = (sites[site] ?? 0) + 1;
          sanitizer.set(key, sites);
        }
      });
      // Resolve on exit, which also ends every wait on the child's streams.
      p.on("exit", (code, signal) => {
        if (timer) clearTimeout(timer);
        const status = current ? (killedFor ?? "crash") : null;
        if (current && status === "crash") process.stderr.write(`  [${engine}] ${current} crashed (${code ?? signal}): ${stderr.slice(-300)}\n`);
        resolve({ done, current, status, b, stderr });
      });
    });
    if (b) build = b;
    rest = rest.filter((id) => !done.includes(id));
    if (current && status) {
      outcomes.set(current, { fixture: current, engine, status, checks: [], values: {}, digest: status, ms: 0 });
      rest = rest.filter((id) => id !== current);
    } else if (rest.length && done.length === 0) {
      // Nothing ran and nothing hung: the process could not start. Record it once and stop.
      process.stderr.write(`  [${engine}] did not start: ${stderr.slice(-600)}\n`);
      for (const id of rest) outcomes.set(id, { fixture: id, engine, status: "crash", checks: [{ name: "the engine starts", ok: false }], values: {}, digest: "crash", ms: 0 });
      break;
    }
  }
  return { build, outcomes, sanitizer };
}

/** A seeded shuffle, so run k's order is the same every time. */
function shuffled<T>(xs: T[], seed: number): T[] {
  const out = [...xs];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function pool<T>(jobs: (() => Promise<T>)[], size: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
      }
    }),
  );
  return out;
}

interface FixtureResult {
  status: Status;
  refusal?: Outcome["refusal"];
  values: Outcome["values"];
  failing: { name: string; detail?: string; lie?: boolean }[];
  digests: Record<string, number>;
  statuses: Record<string, number>;
  ms: number;
  /** Sanitizer reports over every process, by source location (sanitizer builds only). */
  sanitizer?: Record<string, number>;
}

async function parent() {
  const t0 = Date.now();
  const gate = flag("--gate");
  const runs = Number(arg("--runs") ?? 5);
  const full = arg("--sweeps") === "full";
  const parallel = Number(arg("--parallel") ?? 4);
  const ids = arg("--fixtures")?.split(",") ?? FIXTURES.map((f) => f.id);
  const requested = arg("--engines")?.split(",") ?? Object.keys(ENGINES).filter((e) => !e.endsWith("-asan"));
  const engines = requested.filter((e) => {
    if (!ENGINES[e]) throw new Error(`no engine ${e}; there are ${Object.keys(ENGINES).join(", ")}`);
    if (!ENGINES[e].available()) process.stderr.write(`  ${e}: not built (node packages/kernels/smlib-fork/build.mjs wasm${e.endsWith("upstream") ? " --upstream" : ""}); left out\n`);
    return ENGINES[e].available();
  });

  const jobs = engines.flatMap((e) =>
    Array.from({ length: runs }, (_, k) => async () => ({ e, k, r: await runOnce(e, k === 0 ? ids : shuffled(ids, k), full) })),
  );
  const all = await pool(jobs, parallel);

  const results: Record<string, { build: string; fixtures: Record<string, FixtureResult> }> = {};
  for (const e of engines) {
    const mine = all.filter((x) => x.e === e).sort((a, b) => a.k - b.k);
    const fixtures: Record<string, FixtureResult> = {};
    for (const id of ids) {
      const outs = mine.map((x) => x.r.outcomes.get(id)).filter((o): o is Outcome => !!o);
      const first = outs[0];
      const digests: Record<string, number> = {};
      const statuses: Record<string, number> = {};
      for (const o of outs) {
        digests[o.digest] = (digests[o.digest] ?? 0) + 1;
        statuses[o.status] = (statuses[o.status] ?? 0) + 1;
      }
      let status = first?.status ?? "crash";
      const failing: FixtureResult["failing"] = (first?.checks ?? []).filter((c) => !c.ok);
      // Determinism, for every fixture: N fresh processes, one result.
      if (Object.keys(digests).length > 1 && status !== "lie") {
        failing.push({ name: `one result in ${outs.length} fresh processes`, detail: JSON.stringify(statuses) + " " + JSON.stringify(digests) });
        status = "fail";
      }
      const reports: Record<string, number> = {};
      for (const x of mine) for (const [site, n] of Object.entries(x.r.sanitizer.get(id) ?? {})) reports[site] = (reports[site] ?? 0) + n;
      fixtures[id] = {
        status, refusal: first?.refusal, values: first?.values ?? {}, failing, digests, statuses, ms: first?.ms ?? 0,
        ...(Object.keys(reports).length ? { sanitizer: reports } : {}),
      };
    }
    results[e] = { build: mine.find((x) => x.r.build)?.r.build ?? "", fixtures };
  }

  // The differential: every volume recorded under the same key by two engines.
  const differential: Record<string, { key: string; values: Record<string, number>; rel: number }[]> = {};
  for (const id of ids) {
    const keys = new Set(engines.flatMap((e) => Object.keys(results[e].fixtures[id].values).filter((k) => k.endsWith(".volume"))));
    for (const key of keys) {
      const values = Object.fromEntries(
        engines.flatMap((e) => {
          const v = results[e].fixtures[id].values[key];
          return typeof v === "number" ? [[e, v]] : [];
        }),
      ) as Record<string, number>;
      const vs = Object.values(values);
      if (vs.length < 2) continue;
      const rel = (Math.max(...vs) - Math.min(...vs)) / Math.max(...vs.map(Math.abs));
      if (rel > 1e-6) (differential[id] ??= []).push({ key, values, rel });
    }
  }

  const outDir = join(ROOT, "results");
  mkdirSync(outDir, { recursive: true });
  const date = new Date().toISOString();
  for (const e of engines)
    writeFileSync(join(outDir, `${e}.json`), JSON.stringify({ engine: e, build: results[e].build, date, runs, sweeps: full ? "full" : "gate", fixtures: results[e].fixtures }, null, 1));
  writeFileSync(join(outDir, "differential.json"), JSON.stringify({ date, engines, differential }, null, 1));

  // The table.
  const cell = (r: FixtureResult) => {
    const n = Object.keys(r.digests).length;
    const tag = r.status === "refuse" && r.refusal ? `refuse(${r.refusal.code})` : r.status;
    return runs > 1 && n > 1 ? `${tag} [${n} results]` : tag;
  };
  console.log(`\n${"fixture".padEnd(8)}${engines.map((e) => e.padEnd(28)).join("")}title`);
  for (const id of ids) {
    const f = FIXTURES.find((x) => x.id === id)!;
    console.log(`${id.padEnd(8)}${engines.map((e) => cell(results[e].fixtures[id]).padEnd(28)).join("")}${f.title}${differential[id] ? "  (kernels differ)" : ""}`);
  }
  const count = (e: string, s: Status) => ids.filter((id) => results[e].fixtures[id].status === s).length;
  console.log("");
  for (const e of engines)
    console.log(`${e}: ${(["pass", "fail", "refuse", "lie", "unsupported", "crash", "hang"] as Status[]).map((s) => `${count(e, s)} ${s}`).join(", ")}   ${results[e].build}`);
  for (const e of engines.filter((x) => x.endsWith("-asan"))) {
    const sites: Record<string, number> = {};
    for (const x of all.filter((y) => y.e === e))
      for (const per of x.r.sanitizer.values()) for (const [site, n] of Object.entries(per)) sites[site] = (sites[site] ?? 0) + n;
    const total = Object.values(sites).reduce((a, b) => a + b, 0);
    console.log(`${e}: ${total} sanitizer report${total === 1 ? "" : "s"}${total ? ":" : ""}`);
    for (const [site, n] of Object.entries(sites).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(5)}  ${site}`);
  }
  console.log(`${runs} fresh process${runs > 1 ? "es" : ""} per engine; ${((Date.now() - t0) / 1000).toFixed(0)} s; manifests in ${outDir}`);

  const baselinePath = join(ROOT, "baseline.json");
  if (flag("--write-baseline")) {
    const baseline = Object.fromEntries(ids.map((id) => [id, results.occt?.fixtures[id]?.status]));
    writeFileSync(baselinePath, JSON.stringify({ engine: results.occt?.build, occt: baseline }, null, 1) + "\n");
    console.log(`baseline written: ${baselinePath}`);
  }
  if (gate) {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")).occt as Record<string, Status>;
    const regressions = ids.filter((id) => baseline[id] === "pass" && results.occt?.fixtures[id]?.status !== "pass");
    // A lie OCCT already tells is a known defect of the kernel (in baseline.json); a lie it did not tell before blocks.
    const lies = ids.filter((id) => results.occt?.fixtures[id]?.status === "lie" && baseline[id] !== "lie");
    for (const id of regressions) console.error(`GATE: occt ${id} passed in baseline.json and is now ${results.occt.fixtures[id].status}`);
    for (const id of lies) console.error(`GATE: occt lies on ${id}, which baseline.json does not record`);
    if (regressions.length || lies.length) process.exitCode = 1;
  }
}

if (arg("--child")) await child();
else await parent();

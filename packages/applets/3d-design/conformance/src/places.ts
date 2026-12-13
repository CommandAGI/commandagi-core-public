// THE PLACES AGREE: one document's checks, run at two places of the 3D kernel, give one verdict
// (docs/geometry-conformance.md § the places agree). The fixtures hold each kernel to the same geometry; this holds
// each place that runs the one kernel (this computer's service, the platform's cloud) to the same verdict on a real
// document. A check that defaults to `local,cloud` must not give another verdict depending on where it ran.
//
//   npx tsx src/places.ts <file.3d.tsx> [--places local,cloud] [--folder DIR] [--json]
//
// Each place runs `commandagi check <file> --json` with COMMANDAGI_THREED set to that place alone, so no place falls
// over to another. The verdict is each check's status and its standing findings counted by severity and rule; timings
// and messages are not compared. Exit 0 when the verdicts are one, 1 when they differ (each difference named, with the
// build each place ran: two builds explain a difference, one build does not), 2 when a place could not run the check.
import { execFile } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const CLI = join(REPO, "packages/runtime/local-host/cli.mjs");

interface Finding { check?: string; rule?: string; kind?: string; severity?: string; suppressedBy?: unknown; permittedBy?: unknown; accepted?: unknown }
interface Report { file?: string; error?: unknown; checks?: { id: string; kind?: string; status?: string }[]; findings?: Finding[]; ran?: { place?: string; build?: string | null; mixed?: string } }

/** One check's verdict: its status, and its standing findings counted by "<severity> <rule>". */
export interface CheckVerdict { status: string; findings: Record<string, number> }
export type Verdict = { error: string } | { checks: Record<string, CheckVerdict> };

/** A report's verdict: what a person acts on, and nothing that varies from run to run (times, messages, order). */
export function verdictOf(report: Report): Verdict {
  if (report.error) return { error: typeof report.error === "string" ? report.error : JSON.stringify(report.error) };
  const checks: Record<string, CheckVerdict> = {};
  for (const c of report.checks ?? []) checks[c.id] = { status: c.status ?? "unknown", findings: {} };
  for (const f of report.findings ?? []) {
    if (f.suppressedBy || f.permittedBy || f.accepted) continue;
    const at = checks[f.check ?? ""] ?? (checks[f.check ?? ""] = { status: "unknown", findings: {} });
    const key = `${f.severity ?? "error"} ${f.rule ?? f.kind ?? "finding"}`;
    at.findings[key] = (at.findings[key] ?? 0) + 1;
  }
  return { checks };
}

/** The differences between two places' verdicts, one line each; empty when they are one verdict. */
export function compareVerdicts(a: { place: string; verdict: Verdict }, b: { place: string; verdict: Verdict }): string[] {
  const out: string[] = [];
  if ("error" in a.verdict || "error" in b.verdict) {
    const said = (v: Verdict) => ("error" in v ? `refused (${v.error})` : "checked");
    if (said(a.verdict) !== said(b.verdict) || JSON.stringify(a.verdict) !== JSON.stringify(b.verdict))
      out.push(`the document: ${said(a.verdict)} at ${a.place}, ${said(b.verdict)} at ${b.place}`);
    return out;
  }
  const ca = a.verdict.checks, cb = b.verdict.checks;
  for (const id of [...new Set([...Object.keys(ca), ...Object.keys(cb)])].sort()) {
    const x = ca[id], y = cb[id];
    if (!x || !y) {
      out.push(`${id}: ${x ? "run" : "not run"} at ${a.place}, ${y ? "run" : "not run"} at ${b.place}`);
      continue;
    }
    if (x.status !== y.status) out.push(`${id}: ${x.status} at ${a.place}, ${y.status} at ${b.place}`);
    for (const key of [...new Set([...Object.keys(x.findings), ...Object.keys(y.findings)])].sort())
      if ((x.findings[key] ?? 0) !== (y.findings[key] ?? 0))
        out.push(`${id}: ${key}: ${x.findings[key] ?? 0} at ${a.place}, ${y.findings[key] ?? 0} at ${b.place}`);
  }
  return out;
}

/** The check of `file` at one place alone → its report (a report with `error` when the place could not run it). */
export function checkAt(file: string, place: string, { folder, env = process.env }: { folder?: string; env?: NodeJS.ProcessEnv } = {}): Promise<Report> {
  return new Promise((done) => {
    execFile(process.execPath, [CLI, "check", file, "--json", ...(folder ? ["--folder", folder] : [])], { env: { ...env, COMMANDAGI_THREED: place }, maxBuffer: 1 << 28, timeout: 3_600_000 }, (err, stdout, stderr) => {
      try {
        done(JSON.parse(stdout) as Report);
      } catch {
        done({ file, error: `${place}: the check printed no report${err ? ` (${err.message.split("\n")[0]})` : ""}: ${String(stderr).trim().split("\n").slice(-3).join(" ")}` });
      }
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const file = args.find((a, i) => !a.startsWith("--") && !["--places", "--folder"].includes(args[i - 1] ?? ""));
  const places = (opt("--places") ?? "local,cloud").split(",").map((p) => p.trim()).filter(Boolean);
  if (!file || places.length !== 2) {
    console.error("usage: tsx src/places.ts <file.3d.tsx> [--places local,cloud] [--folder DIR] [--json]");
    process.exit(2);
  }
  const reports = await Promise.all(places.map((p) => checkAt(resolve(file), p, { folder: opt("--folder") })));
  const ran = reports.map((r, i) => ({ place: places[i]!, build: r.ran?.build ?? null, ranAt: r.ran?.place ?? null, verdict: verdictOf(r) }));
  const unrun = ran.filter((r) => "error" in r.verdict && !r.build);
  const differences = unrun.length ? [] : compareVerdicts(ran[0]!, ran[1]!);
  const sameBuild = !!ran[0]!.build && ran[0]!.build === ran[1]!.build;
  const result = {
    file,
    places: ran.map(({ place, build, ranAt }) => ({ place, build, ...(ranAt && ranAt !== place ? { ranAt } : {}) })),
    agree: !unrun.length && !differences.length,
    differences,
    ...(unrun.length ? { unrun: unrun.map((r) => `${r.place}: ${(r.verdict as { error: string }).error}`) } : {}),
    ...(differences.length ? { why: sameBuild ? "one build gave two verdicts: the kernel is not deterministic on this document" : "the places run different builds: release the 3D service (docs/deploy.md § the build a place runs)" } : {}),
  };
  if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`${file}: ${result.places.map((p) => `${p.place} ${p.build ?? "(no build named)"}`).join(", ")}: ${unrun.length ? "not compared" : result.agree ? "one verdict" : `${differences.length} difference(s)`}`);
    for (const l of [...(result.unrun ?? []), ...differences]) console.log(`  ${l}`);
    if (result.why) console.log(`  ${result.why}`);
  }
  process.exitCode = unrun.length ? 2 : result.agree ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

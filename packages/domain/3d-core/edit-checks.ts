/**
 * THE CHECKS AFTER AN EDIT (docs/engineering.md § checks after each edit): what `threed_check`, `threed_interference`
 * and `threed_dfm` say of a 3D document, kept as one small record, and what got worse between two such records. The
 * harness of an agent that edits a `.3d.tsx` runs the three after each edit and hands the model this result; the
 * model does not have to remember to ask. Pure: the kernel's answers come in as data.
 *
 * A regression is one of:
 *   spec          a size the document tolerates (a `stackup`, a `fit`, a `tolerances` check) that held and no longer does
 *   check         any other declared check that passed and now fails, or an error finding that was not standing before
 *   interference  a pair of bodies that did not share volume and now do
 *   dfm           a manufacturability finding that did not fail and now does (print or mill)
 *
 * A thing that was already wrong before the edit is not a regression: it is listed as `standing`, so the model sees
 * what it did not cause and does not blame its edit for it.
 */

/** The kinds of check that judge a size against the tolerance the document gives it. */
const SPEC_KINDS = new Set(["stackup", "fit", "tolerances"]);

export interface CheckReportLike {
  checks?: { id: string; kind: string; status: string; reason?: string; findings?: number }[];
  findings?: { check: string; kind?: string; rule: string; severity: string; message: string; body?: { id: string }; other?: { id: string }; world?: number[] }[];
}
export interface InterferenceReportLike {
  clashes?: { a: { id: string; name?: string }; b: { id: string; name?: string }; volume: number }[];
}
export interface DfmReportLike {
  process?: string;
  verdict?: string;
  findings?: { check: string; status: string; message?: string; where?: { body?: string; at?: number[] }[] }[];
}

/** What the three tools said, or why one did not run. */
export interface EditChecks {
  check: CheckReportLike | { error: string };
  interference: InterferenceReportLike | { error: string };
  dfm: DfmReportLike | { error: string } | { skipped: string };
}

export type RegressionKind = "spec" | "check" | "interference" | "dfm";
export interface Regression {
  kind: RegressionKind;
  /** The check, the pair of bodies or the DFM check that got worse: how the model finds it again. */
  id: string;
  message: string;
}

/** The result handed to the model after an edit. */
export interface AfterEdit {
  /** Whether any regression was found against the version before the edit. */
  regressed: boolean;
  regressions: Regression[];
  /** Problems the version before the edit had too: not caused by this edit. */
  standing: string[];
  /** A tool that did not run, and why: never read as a pass. */
  notRun: { tool: string; reason: string }[];
}

const failedNote = (x: object): x is { error: string } => "error" in x;
const skippedNote = (x: object): x is { skipped: string } => "skipped" in x;

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const pairKey = (a: string, b: string) => [a, b].sort().join(" × ");

/** The standing problems of a check report, each with a stable key. */
function checkProblems(report: CheckReportLike): Map<string, { kind: RegressionKind; message: string }> {
  const out = new Map<string, { kind: RegressionKind; message: string }>();
  const kindOf = new Map((report.checks ?? []).map((c) => [c.id, c.kind]));
  const withFindings = new Set<string>();
  for (const f of report.findings ?? []) {
    const kindName = f.kind ?? kindOf.get(f.check) ?? "";
    // The interference check's clashes are `threed_interference`'s answer; they are not counted twice.
    if (f.severity !== "error" || kindName === "interference") continue;
    withFindings.add(f.check);
    const at = f.world ? f.world.map(r3).join(",") : "";
    out.set(`finding:${f.check}:${f.rule}:${f.body?.id ?? ""}:${f.other?.id ?? ""}:${at}`, { kind: SPEC_KINDS.has(kindName) ? "spec" : "check", message: `${f.check}: ${f.message}` });
  }
  // A check that fails with no finding of its own (a skipped or failed run) still stands as a problem.
  for (const c of report.checks ?? [])
    if (c.status === "failed" && c.kind !== "interference" && !withFindings.has(c.id)) out.set(`check:${c.id}`, { kind: SPEC_KINDS.has(c.kind) ? "spec" : "check", message: `check ${c.id} (${c.kind}) fails` });
  return out;
}

function clashes(report: InterferenceReportLike): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of report.clashes ?? []) out.set(pairKey(c.a.id, c.b.id), `${c.a.name ?? c.a.id} and ${c.b.name ?? c.b.id} share ${r3(c.volume)} mm³`);
  return out;
}

function dfmFails(report: DfmReportLike): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of report.findings ?? []) {
    if (f.status !== "fail") continue;
    const places = f.where?.length ? f.where : [{}];
    for (const w of places) out.set(`${f.check}:${w.body ?? ""}:${(w.at ?? []).map(r3).join(",")}`, f.message ?? f.check);
  }
  return out;
}

/** The map of a tool's problems, or null when the tool gave none to compare (it did not run). */
function problemsOf(c: EditChecks) {
  return {
    check: failedNote(c.check) ? null : checkProblems(c.check),
    interference: failedNote(c.interference) ? null : clashes(c.interference),
    dfm: failedNote(c.dfm) || skippedNote(c.dfm) ? null : dfmFails(c.dfm),
  };
}

/**
 * What got worse between the version before an edit (`before`, null when it could not be checked) and the version
 * after it. A tool that did not run on the new version is named in `notRun`; it never reads as a pass. With no
 * `before`, every problem of the new version is reported as a regression: nothing is known to excuse it.
 */
export function afterEdit(before: EditChecks | null, after: EditChecks): AfterEdit {
  const notRun: AfterEdit["notRun"] = [];
  if (failedNote(after.check)) notRun.push({ tool: "threed_check", reason: after.check.error });
  if (failedNote(after.interference)) notRun.push({ tool: "threed_interference", reason: after.interference.error });
  if (failedNote(after.dfm)) notRun.push({ tool: "threed_dfm", reason: after.dfm.error });
  else if (skippedNote(after.dfm)) notRun.push({ tool: "threed_dfm", reason: after.dfm.skipped });

  const now = problemsOf(after);
  const was = before ? problemsOf(before) : { check: new Map(), interference: new Map(), dfm: new Map() };
  const regressions: Regression[] = [];
  const standing: string[] = [];

  for (const [key, p] of now.check ?? []) {
    if (was.check?.has(key)) standing.push(p.message);
    else regressions.push({ kind: p.kind, id: key.split(":")[1]!, message: p.message });
  }
  for (const [key, message] of now.interference ?? []) {
    if (was.interference?.has(key)) standing.push(`interference: ${message}`);
    else regressions.push({ kind: "interference", id: key, message: `new interference: ${message}` });
  }
  for (const [key, message] of now.dfm ?? []) {
    if (was.dfm?.has(key)) standing.push(`dfm: ${message}`);
    else regressions.push({ kind: "dfm", id: key.split(":")[0]!, message: `new manufacturability failure: ${message}` });
  }
  return { regressed: regressions.length > 0, regressions, standing, notRun };
}

/** The sentence that opens the result: the model reads this first. */
export function afterEditHeadline(r: AfterEdit): string {
  if (r.regressed) {
    const kinds = [...new Set(r.regressions.map((x) => x.kind))].join(", ");
    return `REGRESSION after this edit (${kinds}): ${r.regressions.length} thing(s) got worse than the version before. Fix the edit or say why it is right.`;
  }
  return r.notRun.length ? "No regression found by the tools that ran; some did not run (see notRun)." : "No regression: the spec, interference and manufacturability checks are no worse than before this edit.";
}

/**
 * The manufacturability arguments a document's own declared check gives `threed_dfm`: `printability` is `print` and
 * `mill` is `mill`, each with the device the check names. A document that declares neither has no process to judge
 * by, and the result says so; this never invents a machine.
 */
export function dfmArgsOf(checks: readonly { kind: string; options?: Record<string, unknown> }[] | undefined): Record<string, unknown> | null {
  const c = (checks ?? []).find((x) => (x.kind === "printability" || x.kind === "mill") && typeof x.options?.device === "string");
  if (!c) return null;
  const o = c.options ?? {};
  return {
    process: c.kind === "mill" ? "mill" : "print",
    device: o.device,
    ...(Array.isArray(o.tools) ? { tools: o.tools } : {}),
    ...(Array.isArray(o.setups) ? { setups: o.setups } : {}),
    ...(o.limits && typeof o.limits === "object" ? { limits: o.limits } : {}),
  };
}

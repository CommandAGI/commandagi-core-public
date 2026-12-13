"use client";
import { useEffect, useState } from "react";
import type { Finding } from "@commandagi/3d-core/design-checks";
import type { DesignCheck } from "@commandagi/3d-core/check-elements";
import { LiveSchemaForm, type JsonSchema } from "@commandagi/appkit-ui/operations";
import { THREED_SCHEMA } from "commandagi/src/design/threed-schema";
import { AddIcon, IconButton, Icons } from "@commandagi/ui";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import { CHECK_KINDS, CHECK_LIMITS_LABELS, CHECK_OPTIONS_LABELS, OPTIONS_SCHEMA, kindSchema } from "../../panel-forms";
import { declaresChecks } from "./useDesignChecks";

const fmt = (v: readonly number[] | undefined) => (v ? `(${v.map((n) => Number(n.toFixed(2))).join(", ")})` : "");

/** Half the side of the box an accept from this panel covers round its finding, in the body's own frame. @unit mm */
const ACCEPT_HALF = 1;

/**
 * THE CHECKS THE DESIGN DECLARES, edited here: each `<check>` with its kind's limits, its severity and the bodies it
 * reads, and Remove; a kind added from the list is one new `<check>` with that kind's defaults (the checks function's).
 */
function DeclaredChecks() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.checksPanel");
  const doc = useStore((s) => s.doc);
  const commitDoc = useStore((s) => s.commitDoc);
  const [kind, setKind] = useState("clearance");
  const checks = doc.checks ?? [];
  const set = (id: string, next: DesignCheck | null) =>
    commitDoc({ ...doc, checks: checks.flatMap((c) => (c.id !== id ? [c] : next ? [next] : [])) }, next ? `check:${id}` : "remove a check");
  const add = () => {
    const used = new Set(checks.map((c) => c.id));
    let id = kind;
    for (let n = 2; used.has(id); n++) id = `${kind}${n}`;
    commitDoc({ ...doc, checks: [...checks, { id, kind, ...(kind === "clearance" ? { min: 1 } : {}) }] }, "add a check");
  };
  return (
    <div className="threed-eng" data-declared-checks="">
      {checks.map((c) => {
        const spec = CHECK_KINDS[c.kind];
        return (
          <div key={c.id} className="declared-check" data-declared-check={c.id}>
            <div className="declared-check-head">
              <strong>{c.id}</strong> {spec ? t(`kinds.${c.kind}`) : c.kind}
              <IconButton size="xs" aria-label={t("removeCheck", { id: c.id })} title={t("removeCheck", { id: c.id })} onClick={() => set(c.id, null)}>
                <Icons.Trash className="h-4 w-4" />
              </IconButton>
            </div>
            {spec && (
              <LiveSchemaForm
                key={`${c.id}:${c.kind}`}
                schema={kindSchema(c.kind)}
                value={c as unknown as Record<string, unknown>}
                onCommit={(patch) => {
                  const next = { ...c, ...patch } as Record<string, unknown>;
                  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
                  set(c.id, next as unknown as DesignCheck);
                }}
                labels={CHECK_LIMITS_LABELS}
              />
            )}
            {spec?.options && (
              <LiveSchemaForm
                key={`${c.id}:options`}
                schema={{ ...OPTIONS_SCHEMA, properties: Object.fromEntries(spec.options.map((o) => [o, OPTIONS_SCHEMA.properties![o]!])) }}
                value={(c.options ?? {}) as Record<string, unknown>}
                onCommit={(patch) => {
                  const options = { ...(c.options ?? {}), ...patch } as Record<string, unknown>;
                  for (const k of Object.keys(options)) if (options[k] === undefined) delete options[k];
                  set(c.id, { ...c, ...(Object.keys(options).length ? { options } : { options: undefined }) });
                }}
                labels={CHECK_OPTIONS_LABELS}
              />
            )}
          </div>
        );
      })}
      <div className="threed-eng-row">
        <select aria-label={t("kind")} value={kind} onChange={(e) => setKind(e.target.value)}>
          {Object.keys(CHECK_KINDS).map((k) => (
            <option key={k} value={k}>
              {t(`kinds.${k}`)}
            </option>
          ))}
        </select>
        <IconButton size="xs" aria-label={t("addDeclaredCheck")} title={t("addDeclaredCheck")} onClick={add}>
          <AddIcon glyph={Icons.Check} />
        </IconButton>
      </div>
    </div>
  );
}

/**
 * THE CHECKS TAB: what the document's declared checks found on its last build (`useDesignChecks` runs them after each
 * edit). Each check with its status (a check that could not run says why), each finding with its body, part number
 * and where it is, in model coordinates and in the body's own frame. A finding an `<accept>` or a `<permitted>`
 * covers is listed with it. Accepting a finding here writes one `<accept>` into the code, round where it is, with the
 * reason the person gives; the SDK refuses one with no reason, so the button needs one.
 */
export function ChecksPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.checksPanel");
  const doc = useStore((s) => s.doc);
  const checks = useStore((s) => s.checks);
  const commitDoc = useStore((s) => s.commitDoc);
  const focus = useStore((s) => s.checkFocus);
  const setFocus = useStore((s) => s.setCheckFocus);
  const [accepting, setAccepting] = useState<{ index: number; reason: string } | null>(null);
  // A pointer that leaves with the tab leaves nothing hovered.
  useEffect(() => () => setFocus({ hovered: null }), [setFocus]);

  if (!declaresChecks(doc))
    return (
      <Section
        id="checks"
        title={t("title")}
        actions={
          <button
            type="button"
            aria-label={t("addInterference")}
            title={t("addInterference")}
            onClick={() => commitDoc({ ...doc, checks: [{ id: "interference", kind: "interference" }] }, "add a check")}
          >
            <AddIcon glyph={Icons.Interference} />
          </button>
        }
      >
        <div className="hintline">{t("declaredNone")}</div>
        <DeclaredChecks />
        <AddToleranceCheck />
      </Section>
    );

  const report = checks.doc === doc ? checks.report : null;
  const accept = (f: Finding, reason: string) => {
    if (!f.body) return;
    const used = new Set((doc.accepted ?? []).map((a) => a.id));
    let n = 1;
    while (used.has(`${f.check}-${n}`)) n++;
    // A finding with a place is accepted in a small box round it; one with none (a logistics finding) by its rule.
    const where = f.local
      ? {
          region: {
            min: f.local.map((c) => Number((c - ACCEPT_HALF).toFixed(4))) as [number, number, number],
            max: f.local.map((c) => Number((c + ACCEPT_HALF).toFixed(4))) as [number, number, number],
          },
        }
      : { rule: f.rule };
    commitDoc({ ...doc, accepted: [...(doc.accepted ?? []), { id: `${f.check}-${n}`, check: f.check, body: f.local ? f.body.name : f.body.id, ...where, reason }] }, "accept a finding");
    setAccepting(null);
  };

  return (
    <Section id="checks" title={t("title")}>
      <DeclaredChecks />
      {checks.running && <div className="hintline">{t("running")}</div>}
      {checks.error && checks.doc === doc && (
        <div className="hintline" role="alert">
          {t("notRun", { reason: checks.error })}
        </div>
      )}
      {report && (
        <>
          <div className="hintline" role="status">
            {t("summary", { errors: report.errors, warnings: report.warnings, accepted: report.suppressed })}
          </div>
          {report.logistics && (
            // The roll-up of the logistics checks (docs/formats.md § logistics): cost at each quantity, the critical path.
            <div className="hintline" data-testid="checks-rollup">
              {report.logistics.quantities.map((q) => (
                <div key={q.quantity}>
                  {t("rollupCost", { quantity: q.quantity, total: q.currency ? `${q.total} ${q.currency}` : Object.entries(q.byCurrency ?? {}).map(([c, v]) => `${v} ${c}`).join(" + ") })}
                  {q.unpriced.length ? ` · ${t("rollupUnpriced", { count: q.unpriced.length })}` : ""}
                </div>
              ))}
              <div>
                {report.logistics.criticalPath.leadTimeDays === null
                  ? t("rollupLeadUnknown")
                  : t("rollupLead", { days: report.logistics.criticalPath.leadTimeDays, line: report.logistics.lines.find((l) => l.id === report.logistics!.criticalPath.line)?.name ?? report.logistics.criticalPath.line ?? "" })}
              </div>
              {report.logistics.pending?.length ? <div>{t("rollupPending", { count: report.logistics.pending.length })}</div> : null}
            </div>
          )}
          <ul className="checks-list">
            {report.checks.map((c) => (
              <li key={c.id} title={c.limits.join("\n")} data-check={c.id}>
                <strong>{c.id}</strong> {c.kind} — {t(`status.${c.status}`)}
                {c.reason ? `: ${c.reason}` : ""}
                {c.data && <CheckData kind={c.kind} data={c.data} />}
              </li>
            ))}
            {report.accepts
              .filter((a) => a.status === "refused")
              .map((a) => (
                <li key={`accept-${a.id}`} role="alert">
                  {t("acceptRefused", { id: a.id, reason: a.reason ?? "" })}
                </li>
              ))}
          </ul>
          <ul className="checks-findings">
            {report.findings.map((f, i) => (
              <li
                key={i}
                className={`checks-finding is-${f.suppressedBy || f.permittedBy ? "covered" : f.severity}${focus.selected === i ? " is-selected" : ""}`}
                data-finding={i}
                onMouseEnter={() => setFocus({ hovered: i })}
                onMouseLeave={() => setFocus({ hovered: null })}
              >
                <div>
                  [{t(`severity.${f.coveredSeverity ?? f.severity}`)}] {f.check} · {f.rule}
                  {f.suppressedBy ? ` — ${t("acceptedBy", { id: f.suppressedBy })}` : ""}
                  {f.permittedBy ? ` — ${t("permittedBy", { id: f.permittedBy })}` : ""}
                </div>
                {/* The viewport draws the finding hovered here, and keeps the one shown drawn (Viewport setFindingMarks). */}
                <button
                  type="button"
                  className="btn sm"
                  aria-pressed={focus.selected === i}
                  onClick={() => setFocus({ selected: focus.selected === i ? null : i })}
                  onFocus={() => setFocus({ hovered: i })}
                  onBlur={() => setFocus({ hovered: null })}
                >
                  {focus.selected === i ? t("hide") : t("show")}
                </button>
                <div className="muted">{f.message}</div>
                {f.body && (
                  <div className="muted">
                    {f.body.name}
                    {f.body.partNumber ? ` (${f.body.partNumber})` : ""}
                    {f.local ? ` ${t("at", { world: fmt(f.world), local: fmt(f.local) })}` : ""}
                  </div>
                )}
                {!f.suppressedBy && !f.permittedBy && f.body && f.kind !== "accept" &&
                  (accepting?.index === i ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (accepting.reason.trim()) accept(f, accepting.reason.trim());
                      }}
                    >
                      <input
                        aria-label={t("reason")}
                        placeholder={t("reason")}
                        value={accepting.reason}
                        onChange={(e) => setAccepting({ index: i, reason: e.target.value })}
                        autoFocus
                      />
                      <button type="submit" className="btn sm" disabled={!accepting.reason.trim()}>
                        {t("acceptConfirm")}
                      </button>
                      <button type="button" className="btn sm" onClick={() => setAccepting(null)}>
                        {t("cancel")}
                      </button>
                    </form>
                  ) : (
                    <button type="button" className="btn sm" onClick={() => setAccepting({ index: i, reason: "" })}>
                      {t("accept")}
                    </button>
                  ))}
              </li>
            ))}
          </ul>
          {report.findings.length === 0 && <div className="hintline">{t("passed")}</div>}
        </>
      )}
      <AddToleranceCheck />
    </Section>
  );
}

const mmText = (n: unknown) => (typeof n === "number" ? `${Number(n.toFixed(4))}` : "?");

/**
 * What a tolerance check computed, passed or not (`CheckOutcome.data`): a fit's kind and its clearances; a
 * stack-up's closing dimension by each method and its contributors with their sensitivity and share.
 */
function CheckData({ kind, data }: { kind: string; data: Record<string, unknown> }) {
  const t = useTranslations("editors.3d-design.checksPanel");
  if (kind === "fit") {
    const d = data as { fit?: string; kind: string; intent: string | null; minClearance: number; maxClearance: number };
    return (
      <div className="muted check-data">
        {t("fitResult", { fit: d.fit ?? "", kind: d.kind, min: mmText(d.minClearance), max: mmText(d.maxClearance), intent: d.intent ?? "" })}
      </div>
    );
  }
  if (kind === "stackup") {
    const d = data as {
      nominal: number; method: string; worstCase: { min: number; max: number }; rss: { min: number; max: number };
      monteCarlo?: { min: number; max: number; samples: number; outside: number | null };
      contributors: { ref: string; sensitivity: number; nominal: number; upper: number; lower: number; class?: string; worstCaseShare: number; rssShare: number }[];
    };
    return (
      <div className="muted check-data">
        <div>{t("stackNominal", { nominal: mmText(d.nominal) })}</div>
        <div>{t("stackWorstCase", { min: mmText(d.worstCase.min), max: mmText(d.worstCase.max) })}</div>
        <div>{t("stackRss", { min: mmText(d.rss.min), max: mmText(d.rss.max) })}</div>
        {d.monteCarlo && <div>{t("stackMonteCarlo", { min: mmText(d.monteCarlo.min), max: mmText(d.monteCarlo.max), samples: d.monteCarlo.samples, outside: d.monteCarlo.outside === null ? "?" : `${Number((d.monteCarlo.outside * 100).toFixed(3))}` })}</div>}
        <table className="check-contributors" style={{ width: "100%", fontSize: 11, borderCollapse: "collapse", tableLayout: "auto" }}>
          <thead>
            <tr>
              <th>{t("contributor")}</th>
              <th>{t("sensitivity")}</th>
              <th>{t("size")}</th>
              <th>{t("worstShare")}</th>
              <th>{t("rssShare")}</th>
            </tr>
          </thead>
          <tbody>
            {d.contributors.map((c) => (
              <tr key={c.ref} data-contributor={c.ref} style={{ whiteSpace: "nowrap" }}>
                <td>{c.ref}</td>
                <td>{c.sensitivity > 0 ? `+${c.sensitivity}` : c.sensitivity}</td>
                <td>{`${mmText(c.nominal)} ${c.class ?? `${c.upper >= 0 ? "+" : ""}${mmText(c.upper)}/${mmText(c.lower)}`}`}</td>
                <td>{`${Number((c.worstCaseShare * 100).toFixed(1))} %`}</td>
                <td>{`${Number((c.rssShare * 100).toFixed(1))} %`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return null;
}

/**
 * ADD A TOLERANCE CHECK: a fit (a hole and a shaft by the sizes the document tolerances, and the fit it intends) or a
 * stack-up (a chain of terms such as `+depth -width`, and the closing dimension's limits), or the check that every
 * tolerance and geometric tolerance frame reads. Each is one `<check>` written into the code.
 */
function AddToleranceCheck() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.checksPanel");
  const doc = useStore((s) => s.doc);
  const commitDoc = useStore((s) => s.commitDoc);
  const [kind, setKind] = useState<"" | "tolerances" | "fit" | "stackup">("");
  const [form, setForm] = useState({ hole: "", shaft: "", intent: "clearance", chain: "", min: "", max: "", method: "worst-case" });
  // The sizes a check may name: toleranced or not (a stack reads an untoleranced size as exact, and says so).
  const sizes = [
    ...(doc.annotations ?? []).filter((a) => a.type === "linearDimension" || a.type === "radialDimension").map((a) => a.id),
    ...Object.keys(doc.parameters ?? {}),
    ...Object.entries(doc.features ?? {}).filter(([, f]) => f.type === "hole").map(([id]) => id),
  ];
  const idFor = (base: string) => {
    const used = new Set((doc.checks ?? []).map((c) => c.id));
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(`${base}${n}`)) n++;
    return `${base}${n}`;
  };
  const num = (v: string) => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const add = () => {
    let check: NonNullable<typeof doc.checks>[number] | null = null;
    if (kind === "tolerances") check = { id: idFor("tolerances"), kind: "tolerances" };
    if (kind === "fit" && form.hole && form.shaft) check = { id: idFor("fit"), kind: "fit", hole: form.hole, shaft: form.shaft, intent: form.intent as "clearance" | "transition" | "interference" };
    if (kind === "stackup") {
      const chain = form.chain.split(/\s+(?=[+-])|\s*,\s*/).map((s) => s.trim()).filter(Boolean);
      const min = num(form.min), max = num(form.max);
      if (chain.length && (min !== undefined || max !== undefined))
        check = { id: idFor("stackup"), kind: "stackup", chain, limit: { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }, method: form.method as "worst-case" | "rss" | "monte-carlo" };
    }
    if (!check) return;
    commitDoc({ ...doc, checks: [...(doc.checks ?? []), check] }, "add a check");
    setKind("");
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="check-add">
      <label>
        {t("addToleranceCheck")}
        <select aria-label={t("addToleranceCheck")} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          <option value="">—</option>
          <option value="tolerances">{t("kinds.tolerances")}</option>
          <option value="fit">{t("kinds.fit")}</option>
          <option value="stackup">{t("kinds.stackup")}</option>
        </select>
      </label>
      {kind === "fit" && (
        <>
          <label>
            {t("hole")}
            <select aria-label={t("hole")} value={form.hole} onChange={set("hole")}>
              <option value="">—</option>
              {sizes.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label>
            {t("shaft")}
            <select aria-label={t("shaft")} value={form.shaft} onChange={set("shaft")}>
              <option value="">—</option>
              {sizes.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label>
            {t("intent")}
            <select aria-label={t("intent")} value={form.intent} onChange={set("intent")}>
              <option value="clearance">{t("intents.clearance")}</option>
              <option value="transition">{t("intents.transition")}</option>
              <option value="interference">{t("intents.interference")}</option>
            </select>
          </label>
        </>
      )}
      {kind === "stackup" && (
        <>
          <label title={t("chainTitle", { sizes: sizes.join(", ") })}>
            {t("chain")}
            <input aria-label={t("chain")} value={form.chain} onChange={set("chain")} placeholder="+a -b" />
          </label>
          <label>
            {t("limitMin")}
            <input aria-label={t("limitMin")} inputMode="decimal" value={form.min} onChange={set("min")} />
          </label>
          <label>
            {t("limitMax")}
            <input aria-label={t("limitMax")} inputMode="decimal" value={form.max} onChange={set("max")} />
          </label>
          <label>
            {t("method")}
            <select aria-label={t("method")} value={form.method} onChange={set("method")}>
              <option value="worst-case">{t("methods.worstCase")}</option>
              <option value="rss">{t("methods.rss")}</option>
              <option value="monte-carlo">{t("methods.monteCarlo")}</option>
            </select>
          </label>
        </>
      )}
      {kind && (
        <div className="threed-actions">
          <IconButton size="xs" aria-label={t("addCheck")} title={t("addCheck")} onClick={add}>
            <AddIcon glyph={Icons.Check} />
          </IconButton>
        </div>
      )}
    </div>
  );
}

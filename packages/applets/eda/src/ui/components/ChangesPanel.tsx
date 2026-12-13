"use client";
import { InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { useEffect, useState } from "react";
import { circuitMarks, type CircuitDiff, type CircuitMarks } from "@commandagi/world/design-diff.js";
import type { DesignDiffAnswer, EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { useTranslations } from "../../messages";

/** What the Changes tab knows: the host's answer for the circuit it was asked on, or why there is none. */
export interface CircuitChanges {
  answer: DesignDiffAnswer | null;
  error: string | null;
  running: boolean;
}

const num = (n: number, d = 2) => Number(n.toFixed(d)).toString();
const signed = (n: number, d = 2) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n).toFixed(d)}`;
const shown = (v: unknown) => (v === undefined || v === null ? "—" : typeof v === "string" ? v : JSON.stringify(v));

/**
 * The circuit's semantic diff against its file's last commit, asked of the file's host while `open` (the Changes tab is
 * showing), and again a moment after each edit (`version` changes when the circuit does): the editor writes the file a
 * moment after an edit, and the host compares the file.
 */
export function useCircuitChanges(designDiff: EditorSurfaceProps["designDiff"], open: boolean, version: unknown): CircuitChanges {
  const [state, setState] = useState<CircuitChanges>({ answer: null, error: null, running: false });
  useEffect(() => {
    if (!designDiff || !open) return;
    let live = true;
    const timer = setTimeout(() => {
      setState((s) => ({ ...s, running: true }));
      designDiff().then(
        (answer) => live && setState({ answer, error: null, running: false }),
        (e: unknown) => live && setState({ answer: null, error: e instanceof Error ? e.message : String(e), running: false }),
      );
    }, 900);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [designDiff, open, version]);
  return state;
}

/** What the schematic and the board paint while the Changes tab shows (`@commandagi/world/design-diff.js` circuitMarks). */
export const marksOf = (changes: CircuitChanges): CircuitMarks | null =>
  changes.answer?.kind === "circuit" ? circuitMarks(changes.answer.diff) : null;

/**
 * THE CHANGES TAB of a circuit (docs/engineering.md § what changed between two versions): what the edits do since the
 * file's last commit, in the circuit's own terms. Parts added, removed and changed field by field; parts moved on the
 * board; nets added, removed, renamed, and the pins each gained and lost; pins moved to another net; copper per net.
 * While it shows, the schematic and the board paint what changed (added green, changed teal, moved blue).
 */
export function ChangesPanel({ changes, hosted }: { changes: CircuitChanges; hosted: boolean }) {
  const t = useTranslations("editors.eda.changesPanel");
  if (!hosted)
    return (
      <div className="side-panel cagi-inspector eda-inspector" data-circuit-changes="">
        <InspectorSection title={t("title")} id="changes">
          <InspectorEmpty>{t("noHost")}</InspectorEmpty>
        </InspectorSection>
      </div>
    );
  const d = changes.answer?.kind === "circuit" ? (changes.answer.diff as CircuitDiff) : null;
  return (
    <div className="side-panel cagi-inspector eda-inspector" data-circuit-changes={changes.running ? "running" : "ready"}>
      <InspectorSection title={t("title")} id="changes">
      <div className="muted">{t("since")}</div>
      {changes.running && <InspectorEmpty>{t("comparing")}</InspectorEmpty>}
      {changes.error && (
        <div className="muted" role="alert">
          {t("notCompared", { reason: changes.error })}
        </div>
      )}
      {d && d.same && (
        <InspectorEmpty>
          <span role="status">{t("same")}</span>
        </InspectorEmpty>
      )}
      {d && !d.same && (
        <>
          <ul className="changes-list">
            {d.parts.added.map((p) => (
              <li key={`pa-${p.ref}`} data-change="added" data-part={p.ref}>
                {t("partAdded", { ref: p.ref, value: p.value ?? "" })}
              </li>
            ))}
            {d.parts.removed.map((p) => (
              <li key={`pr-${p.ref}`} data-change="removed" data-part={p.ref}>
                {t("partRemoved", { ref: p.ref, value: p.value ?? "" })}
              </li>
            ))}
            {d.parts.changed.map((p) => (
              <li key={`pc-${p.ref}`} data-change="changed" data-part={p.ref}>
                {t("partChanged", {
                  ref: p.ref,
                  fields: p.fields.map((f) => `${f.field} ${shown(f.from)} → ${shown(f.to)}`).join("; "),
                })}
              </li>
            ))}
            {d.parts.moved.map((p) => (
              <li key={`pm-${p.ref}`} data-change="moved" data-part={p.ref}>
                {p.distance !== undefined
                  ? t("partMoved", { ref: p.ref, distance: num(p.distance) })
                  : t(p.to ? "partPlaced" : "partUnplaced", { ref: p.ref })}
              </li>
            ))}
            {d.nets.added.map((n) => (
              <li key={`na-${n.name}`} data-change="added" data-net={n.name}>
                {t("netAdded", { name: n.name, pins: n.pins.join(", ") })}
              </li>
            ))}
            {d.nets.removed.map((n) => (
              <li key={`nr-${n.name}`} data-change="removed" data-net={n.name}>
                {t("netRemoved", { name: n.name })}
              </li>
            ))}
            {d.nets.renamed.map((n) => (
              <li key={`nn-${n.to}`} data-change="renamed" data-net={n.to}>
                {t("netRenamed", { from: n.from, to: n.to })}
              </li>
            ))}
            {d.nets.changed.map((n) => (
              <li key={`nc-${n.name}`} data-change="changed" data-net={n.name}>
                {t("netChanged", {
                  name: n.name,
                  pins: [...n.added.map((p) => `+${p}`), ...n.removed.map((p) => `−${p}`)].join(" "),
                })}
              </li>
            ))}
            {d.connections.moved.map((c) => (
              <li key={`cm-${c.pin}`} data-change="moved" data-pin={c.pin}>
                {t("pinMoved", { pin: c.pin, from: c.from ?? t("noNet"), to: c.to ?? t("noNet") })}
              </li>
            ))}
            {d.copper.changed.map((c) => (
              <li key={`cu-${c.net}`} data-change="copper" data-net={c.net}>
                {t("copper", { net: c.net || t("noNet"), from: num(c.lengthMm.from), to: num(c.lengthMm.to), delta: signed(c.lengthMm.delta) })}
              </li>
            ))}
          </ul>
          <div className="muted">{t("legend")}</div>
        </>
      )}
      </InspectorSection>
    </div>
  );
}

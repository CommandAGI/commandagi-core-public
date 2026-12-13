"use client";
import { useEffect } from "react";
import type { ThreeDDiff } from "@commandagi/world/design-diff.js";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";

const num = (n: number, d = 2) => Number(n.toFixed(d)).toString();
/** A number with its sign (− for a minus): a change reads as one. */
const signed = (n: number, d = 2) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n).toFixed(d)}`;
const size = (s: readonly number[]) => s.map((v) => num(v)).join(" × ");

/**
 * THE CHANGES TAB: what the document's edits do since its file's last commit (docs/engineering.md § what changed
 * between two versions). The file's host builds both versions and compares them (`EditorSurfaceProps.designDiff`):
 * bodies added and removed, each body's mass, volume and size, the faces that moved and how far, the parameters and
 * features that changed, the cost. While the tab is open the viewport paints the faces that changed (moved blue,
 * reshaped teal, added green) and points where faces went. It is asked again a moment after each rebuild, so it
 * follows the edits as they are saved.
 */
export function ChangesPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.changesPanel");
  const doc = useStore((s) => s.doc);
  const rebuilding = useStore((s) => s.rebuilding);
  const result = useStore((s) => s.rebuildResult);
  const changes = useStore((s) => s.changes);
  const setChanges = useStore((s) => s.setChanges);
  const ask = useStore.hostBridge.get()?.designDiff;

  useEffect(() => {
    if (!ask || rebuilding || !result) return;
    let live = true;
    // The editor writes the file a moment after an edit; the host compares the file, so it is asked after that.
    const timer = setTimeout(() => {
      setChanges({ running: true });
      ask({ from: changes.against }).then(
        (answer) => live && setChanges({ answer, error: null, running: false, doc }),
        (e: unknown) => live && setChanges({ answer: null, error: e instanceof Error ? e.message : String(e), running: false, doc }),
      );
    }, 900);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ask, doc, result, rebuilding, changes.against]);

  if (!ask)
    return (
      <Section id="changes" title={t("title")}>
        <div className="hintline">{t("noHost")}</div>
      </Section>
    );
  const answer = changes.answer;
  const d = answer?.kind === "3d" ? (answer.diff as ThreeDDiff) : null;
  return (
    <Section id="changes" title={t("title")}>
      <div className="hintline">{t("since", { version: changes.against })}</div>
      {changes.running && <div className="hintline">{t("comparing")}</div>}
      {changes.error && (
        <div className="hintline" role="alert">
          {t("notCompared", { reason: changes.error })}
        </div>
      )}
      {d && d.same && <div className="hintline" role="status">{t("same")}</div>}
      {d && !d.same && (
        <>
          <div className="hintline changes-headline" role="status" data-changes-headline="">
            {[
              d.totals.massG.delta ? t("massDelta", { delta: signed(d.totals.massG.delta) }) : null,
              d.totals.facesMoved ? t("facesMoved", { count: d.totals.facesMoved }) : null,
              ...Object.entries(d.bom?.cost ?? {}).filter(([, c]) => c.delta).map(([currency, c]) => t("costDelta", { delta: signed(c.delta), currency })),
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          <ul className="changes-list">
            {d.parameters.changed.map((p) => (
              <li key={`p-${p.name}`} data-change="parameter">
                {t("parameter", { name: p.name, from: num(p.from, 4), to: num(p.to, 4), unit: p.unit ?? "" })}
              </li>
            ))}
            {d.features.added.map((f) => (
              <li key={`fa-${f.id}`} data-change="feature">
                {t("featureAdded", { name: f.name ?? f.id, type: f.type })}
              </li>
            ))}
            {d.features.removed.map((f) => (
              <li key={`fr-${f.id}`} data-change="feature">
                {t("featureRemoved", { name: f.name ?? f.id, type: f.type })}
              </li>
            ))}
            {d.bodies.added.map((b) => (
              <li key={`ba-${b.key}`} data-change="body">
                {t("bodyAdded", { name: b.name, volume: num(b.volumeMm3) })}
              </li>
            ))}
            {d.bodies.removed.map((b) => (
              <li key={`br-${b.key}`} data-change="body">
                {t("bodyRemoved", { name: b.name, volume: num(b.volumeMm3) })}
              </li>
            ))}
            {d.bodies.changed.map((b) => (
              <li key={`bc-${b.key}`} data-change="body">
                <strong>{b.name}</strong>
                {b.massG && <div>{t("mass", { from: num(b.massG.from), to: num(b.massG.to), delta: signed(b.massG.delta) })}</div>}
                <div>{t("volume", { from: num(b.volumeMm3.from), to: num(b.volumeMm3.to), delta: signed(b.volumeMm3.delta) })}</div>
                {size(b.bounds.size.from) !== size(b.bounds.size.to) && <div>{t("size", { from: size(b.bounds.size.from), to: size(b.bounds.size.to) })}</div>}
                <div data-change="faces">
                  {t("faces", { moved: b.faces.moved.length, reshaped: b.faces.reshaped.length, added: b.faces.added.length, removed: b.faces.removed.length })}
                </div>
                {b.faces.moved.map((m) => (
                  <div key={m.b} className="hintline">
                    {t("faceMoved", { index: m.b, offset: signed(m.offset) })}
                  </div>
                ))}
                {b.faces.turned.map((m) => (
                  <div key={`t-${m.b}`} className="hintline" data-change="turned">
                    {t("faceTurned", { index: m.b, feature: m.madeBy, angle: num(m.angle) })}
                  </div>
                ))}
              </li>
            ))}
          </ul>
          <div className="hintline">{t("legend")}</div>
        </>
      )}
    </Section>
  );
}

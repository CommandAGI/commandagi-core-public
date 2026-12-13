"use client";

// The CONSTRAINTS (assembly) authoring section — re-homed from the former standalone "Assembly" mode.
// Assembly is no longer a separate top-level mode: enabling the `"constraint"` solver IS assembly, and the
// mate-satisfaction step becomes a live dynamics node (positions of the mated components in → new
// orientations out). This panel authors the DATA that node consumes: linked part components (placement)
// and mates. It writes into the SAME 3D document via the pure app-3d-design assembly helpers, so it
// round-trips through the feature graph and the agent's `threed_*` tools. The unified Viewport renders the
// placed parts; this is purely the authoring surface (no dedicated three.js scene of its own).

import { useEffect, useMemo, useState } from "react";
import { Section } from "../Section";
import { useDocumentStore } from "../../store/context";
import { activationOf } from "../../store/dynamicsHelpers";
import { useThreeDHost } from "../host";
import {
  addExternalPart,
  addMate,
  assemblyComponents,
  removeComponent,
  removeMate,
  setComponentPlacement,
  solveAssembly,
} from "@commandagi/3d-core/assembly";
import { identityPlacement, type ExternalPartRef, type Placement } from "@commandagi/3d-core/types";
import { isLinkedModelFileName, requireLinkedModelFormat } from "@commandagi/3d-core/linked-assets";
import type { RefFileMeta } from "@commandagi/document/references";
import { useTranslations } from "../../../messages";
import { assemblyBodies } from "../../model/joint-pick";

export function ConstraintsPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.constraintsPanel");
  const doc = useStore((s) => s.doc);
  const setDoc = useStore((s) => s.setDoc);
  const toggleSolver = useStore((s) => s.toggleSolver);
  const host = useThreeDHost();

  const components = useMemo(() => assemblyComponents(doc), [doc]);
  const [selected, setSelected] = useState<string | null>(null);
  const [picker, setPicker] = useState<RefFileMeta[] | null>(null);

  const mates = doc.assembly?.mates ?? [];
  const jointCount = doc.dynamics?.joints?.length ?? 0;
  const [refusal, setRefusal] = useState<string | null>(null);
  /** One solve of the mates and the joints together (`solveAssembly`); a refused one moves nothing and says why. */
  const solve = () => {
    const solved = solveAssembly(useStore.getState().doc, { bodies: assemblyBodies(useStore.getState().rebuildResult) });
    setRefusal(solved.refused?.message ?? null);
    if (!solved.refused) setDoc(() => solved.doc);
  };
  const constraintOn = activationOf(doc.dynamics, "constraint") !== "off";

  // ── Mutations (all persist into the doc) ──────────────────────────────────
  const updatePlacement = (featureId: string, patch: Partial<Placement>) => {
    const c = components.find((x) => x.id === featureId);
    if (!c) return;
    setDoc((d) => setComponentPlacement(d, featureId, { ...c.placement, ...patch }));
  };

  const openPicker = async () => {
    if (!host.listFiles) return;
    const all = await host.listFiles("accessible");
    // Offer 3D parts, foreign solids, and KiCad boards (live-converted) — every extension the one format
    // table can read, asked of that table rather than re-listed here.
    setPicker(all.filter((m) => isLinkedModelFileName(m.name)));
  };

  const addPart = (meta: RefFileMeta) => {
    // The picker only offers readable files; a throw here means that filter drifted from the table.
    const importer = requireLinkedModelFormat({ fileName: meta.name });
    setDoc(
      (d) =>
        addExternalPart(d, {
          // The host's ids are paths from the document's folder: a ref, as a tile dropped from the library is placed.
          path: meta.id,
          importer,
          name: meta.name.replace(/\.[^.]+$/, ""),
        }).doc,
    );
    setPicker(null);
  };

  const sel = selected ? components.find((c) => c.id === selected) : null;

  return (
    <>
      <Section
        id="constraints"
        title={t("title")}
        defaultOpen={false}
        actions={
          <button onClick={openPicker} disabled={!host.listFiles} title={t("addPartTitle")}>
            {t("addPartButton")}
          </button>
        }
      >
        {!constraintOn && (
          <div className="pl-hint">
            {t.rich("enableHint", {
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </div>
        )}

        {components.length === 0 ? (
          <div className="hintline">{t("emptyParts")}</div>
        ) : (
          <div className="scroll">
            {components.map((c) => (
              <div
                key={c.id}
                className={`tree-item${c.id === selected ? "selected" : ""}`}
                onClick={() => setSelected(c.id === selected ? null : c.id)}
              >
                <span className="name" title={c.path ?? c.fileName}>
                  {c.name}
                </span>
                <span className="badge">{c.importer}</span>
                <span className="actions" onClick={(e) => e.stopPropagation()}>
                  {host.onOpenPart && c.fileId && (
                    <button
                      title={t("openPartTitle")}
                      onClick={() => c.fileId && host.onOpenPart?.(c.fileId)}
                    >
                      {t("openPartButton")}
                    </button>
                  )}
                  <button
                    title={t("removeComponentTitle")}
                    onClick={() => {
                      setDoc((d) => removeComponent(d, c.id));
                      if (selected === c.id) setSelected(null);
                    }}
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        {sel && (
          <div className="threed-dyn-sub">
            <div className="pl-hint">{t("placementLabel", { name: sel.name })}</div>
            <PlacementFields
              placement={sel.placement}
              onChange={(p) => updatePlacement(sel.id, p)}
            />
          </div>
        )}

        <div className="threed-dyn-sub">
          <div className="threed-dyn-subhead">
            <span>{t("matesLabel")}</span>
            <button
              onClick={solve}
              disabled={mates.length === 0 && jointCount === 0}
              title={t("solveTitle")}
            >
              {t("solveButton")}
            </button>
          </div>
          {refusal && (
            <div className="hintline" role="alert">
              {t("refused", { reason: refusal })}
            </div>
          )}
          <MateEditor
            components={components}
            selectedId={selected}
            onAdd={(m) => {
              setDoc((d) => addMate(d, m).doc);
              // Authoring a mate implies the constraint (assembly) node participates.
              if (!constraintOn) toggleSolver("constraint", true);
            }}
          />
          {mates.length === 0 ? (
            <div className="hintline">{t("noMates")}</div>
          ) : (
            <div className="scroll">
              {mates.map((m) => {
                const a = components.find((c) => c.id === m.a)?.name ?? "?";
                const b = components.find((c) => c.id === m.b)?.name ?? "?";
                return (
                  <div key={m.id} className="tree-item">
                    <span className="name">
                      {a} ↔ {b} · {t(`mateKinds.${m.kind}`)} {m.axis}
                      {m.kind === "offset" ? ` ${m.offset}` : ""}
                    </span>
                    <span className="actions">
                      <button
                        title={t("removeMateTitle")}
                        onClick={() => setDoc((d) => removeMate(d, m.id))}
                      >
                        ✕
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Section>

      {picker && (
        <div className="threed-picker-overlay" onClick={() => setPicker(null)}>
          <div className="threed-picker" onClick={(e) => e.stopPropagation()}>
            <div className="threed-picker-title">{t("pickerTitle")}</div>
            {picker.length === 0 ? (
              <div className="hintline">{t("pickerEmpty")}</div>
            ) : (
              <div className="threed-picker-list">
                {picker.map((m) => (
                  <button key={m.id} className="threed-picker-item" onClick={() => addPart(m)}>
                    {m.name}
                    {m.shared ? t("sharedSuffix") : ""}
                  </button>
                ))}
              </div>
            )}
            <button className="threed-picker-cancel" onClick={() => setPicker(null)}>
              {t("pickerCancel")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function PlacementFields({
  placement,
  onChange,
}: {
  placement: Placement;
  onChange: (p: Partial<Placement>) => void;
}) {
  const t = useTranslations("editors.3d-design.constraintsPanel");
  const p = placement.position;
  const num = (v: string, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  return (
    <>
      <div className="placement-row">
        <span className="placement-lbl">{t("posLabel")}</span>
        {[0, 1, 2].map((i) => (
          <input
            key={i}
            type="number"
            step={1}
            value={Math.round((p[i] ?? 0) * 1000) / 1000}
            onChange={(e) => {
              const np = [...p] as [number, number, number];
              np[i] = num(e.target.value, p[i] ?? 0);
              onChange({ position: np });
            }}
          />
        ))}
      </div>
      <div className="placement-row">
        <span className="placement-lbl">{t("scaleLabel")}</span>
        <input
          type="number"
          step={0.1}
          min={0.01}
          value={placement.scale}
          onChange={(e) =>
            onChange({ scale: Math.max(0.01, num(e.target.value, placement.scale)) })
          }
        />
        <button onClick={() => onChange({ ...identityPlacement() })}>{t("resetButton")}</button>
      </div>
    </>
  );
}

function MateEditor({
  components,
  selectedId,
  onAdd,
}: {
  components: ExternalPartRef[];
  selectedId?: string | null;
  onAdd: (m: {
    kind: "coincident" | "offset";
    a: string;
    b: string;
    axis: "X" | "Y" | "Z";
    offset?: number;
  }) => void;
}) {
  const t = useTranslations("editors.3d-design.constraintsPanel");
  const [a, setA] = useState<string>("");
  const [b, setB] = useState<string>("");
  const [axis, setAxis] = useState<"X" | "Y" | "Z">("X");
  const [kind, setKind] = useState<"coincident" | "offset">("coincident");
  const [offset, setOffset] = useState(0);
  // Seed component A from the part selected in the list ("mate from selection"): as you click parts,
  // the first fills A, the next fills B.
  useEffect(() => {
    if (!selectedId) return;
    if (!a) setA(selectedId);
    else if (selectedId !== a && !b) setB(selectedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);
  if (components.length < 2) return <div className="hintline">{t("addPartsHint")}</div>;
  return (
    <div className="threed-mate-form">
      <select value={a} onChange={(e) => setA(e.target.value)}>
        <option value="">{t("componentAPlaceholder")}</option>
        {components.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <select value={b} onChange={(e) => setB(e.target.value)}>
        <option value="">{t("componentBPlaceholder")}</option>
        {components.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <select value={axis} onChange={(e) => setAxis(e.target.value as "X" | "Y" | "Z")}>
        <option value="X">X</option>
        <option value="Y">Y</option>
        <option value="Z">Z</option>
      </select>
      <select value={kind} onChange={(e) => setKind(e.target.value as "coincident" | "offset")}>
        <option value="coincident">{t("mateKinds.coincident")}</option>
        <option value="offset">{t("mateKinds.offset")}</option>
      </select>
      {kind === "offset" && (
        <input
          type="number"
          step={1}
          value={offset}
          onChange={(e) => setOffset(Number(e.target.value) || 0)}
          style={{ width: 64 }}
        />
      )}
      <button
        disabled={!a || !b || a === b}
        onClick={() => {
          onAdd({ kind, a, b, axis, offset: kind === "offset" ? offset : undefined });
          setA("");
          setB("");
        }}
      >
        {t("addMateButton")}
      </button>
    </div>
  );
}

import { useEffect, useRef, useState, type ReactElement } from "react";
import { AddIcon, IconButton, Icons, type IconProps } from "@commandagi/ui";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { newId } from "@commandagi/3d-core/ids";
import type { TopoRef } from "@commandagi/3d-core/types";
import {
  type Annotation,
  type AnnotationType,
  type Anchor,
  type GdtCharacteristic,
  type DatumReference,
  type MaterialModifier,
  GDT_CHARACTERISTICS,
  annotationText,
  measureAnnotation,
  midpoint,
} from "@commandagi/3d-core/annotations";
import { toleranceClasses, type DimensionTolerance } from "@commandagi/3d-core/tolerances";
import { useTranslations } from "../../messages";

/**
 * The GD&T / DIMENSIONS & ANNOTATIONS panel (Studio tab). Create formal annotations from the current
 * face/edge selection — linear/radial/angular dimensions, notes, datum labels, GD&T feature-control frames,
 * and surface-finish symbols — then list, edit, and delete them. Annotations anchor via the same TopoRefs
 * the measurement system uses (so they survive rebuilds) and are drawn over the model by the Viewport.
 */

const GDT_ORDER: GdtCharacteristic[] = [
  "flatness",
  "straightness",
  "circularity",
  "cylindricity",
  "perpendicularity",
  "parallelism",
  "angularity",
  "position",
  "concentricity",
  "symmetry",
  "profileLine",
  "profileSurface",
  "circularRunout",
  "totalRunout",
];

/** `annotationKindLabel`/`GDT_CHARACTERISTICS[c].label` live in the kernel-free `model/annotations.ts`
 *  data module (no hook context, so it carries no translator of its own — package convention). Each
 *  render site below resolves the display text on its own side via `t(\`kinds.${type}\`)` /
 *  `t(\`gdt.${c}\`)` — a direct dynamic-key call using ITS OWN component's bound `t`, not a shared
 *  helper taking `t` as a parameter: check-catalog-freshness.mjs's static resolver only binds a
 *  translator declared via `useTranslations(...)`/`createTranslator(...)` in the enclosing scope chain,
 *  so a `t` received as a plain function parameter is invisible to it and every key it reaches would be
 *  reported as orphaned even though it's genuinely used at runtime. */

export function AnnotationsPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.annotationsPanel");
  const doc = useStore((s) => s.doc);
  const selFaces = useStore((s) => s.selFaces);
  const selEdges = useStore((s) => s.selEdges);
  const faceRef = useStore((s) => s.faceRef);
  const edgeRef = useStore((s) => s.edgeRef);
  const addAnnotation = useStore((s) => s.addAnnotation);
  const updateAnnotation = useStore((s) => s.updateAnnotation);
  const removeAnnotation = useStore((s) => s.removeAnnotation);
  const armPick = useStore((s) => s.armPick);
  const cancelArmedPick = useStore((s) => s.cancelArmedPick);

  const annotations = doc.annotations ?? [];

  // The corners picked here (the selection holds faces and edges only): while Pick a corner waits, the viewport shows
  // the solids' vertices as dots and a click near one adds it. They are used by the next annotation, then dropped.
  const [corners, setCorners] = useState<TopoRef[]>([]);
  const [cornerArmed, setCornerArmed] = useState(false);
  // The pick this panel armed is disarmed when the panel goes.
  const disarm = useRef<(() => void) | null>(null);
  useEffect(() => () => disarm.current?.(), []);
  const pickCorner = () => {
    if (cornerArmed) return cancelArmedPick();
    setCornerArmed(true);
    disarm.current = armPick({
      kind: "edge",
      take: () => false,
      takeVertex: (hit) => {
        setCorners((c) => [...c, hit.ref]);
        return true;
      },
      end: () => setCornerArmed(false),
    });
  };

  // Resolve the current face/edge selection to topo anchors (faces first, then edges, then the corners picked) — the
  // substrate every annotation attaches to. Each carries the underlying TopoRef so we can read its signature.
  const picks: { anchor: Anchor; ref: TopoRef }[] = [];
  for (const s of selFaces) {
    const r = faceRef(s);
    if (r) picks.push({ anchor: { type: "topo", ref: r }, ref: r });
  }
  for (const s of selEdges) {
    const r = edgeRef(s);
    if (r) picks.push({ anchor: { type: "topo", ref: r }, ref: r });
  }
  for (const r of corners) picks.push({ anchor: { type: "topo", ref: r }, ref: r });
  const faceRefs = selFaces.map((s) => faceRef(s)).filter((r): r is TopoRef => !!r);
  const edgeRefs = selEdges.map((s) => edgeRef(s)).filter((r): r is TopoRef => !!r);

  const nextDatumLetter = (): string => {
    const used = new Set(
      annotations
        .filter(
          (a): a is Extract<Annotation, { type: "datumFeature" }> => a.type === "datumFeature",
        )
        .map((a) => a.letter),
    );
    for (let i = 0; i < 26; i++) {
      const c = String.fromCharCode(65 + i);
      if (!used.has(c)) return c;
    }
    return "A";
  };

  const create = (ann: Annotation) => {
    addAnnotation(ann);
    setCorners([]);
  };

  const addLinear = () => {
    if (picks.length < 2) return;
    create({ id: newId("ann"), type: "linearDimension", a: picks[0]!.anchor, b: picks[1]!.anchor });
  };
  const addRadial = (measure: "diameter" | "radius") => {
    const ref = edgeRefs[0];
    if (!ref) return;
    // A circular edge's length is its circumference → radius = length / 2π.
    const circ = ref.signature.length ?? 0;
    const value = circ > 0 ? circ / (2 * Math.PI) : undefined;
    create({
      id: newId("ann"),
      type: "radialDimension",
      measure,
      center: { type: "topo", ref },
      value,
    });
  };
  const addAngle = () => {
    if (faceRefs.length < 2) return;
    const a = faceRefs[0]!;
    const b = faceRefs[1]!;
    const na = a.signature.normal;
    const nb = b.signature.normal;
    if (!na || !nb) return;
    // Depict the true inter-face angle: rays from a shared vertex along each face normal, so the annotation
    // measures acos(nA·nB) = the angle between the planes.
    const vertex = midpoint(a.signature.point, b.signature.point);
    const L = 20;
    create({
      id: newId("ann"),
      type: "angularDimension",
      vertex: { type: "point", at: vertex },
      a: {
        type: "point",
        at: [vertex[0] + na[0] * L, vertex[1] + na[1] * L, vertex[2] + na[2] * L],
      },
      b: {
        type: "point",
        at: [vertex[0] + nb[0] * L, vertex[1] + nb[1] * L, vertex[2] + nb[2] * L],
      },
    });
  };
  const addNote = () => {
    const anchor: Anchor = picks[0]?.anchor ?? { type: "point", at: [0, 0, 0] };
    create({ id: newId("ann"), type: "note", text: t("defaults.noteText"), anchor });
  };
  const addDatum = () => {
    const anchor: Anchor = picks[0]?.anchor ?? { type: "point", at: [0, 0, 0] };
    create({ id: newId("ann"), type: "datumFeature", letter: nextDatumLetter(), anchor });
  };
  const addControlFrame = () => {
    const anchor: Anchor = picks[0]?.anchor ?? { type: "point", at: [0, 0, 0] };
    create({
      id: newId("ann"),
      type: "featureControlFrame",
      characteristic: "flatness",
      tolerance: 0.1,
      anchor,
    });
  };
  const addSize = () => {
    const of = picks[0]?.anchor;
    if (!of) return;
    // A thickness is stated, not measured from one face: the person writes its value.
    create({ id: newId("ann"), type: "sizeDimension", measure: "thickness", of, value: 1 });
  };
  const addDatumTarget = () => {
    const anchor: Anchor = picks[0]?.anchor ?? { type: "point", at: [0, 0, 0] };
    const letters = annotations.flatMap((a) => (a.type === "datumFeature" ? [a.letter] : []));
    const letter = letters.at(-1) ?? "A";
    const taken = annotations.filter((a) => a.type === "datumTarget" && a.letter === letter).length;
    create({ id: newId("ann"), type: "datumTarget", letter, target: String(taken + 1), anchor });
  };
  const addSurfaceFinish = () => {
    const anchor: Anchor = picks[0]?.anchor ?? { type: "point", at: [0, 0, 0] };
    create({
      id: newId("ann"),
      type: "surfaceFinish",
      roughness: 1.6,
      requirement: "required",
      anchor,
    });
  };

  return (
    <Section id="annotations" title={t("sectionTitle")} defaultOpen={false}>
      <div className="hintline">{t("hint")}</div>
      {/* What a new annotation would attach to: the picked faces and edges, where each was picked. */}
      <div className="hintline annotations-picks" role="status">
        {picks.length
          ? t("picked", { list: picks.map((p) => `${p.ref.kind} (${p.ref.signature.point.map((c) => Number(c.toFixed(2))).join(", ")})`).join("; ") })
          : t("pickedNone")}
      </div>
      <div className="threed-dyn-addrow" style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        <button type="button" className="btn sm" aria-pressed={cornerArmed} title={t("corner.title")} onClick={pickCorner}>
          {cornerArmed ? t("corner.waiting") : t("corner.label")}
        </button>
        {corners.length > 0 && (
          <button type="button" className="btn sm" onClick={() => setCorners([])}>
            {t("corner.clear", { count: corners.length })}
          </button>
        )}
      </div>

      <div className="threed-dyn-addrow" style={{ display: "flex", flexWrap: "wrap", gap: 0 }}>
        <AddBtn
          glyph={Icons.Dimension}
          label={t("addButtons.dimension.label")}
          title={t("addButtons.dimension.title")}
          disabled={picks.length < 2}
          onClick={addLinear}
        />
        <AddBtn
          glyph={Icons.Diameter}
          label={t("addButtons.diameter.label")}
          title={t("addButtons.diameter.title")}
          disabled={edgeRefs.length < 1}
          onClick={() => addRadial("diameter")}
        />
        <AddBtn
          glyph={Icons.Radius}
          label={t("addButtons.radius.label")}
          title={t("addButtons.radius.title")}
          disabled={edgeRefs.length < 1}
          onClick={() => addRadial("radius")}
        />
        <AddBtn
          glyph={Icons.Angle}
          label={t("addButtons.angle.label")}
          title={t("addButtons.angle.title")}
          disabled={faceRefs.length < 2}
          onClick={addAngle}
        />
        <AddBtn
          glyph={Icons.Scale}
          label={t("addButtons.size.label")}
          title={t("addButtons.size.title")}
          disabled={picks.length < 1}
          onClick={addSize}
        />
        <AddBtn
          glyph={Icons.Message}
          label={t("addButtons.note.label")}
          title={t("addButtons.note.title")}
          onClick={addNote}
        />
        <AddBtn
          glyph={Icons.Datum}
          label={t("addButtons.datum.label")}
          title={t("addButtons.datum.title")}
          onClick={addDatum}
        />
        <AddBtn
          glyph={Icons.Crosshair}
          label={t("addButtons.datumTarget.label")}
          title={t("addButtons.datumTarget.title")}
          onClick={addDatumTarget}
        />
        <AddBtn
          glyph={Icons.ControlFrame}
          label={t("addButtons.controlFrame.label")}
          title={t("addButtons.controlFrame.title")}
          onClick={addControlFrame}
        />
        <AddBtn
          glyph={Icons.SurfaceFinish}
          label={t("addButtons.surfaceFinish.label")}
          title={t("addButtons.surfaceFinish.title")}
          onClick={addSurfaceFinish}
        />
      </div>

      {annotations.length === 0 ? (
        <div className="hintline">{t("empty")}</div>
      ) : (
        <div className="scroll" style={{ marginTop: 6 }}>
          {annotations.map((ann) => (
            <AnnotationRow
              key={ann.id}
              ann={ann}
              onChange={(patch) => updateAnnotation(ann.id, patch)}
              onDelete={() => removeAnnotation(ann.id)}
            />
          ))}
        </div>
      )}
    </Section>
  );
}

function AddBtn({
  glyph,
  label,
  title,
  disabled,
  onClick,
}: {
  glyph: (p: IconProps) => ReactElement;
  label: string;
  title: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  // An action is its glyph with a plus (owner 2026-10-28); its name is the accessible name, the sentence the tooltip.
  return (
    <IconButton size="xs" aria-label={label} title={title} disabled={disabled} onClick={onClick}>
      <AddIcon glyph={glyph} />
    </IconButton>
  );
}

function AnnotationRow({
  ann,
  onChange,
  onDelete,
}: {
  ann: Annotation;
  onChange: (patch: Partial<Annotation>) => void;
  onDelete: () => void;
}) {
  const t = useTranslations("editors.3d-design.annotationsPanel");
  return (
    <div
      className="threed-dyn-source"
      style={{ alignItems: "flex-start", flexWrap: "wrap", gap: 4 }}
    >
      <label className="threed-dyn-fixed" title={t("row.visibilityToggleTitle")}>
        <input
          type="checkbox"
          checked={ann.visible !== false}
          onChange={(e) => onChange({ visible: e.target.checked })}
        />
      </label>
      <span className="name" style={{ minWidth: 96 }} title={t(`kinds.${ann.type}`)}>
        {t(`kinds.${ann.type}`)}
      </span>
      <span style={{ fontFamily: "var(--mono)", color: "var(--text)", flex: "1 1 90px" }}>
        {annotationText(ann)}
      </span>
      <button
        type="button"
        className="threed-dyn-addbtn"
        title={t("row.deleteTitle")}
        onClick={onDelete}
        style={{ padding: "2px 6px" }}
      >
        <Icons.Trash className="h-3.5 w-3.5" />
      </button>
      <div style={{ flexBasis: "100%" }} />
      <AnnotationEditor ann={ann} onChange={onChange} />
    </div>
  );
}

/** Per-type editable fields. Dimensions expose a label override + the live measured value; the others edit
 *  their text / letter / tolerance / roughness. The rare fields of a dimension and a frame (AP242's modifiers, a
 *  projected or unequal zone, a composite frame's segment) sit behind ⋯. */
function AnnotationEditor({
  ann,
  onChange,
}: {
  ann: Annotation;
  onChange: (patch: Partial<Annotation>) => void;
}) {
  const t = useTranslations("editors.3d-design.annotationsPanel");
  const [more, setMore] = useState(false);
  const moreButton = (
    <IconButton size="xs" aria-label={t("editor.moreLabel")} title={t("editor.moreTitle")} aria-pressed={more} onClick={() => setMore((m) => !m)}>
      <Icons.More />
    </IconButton>
  );
  const row = { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", width: "100%" } as const;
  switch (ann.type) {
    case "linearDimension":
    case "radialDimension":
    case "sizeDimension":
    case "angularDimension": {
      const v = measureAnnotation(ann);
      const angle = ann.type === "angularDimension" || (ann.type === "sizeDimension" && ann.measure === "angular size");
      const shown = v == null ? "—" : angle ? `${((v * 180) / Math.PI).toFixed(2)}°` : `${v.toFixed(3)} mm`;
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, width: "100%" }}>
          <div style={{ display: "flex", gap: 6, alignItems: "center", width: "100%" }}>
            <span className="hintline" style={{ whiteSpace: "nowrap" }}>
              {shown}
            </span>
            <input
              type="text"
              placeholder={t("row.labelOverridePlaceholder")}
              defaultValue={ann.label ?? ""}
              onBlur={(e) => onChange({ label: e.target.value || undefined })}
              style={{ flex: 1 }}
            />
            {moreButton}
          </div>
          {ann.type === "linearDimension" && (
            <label className="threed-dyn-num" title={t("editor.axisTitle")}>
              {t("editor.axisLabel")}
              <select
                aria-label={t("editor.axisLabel")}
                value={ann.axis ?? ""}
                onChange={(e) => onChange({ axis: (e.target.value || undefined) as "x" | "y" | "z" | undefined })}
              >
                <option value="">{t("editor.axisOptions.true")}</option>
                <option value="x">X</option>
                <option value="y">Y</option>
                <option value="z">Z</option>
              </select>
            </label>
          )}
          {ann.type === "sizeDimension" && (
            <div style={row}>
              <TextField label={t("editor.measureLabel")} title={t("editor.measureTitle")} value={ann.measure} onCommit={(measure) => measure && onChange({ measure })} width={110} />
              <NumberField label={t("editor.valueLabel")} title={t("editor.valueTitle")} value={ann.value} onCommit={(value) => value != null && onChange({ value })} />
            </div>
          )}
          {ann.type !== "angularDimension" && (
            <ToleranceEditor key={JSON.stringify(ann.tolerance ?? null)} tolerance={ann.tolerance} onChange={(tolerance) => onChange({ tolerance })} />
          )}
          {more && (
            <div style={row}>
              {ann.tolerance && (
                <label className="threed-dyn-fixed" title={t("editor.limitsTitle")}>
                  {t("editor.limitsLabel")}
                  <input type="checkbox" checked={ann.limits === true} onChange={(e) => onChange({ limits: e.target.checked || undefined })} />
                </label>
              )}
              <TextField label={t("editor.notesLabel")} title={t("editor.notesTitle")} value={listText(ann.notes)} onCommit={(s) => onChange({ notes: listOf(s) })} width={120} />
              <TextField label={t("editor.modifiersLabel")} title={t("editor.dimensionModifiersTitle")} value={listText(ann.modifiers)} onCommit={(s) => onChange({ modifiers: listOf(s) })} width={120} />
              <label className="threed-dyn-fixed" title={t("editor.noValueTitle")}>
                {t("editor.noValueLabel")}
                <input type="checkbox" checked={ann.noValue === true} onChange={(e) => onChange({ noValue: e.target.checked || undefined })} />
              </label>
              {(ann.type === "radialDimension" || ann.type === "sizeDimension") && (
                <TextField label={t("editor.datumOfLabel")} title={t("editor.datumOfTitle")} value={ann.datum ?? ""} onCommit={(s) => onChange({ datum: s.toUpperCase() || undefined })} width={44} />
              )}
            </div>
          )}
        </div>
      );
    }
    case "note":
      return (
        <div style={row}>
          <input type="text" defaultValue={ann.text} onBlur={(e) => onChange({ text: e.target.value })} style={{ flex: 1 }} />
          <TextField label={t("editor.propertyLabel")} title={t("editor.propertyTitle")} value={ann.property ?? ""} onCommit={(s) => onChange({ property: s || undefined })} width={100} />
        </div>
      );
    case "datumFeature":
      return (
        <label className="threed-dyn-num" title={t("editor.datumLetterTitle")}>
          {t("editor.datumLetterLabel")}
          <input
            type="text"
            maxLength={2}
            defaultValue={ann.letter}
            onBlur={(e) => onChange({ letter: e.target.value.toUpperCase() || "A" })}
            style={{ width: 44 }}
          />
        </label>
      );
    case "datumTarget":
      return (
        <div style={row}>
          <TextField label={t("editor.datumLetterLabel")} title={t("editor.datumLetterTitle")} value={ann.letter} onCommit={(s) => onChange({ letter: s.toUpperCase() || "A" })} width={44} />
          <TextField label={t("editor.targetLabel")} title={t("editor.targetTitle")} value={ann.target} onCommit={(s) => s && onChange({ target: s })} width={44} />
        </div>
      );
    case "featureControlFrame":
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, width: "100%" }}>
          <div style={row}>
            <select
              value={ann.characteristic}
              title={t("editor.characteristicTitle")}
              onChange={(e) => onChange({ characteristic: e.target.value as GdtCharacteristic })}
            >
              {GDT_ORDER.map((c) => (
                <option key={c} value={c}>
                  {GDT_CHARACTERISTICS[c].symbol} {t(`gdt.${c}`)}
                </option>
              ))}
            </select>
            <label className="threed-dyn-num" title={t("editor.toleranceTitle")}>
              {t("editor.toleranceLabel")}
              <input
                type="number"
                step={0.01}
                min={0}
                value={ann.tolerance}
                onChange={(e) => onChange({ tolerance: Math.max(0, Number(e.target.value) || 0) })}
                style={{ width: 60 }}
              />
            </label>
            <label className="threed-dyn-fixed" title={t("editor.diameterZoneTitle")}>
              Ø
              <input
                type="checkbox"
                checked={ann.diameterZone === true}
                onChange={(e) => onChange({ diameterZone: e.target.checked })}
              />
            </label>
            <TextField label={t("editor.datumsLabel")} title={t("editor.datumsTitle")} value={datumsText(ann.datums)} onCommit={(s) => onChange({ datums: parseDatums(s) })} width={90} />
            {moreButton}
          </div>
          {more && (
            <div style={row}>
              <TextField label={t("editor.modifiersLabel")} title={t("editor.frameModifiersTitle")} value={listText(ann.modifiers)} onCommit={(s) => onChange({ modifiers: listOf(s) })} width={120} />
              <TextField label={t("editor.zoneLabel")} title={t("editor.zoneTitle")} value={ann.zone ?? ""} onCommit={(s) => onChange({ zone: s || undefined })} width={90} />
              <NumberField label="UZ" title={t("editor.unequalTitle")} value={ann.unequal} onCommit={(unequal) => onChange({ unequal })} />
              <NumberField
                label="Ⓟ"
                title={t("editor.projectedTitle")}
                value={ann.projected?.length}
                onCommit={(length) => onChange({ projected: length == null ? undefined : { ...ann.projected, length } })}
              />
              <NumberField
                label={t("editor.perUnitLabel")}
                title={t("editor.perUnitTitle")}
                value={ann.perUnit?.size}
                onCommit={(size) => onChange({ perUnit: size == null ? undefined : { ...ann.perUnit, size } })}
              />
              <NumberField label={t("editor.maximumLabel")} title={t("editor.maximumTitle")} value={ann.maximum} onCommit={(maximum) => onChange({ maximum })} />
              <TextField
                label={t("editor.segmentOfLabel")}
                title={t("editor.segmentOfTitle")}
                value={ann.segmentOf?.to ?? ""}
                onCommit={(to) => onChange({ segmentOf: to ? { to, relation: ann.segmentOf?.relation ?? "composite" } : undefined })}
                width={80}
              />
            </div>
          )}
        </div>
      );
    case "surfaceFinish":
      return (
        <div style={{ display: "flex", gap: 6, alignItems: "center", width: "100%" }}>
          <label className="threed-dyn-num" title={t("editor.roughnessTitle")}>
            Ra
            <input
              type="number"
              step={0.1}
              min={0}
              value={ann.roughness ?? 0}
              onChange={(e) => onChange({ roughness: Math.max(0, Number(e.target.value) || 0) })}
              style={{ width: 60 }}
            />
          </label>
          <select
            value={ann.requirement ?? "required"}
            title={t("editor.requirementTitle")}
            onChange={(e) =>
              onChange({ requirement: e.target.value as "any" | "required" | "prohibited" })
            }
          >
            <option value="any">{t("editor.requirementOptions.any")}</option>
            <option value="required">{t("editor.requirementOptions.required")}</option>
            <option value="prohibited">{t("editor.requirementOptions.prohibited")}</option>
          </select>
        </div>
      );
  }
}

/** A labelled text field written on blur; it shows the document's value again when that changes. */
function TextField({ label, title, value, onCommit, width }: { label: string; title: string; value: string; onCommit: (v: string) => void; width: number }) {
  return (
    <label className="threed-dyn-num" title={title}>
      {label}
      <input key={value} type="text" aria-label={label} defaultValue={value} onBlur={(e) => e.target.value.trim() !== value && onCommit(e.target.value.trim())} style={{ width }} />
    </label>
  );
}

/** A labelled number field written on blur; empty is no value. */
function NumberField({ label, title, value, onCommit }: { label: string; title: string; value?: number; onCommit: (v: number | undefined) => void }) {
  const said = value == null ? "" : String(value);
  return (
    <label className="threed-dyn-num" title={title}>
      {label}
      <input
        key={said}
        type="text"
        inputMode="decimal"
        aria-label={label}
        defaultValue={said}
        onBlur={(e) => {
          const s = e.target.value.trim();
          if (s === said) return;
          if (!s) return onCommit(undefined);
          if (Number.isFinite(Number(s))) onCommit(Number(s));
        }}
        style={{ width: 56 }}
      />
    </label>
  );
}

const listText = (v?: string[]) => (v ?? []).join(", ");
/** Names separated by commas (AP242's modifier names have spaces and underscores, never commas); none is no field. */
const listOf = (s: string): string[] | undefined => {
  const names = s.split(",").map((x) => x.trim()).filter(Boolean);
  return names.length ? names : undefined;
};

type ToleranceWay = "none" | "deviations" | "class" | "basic";
const wayOf = (t?: DimensionTolerance): ToleranceWay => (!t ? "none" : t.basic ? "basic" : t.class !== undefined ? "class" : "deviations");

/**
 * A dimension's tolerance (`@commandagi/3d-core/tolerances`), one way at a time, as the SDKs read it: deviations
 * (upper and lower, signed mm), a class from the shipped tables (H7, g6, ISO 492 bore), or basic. Each change is
 * written back into the code; a fit or stack-up check names the dimension by its id.
 */
function ToleranceEditor({ tolerance, onChange }: { tolerance?: DimensionTolerance; onChange: (t: DimensionTolerance | undefined) => void }) {
  const t = useTranslations("editors.3d-design.annotationsPanel");
  const way = wayOf(tolerance);
  const number = (v: string, fallback: number) => (v.trim() === "" || !Number.isFinite(Number(v)) ? fallback : Number(v));
  const setWay = (w: ToleranceWay) =>
    onChange(w === "none" ? undefined : w === "basic" ? { basic: true } : w === "class" ? { class: "H7" } : { upper: 0.1, lower: -0.1 });
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", width: "100%" }}>
      <label className="threed-dyn-num" title={t("editor.toleranceWayTitle")}>
        {t("editor.toleranceWayLabel")}
        <select aria-label={t("editor.toleranceWayLabel")} value={way} onChange={(e) => setWay(e.target.value as ToleranceWay)}>
          <option value="none">{t("editor.toleranceWays.none")}</option>
          <option value="deviations">{t("editor.toleranceWays.deviations")}</option>
          <option value="class">{t("editor.toleranceWays.class")}</option>
          <option value="basic">{t("editor.toleranceWays.basic")}</option>
        </select>
      </label>
      {way === "deviations" && (
        <>
          <label className="threed-dyn-num">
            {t("editor.upperLabel")}
            <input
              type="text"
              inputMode="decimal"
              aria-label={t("editor.upperLabel")}
              defaultValue={String(tolerance?.upper ?? 0)}
              onBlur={(e) => onChange({ upper: number(e.target.value, tolerance?.upper ?? 0), lower: tolerance?.lower ?? 0 })}
              style={{ width: 64 }}
            />
          </label>
          <label className="threed-dyn-num">
            {t("editor.lowerLabel")}
            <input
              type="text"
              inputMode="decimal"
              aria-label={t("editor.lowerLabel")}
              defaultValue={String(tolerance?.lower ?? 0)}
              onBlur={(e) => onChange({ upper: tolerance?.upper ?? 0, lower: number(e.target.value, tolerance?.lower ?? 0) })}
              style={{ width: 64 }}
            />
          </label>
        </>
      )}
      {way === "class" && (
        <label className="threed-dyn-num" title={t("editor.classTitle")}>
          {t("editor.classLabel")}
          <input
            type="text"
            list="tolerance-classes"
            aria-label={t("editor.classLabel")}
            defaultValue={tolerance?.class ?? ""}
            onBlur={(e) => e.target.value.trim() && onChange({ class: e.target.value.trim() })}
            style={{ width: 110 }}
          />
          <datalist id="tolerance-classes">
            {toleranceClasses().map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
      )}
    </div>
  );
}

/**
 * Datum references as a person writes them in a frame: in order, a material modifier in brackets (`B(M)`), AP242's
 * other modifiers in square brackets (`A[free_state]`), a common datum's letters joined by a hyphen (`A-B`).
 */
function datumsText(datums?: DatumReference[]): string {
  const one = (d: DatumReference): string => `${d.letter}${d.modifier ? `(${d.modifier})` : ""}${d.modifiers?.length ? `[${d.modifiers.join(",")}]` : ""}`;
  return (datums ?? []).map((d) => (d.common?.length ? d.common.map(one).join("-") + (d.modifier ? `(${d.modifier})` : "") : one(d))).join(" ");
}

function parseDatums(input: string): DatumReference[] {
  const one = (s: string): DatumReference | null => {
    const m = /^([A-Za-z]+)(?:\(([MLSmls])\))?(?:\[([^\]]*)\])?$/.exec(s);
    if (!m) return null;
    const modifiers = (m[3] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    return { letter: m[1]!.toUpperCase(), ...(m[2] ? { modifier: m[2].toUpperCase() as MaterialModifier } : {}), ...(modifiers.length ? { modifiers } : {}) };
  };
  return (input.match(/[^\s,[]+(?:\[[^\]]*\])?/g) ?? []).flatMap((token) => {
    const parts = token.split("-").map(one);
    if (parts.some((p) => !p)) return [];
    const refs = parts as DatumReference[];
    if (refs.length === 1) return refs;
    const letter = refs.map((r) => r.letter).join("-");
    // A common datum names its datums only when one of them carries a modifier of its own.
    return [refs.some((r) => r.modifier || r.modifiers) ? { letter, common: refs } : { letter }];
  });
}

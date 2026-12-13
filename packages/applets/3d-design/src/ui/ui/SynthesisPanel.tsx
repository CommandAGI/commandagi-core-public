import { useState } from "react";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import type { Goal, TargetSpec } from "../model/targets/spec";

type BaseShape = "plate" | "block" | "cylinder";

interface FormState {
  base: BaseShape;
  // plate
  plateWidth: number;
  plateHeight: number;
  plateThickness: number;
  // block
  blockX: number;
  blockY: number;
  blockZ: number;
  // cylinder
  cylDiameter: number;
  cylHeight: number;
  // bolt pattern
  bolt: boolean;
  boltCols: number;
  boltRows: number;
  boltSpacingX: number;
  boltSpacingY: number;
  boltHoleDiameter: number;
  // central bore
  bore: boolean;
  boreDiameter: number;
  // pocket
  pocket: boolean;
  pocketWidth: number;
  pocketHeight: number;
  pocketDepth: number;
  // fillet
  fillet: boolean;
  filletRadius: number;
  // shell
  shell: boolean;
  shellThickness: number;
  // target volume
  targetVol: boolean;
  targetVolValue: number;
}

const DEFAULT_FORM: FormState = {
  base: "plate",
  plateWidth: 100,
  plateHeight: 60,
  plateThickness: 8,
  blockX: 80,
  blockY: 60,
  blockZ: 30,
  cylDiameter: 40,
  cylHeight: 25,
  bolt: false,
  boltCols: 2,
  boltRows: 2,
  boltSpacingX: 80,
  boltSpacingY: 40,
  boltHoleDiameter: 6,
  bore: false,
  boreDiameter: 18,
  pocket: false,
  pocketWidth: 40,
  pocketHeight: 30,
  pocketDepth: 5,
  fillet: false,
  filletRadius: 5,
  shell: false,
  shellThickness: 2.5,
  targetVol: false,
  targetVolValue: 50000,
};

function safe(n: number, fallback = 0): number {
  return Number.isFinite(n) ? n : fallback;
}

function buildSpec(f: FormState): TargetSpec {
  const goals: Goal[] = [];

  // 1. base shape
  if (f.base === "plate") {
    goals.push({
      kind: "plate",
      width: safe(f.plateWidth),
      height: safe(f.plateHeight),
      thickness: safe(f.plateThickness),
    });
  } else if (f.base === "block") {
    goals.push({
      kind: "block",
      size: [safe(f.blockX), safe(f.blockY), safe(f.blockZ)],
    });
  } else {
    goals.push({
      kind: "cylinder",
      diameter: safe(f.cylDiameter),
      height: safe(f.cylHeight),
    });
  }

  // 2. bolt pattern
  if (f.bolt) {
    goals.push({
      kind: "boltPattern",
      cols: Math.max(1, Math.round(safe(f.boltCols, 1))),
      rows: Math.max(1, Math.round(safe(f.boltRows, 1))),
      spacingX: safe(f.boltSpacingX),
      spacingY: safe(f.boltSpacingY),
      holeDiameter: safe(f.boltHoleDiameter),
    });
  }

  // 3. central bore
  if (f.bore) {
    goals.push({ kind: "centralBore", diameter: safe(f.boreDiameter) });
  }

  // 4. pocket
  if (f.pocket) {
    goals.push({
      kind: "pocket",
      width: safe(f.pocketWidth),
      height: safe(f.pocketHeight),
      depth: safe(f.pocketDepth),
    });
  }

  // 5. fillet vertical edges
  if (f.fillet) {
    goals.push({ kind: "filletVerticalEdges", radius: safe(f.filletRadius) });
  }

  // 6. shell
  if (f.shell) {
    goals.push({ kind: "shell", thickness: safe(f.shellThickness) });
  }

  // 7. target volume
  if (f.targetVol) {
    goals.push({ kind: "targetVolume", value: safe(f.targetVolValue) });
  }

  return { name: "Synthesized Part", goals };
}

export function SynthesisPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.synthesisPanel");
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const report = useStore((s) => s.lastSynthesisReport);
  const kernelStatus = useStore((s) => s.kernelStatus);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const num = (key: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const n = Number(e.target.value);
    set(key, (Number.isFinite(n) ? n : 0) as FormState[typeof key]);
  };

  const run = (spec: TargetSpec) => useStore.getState().runSynthesis(spec);
  const synthesize = () => run(buildSpec(form));

  const preset = (next: FormState) => {
    setForm(next);
    run(buildSpec(next));
  };

  const ready = kernelStatus === "ready";

  return (
    <Section id="generate" title={t("title")} defaultOpen={false}>
      <div className="hintline">{t("hint")}</div>

      <label className="field">
        <span>{t("baseShapeLabel")}</span>
        <select value={form.base} onChange={(e) => set("base", e.target.value as BaseShape)}>
          <option value="plate">{t("baseShapes.plate")}</option>
          <option value="block">{t("baseShapes.block")}</option>
          <option value="cylinder">{t("baseShapes.cylinder")}</option>
        </select>
      </label>

      {form.base === "plate" && (
        <>
          <NumRow label={t("fields.width")} value={form.plateWidth} onChange={num("plateWidth")} />
          <NumRow
            label={t("fields.height")}
            value={form.plateHeight}
            onChange={num("plateHeight")}
          />
          <NumRow
            label={t("fields.thickness")}
            value={form.plateThickness}
            onChange={num("plateThickness")}
          />
        </>
      )}
      {form.base === "block" && (
        <>
          <NumRow label="x" value={form.blockX} onChange={num("blockX")} />
          <NumRow label="y" value={form.blockY} onChange={num("blockY")} />
          <NumRow label="z" value={form.blockZ} onChange={num("blockZ")} />
        </>
      )}
      {form.base === "cylinder" && (
        <>
          <NumRow
            label={t("fields.diameter")}
            value={form.cylDiameter}
            onChange={num("cylDiameter")}
          />
          <NumRow label={t("fields.height")} value={form.cylHeight} onChange={num("cylHeight")} />
        </>
      )}

      <CheckRow label={t("toggles.boltPattern")} checked={form.bolt} onChange={(b) => set("bolt", b)} />
      {form.bolt && (
        <>
          <NumRow label={t("fields.cols")} value={form.boltCols} onChange={num("boltCols")} />
          <NumRow label={t("fields.rows")} value={form.boltRows} onChange={num("boltRows")} />
          <NumRow
            label={t("fields.spacingX")}
            value={form.boltSpacingX}
            onChange={num("boltSpacingX")}
          />
          <NumRow
            label={t("fields.spacingY")}
            value={form.boltSpacingY}
            onChange={num("boltSpacingY")}
          />
          <NumRow
            label={t("fields.holeDiameter")}
            value={form.boltHoleDiameter}
            onChange={num("boltHoleDiameter")}
          />
        </>
      )}

      <CheckRow label={t("toggles.centralBore")} checked={form.bore} onChange={(b) => set("bore", b)} />
      {form.bore && (
        <NumRow
          label={t("fields.diameter")}
          value={form.boreDiameter}
          onChange={num("boreDiameter")}
        />
      )}

      <CheckRow label={t("toggles.pocket")} checked={form.pocket} onChange={(b) => set("pocket", b)} />
      {form.pocket && (
        <>
          <NumRow
            label={t("fields.width")}
            value={form.pocketWidth}
            onChange={num("pocketWidth")}
          />
          <NumRow
            label={t("fields.height")}
            value={form.pocketHeight}
            onChange={num("pocketHeight")}
          />
          <NumRow label={t("fields.depth")} value={form.pocketDepth} onChange={num("pocketDepth")} />
        </>
      )}

      <CheckRow
        label={t("toggles.filletVerticalEdges")}
        checked={form.fillet}
        onChange={(b) => set("fillet", b)}
      />
      {form.fillet && (
        <NumRow label={t("fields.radius")} value={form.filletRadius} onChange={num("filletRadius")} />
      )}

      <CheckRow label={t("toggles.shell")} checked={form.shell} onChange={(b) => set("shell", b)} />
      {form.shell && (
        <NumRow
          label={t("fields.thickness")}
          value={form.shellThickness}
          onChange={num("shellThickness")}
        />
      )}

      <CheckRow
        label={t("toggles.targetVolume")}
        checked={form.targetVol}
        onChange={(b) => set("targetVol", b)}
      />
      {form.targetVol && (
        <NumRow
          label={t("fields.targetVolumeValue")}
          value={form.targetVolValue}
          onChange={num("targetVolValue")}
        />
      )}

      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" onClick={synthesize} disabled={!ready}>
          {t("synthesizeButton")}
        </button>
      </div>

      <div className="hintline" style={{ marginTop: 8 }}>
        {t("presetsLabel")}
      </div>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <button disabled={!ready} onClick={() => preset(PRESET_MOUNTING_PLATE)}>
          {t("presets.mountingPlate")}
        </button>
        <button disabled={!ready} onClick={() => preset(PRESET_ENCLOSURE)}>
          {t("presets.enclosureBase")}
        </button>
        <button disabled={!ready} onClick={() => preset(PRESET_BUSHING)}>
          {t("presets.flangedBushing")}
        </button>
      </div>

      {report && <Report report={report} />}
    </Section>
  );
}

const PRESET_MOUNTING_PLATE: FormState = {
  ...DEFAULT_FORM,
  base: "plate",
  plateWidth: 100,
  plateHeight: 60,
  plateThickness: 8,
  bolt: true,
  boltCols: 2,
  boltRows: 2,
  boltSpacingX: 80,
  boltSpacingY: 40,
  boltHoleDiameter: 6,
  fillet: true,
  filletRadius: 5,
};

const PRESET_ENCLOSURE: FormState = {
  ...DEFAULT_FORM,
  base: "block",
  blockX: 80,
  blockY: 60,
  blockZ: 30,
  shell: true,
  shellThickness: 2.5,
  bolt: true,
  boltCols: 2,
  boltRows: 2,
  boltSpacingX: 60,
  boltSpacingY: 40,
  boltHoleDiameter: 4,
};

const PRESET_BUSHING: FormState = {
  ...DEFAULT_FORM,
  base: "cylinder",
  cylDiameter: 40,
  cylHeight: 25,
  bore: true,
  boreDiameter: 18,
};

function NumRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input type="number" value={value} onChange={onChange} />
    </label>
  );
}

function CheckRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (b: boolean) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Report({
  report,
}: {
  report: NonNullable<ReturnType<import("../store/document").DocumentStore["getState"]>["lastSynthesisReport"]>;
}) {
  const t = useTranslations("editors.3d-design.synthesisPanel");
  return (
    <div className="scroll" style={{ maxHeight: 280, marginTop: 10 }}>
      <div className="section-title" style={{ padding: "6px 0" }}>
        {t("report.title")}
      </div>

      {report.steps.length > 0 && (
        <>
          <div className="hintline">{t("report.stepsLabel")}</div>
          {report.steps.map((s, i) => (
            <div key={i} className="hintline" style={{ color: "var(--text)" }}>
              • {s.message}
            </div>
          ))}
        </>
      )}

      {report.measurements.length > 0 && (
        <>
          <div className="hintline" style={{ marginTop: 6 }}>
            {t("report.measurementsLabel")}
          </div>
          {report.measurements.map((m, i) => (
            <div
              key={i}
              className="row"
              style={{ justifyContent: "space-between", padding: "2px 0" }}
            >
              <span style={{ color: "var(--text)" }}>{m.label}</span>
              <span className="row">
                <span className="hintline">
                  {round(m.target)} → {round(m.achieved)}
                </span>
                <span className={m.satisfied ? "badge good" : "badge bad"}>
                  {m.satisfied ? t("report.satisfied") : t("report.unsatisfied")}
                </span>
              </span>
            </div>
          ))}
        </>
      )}

      {report.optimizedParameters.length > 0 && (
        <>
          <div className="hintline" style={{ marginTop: 6 }}>
            {t("report.optimizedParametersLabel")}
          </div>
          {report.optimizedParameters.map((p, i) => (
            <div
              key={i}
              className="row"
              style={{ justifyContent: "space-between", padding: "2px 0" }}
            >
              <span style={{ color: "var(--text)" }}>{p.name}</span>
              <span className="hintline">{round(p.value)}</span>
            </div>
          ))}
        </>
      )}

      {report.warnings.length > 0 && (
        <>
          <div className="hintline" style={{ marginTop: 6 }}>
            {t("report.warningsLabel")}
          </div>
          {report.warnings.map((w, i) => (
            <div key={i} className="row" style={{ padding: "2px 0" }}>
              <span className="badge warn">{w}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

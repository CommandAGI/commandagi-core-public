"use client";
/**
 * A FLOW STUDY AS A TREE — the left rail of the study mode for `kind="flow"`: the part and its fluid body, the fluid,
 * where it enters (each inlet's faces and velocity) and leaves (each outlet's faces), the background block's mesh, and
 * the pressure-drop criteria. Each field is one attribute of one element of the `.study.tsx`; an edit is written into
 * the code at once (StudyEditor `patch`). Each inlet's and outlet's faces are the face chosen in the view, never
 * typed; every face neither picks is a wall.
 */
import { Icons } from "@commandagi/ui";
import { nextId, studyIds, type FacePick, type Picked, type Study } from "./model";
import { DeleteButton, FacesRow, Group, NumberField, fieldClass } from "./StudyPanel";
import { useTranslations } from "./messages";

type Patch = (update: (s: Study) => Study) => void;
const smallButton = "text-text-soft hover:bg-panel-2 hover:text-text inline-flex items-center gap-1 rounded px-2 py-1 text-[12px] disabled:cursor-not-allowed disabled:opacity-40";
const listOf = (text: string) => text.split(",").map((x) => Number(x.trim()));

export function FlowPanel({ study, canEdit, chosen, pickedCount, patch }: { study: Study; canEdit: boolean; chosen: FacePick | null; pickedCount(pick: FacePick | undefined): Picked; patch: Patch }) {
  const t = useTranslations("editors.study.panel");
  const tf = useTranslations("editors.study.flow");
  const criteria = study.criteria ?? [];
  const cells = study.flowMesh?.cells;
  const levels = study.flowMesh?.levels;
  const inlets = study.inlets ?? [], outlets = study.outlets ?? [];
  return (
    <div className="text-text flex h-full min-h-0 flex-col overflow-y-auto" data-study-panel="flow">
      <Group title={t("part")}>
        <label className="flex flex-col gap-0.5 text-[11.5px]">
          <span className="text-muted">{t("partFile")}</span>
          <input aria-label={t("partFile")} className={fieldClass} value={study.part ?? ""} disabled={!canEdit} onChange={(e) => patch((s) => ({ ...s, part: e.target.value }))} />
        </label>
        <label className="flex flex-col gap-0.5 text-[11.5px]">
          <span className="text-muted">{tf("body")}</span>
          <input aria-label={tf("body")} className={fieldClass} placeholder={tf("bodyHint")} value={study.fluid?.body ?? ""} disabled={!canEdit} onChange={(e) => patch((s) => ({ ...s, fluid: { ...s.fluid, body: e.target.value || undefined } }))} />
        </label>
      </Group>

      <Group title={tf("fluid")}>
        <NumberField label={tf("nu")} unit="m²/s" value={study.fluid?.nu} disabled={!canEdit} onCommit={(n) => n > 0 && patch((s) => ({ ...s, fluid: { ...s.fluid, nu: n } }))} />
      </Group>

      <Group title={tf("inlets")}>
        {!inlets.length && <p className="text-muted text-[12px]">{tf("noInlets")}</p>}
        {inlets.map((i) => (
          <div key={i.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`inlet#${i.id}`}>
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 text-[12.5px] font-medium">{i.id}</span>
              {canEdit && <DeleteButton t={t} what={i.id} onDelete={() => patch((s) => ({ ...s, inlets: (s.inlets ?? []).filter((x) => x.id !== i.id) }))} />}
            </div>
            <FacesRow t={t} role="inlet" pick={i.faces} picked={pickedCount(i.faces)} chosen={chosen} canEdit={canEdit} onUse={() => chosen && patch((s) => ({ ...s, inlets: (s.inlets ?? []).map((x) => (x.id === i.id ? { ...x, faces: chosen } : x)) }))} />
            <NumberField label={tf("velocityOf", { id: i.id })} unit="m/s" value={i.velocity} disabled={!canEdit} onCommit={(n) => n > 0 && patch((s) => ({ ...s, inlets: (s.inlets ?? []).map((x) => (x.id === i.id ? { ...x, velocity: n } : x)) }))} />
          </div>
        ))}
      </Group>

      <Group title={tf("outlets")}>
        {!outlets.length && <p className="text-muted text-[12px]">{tf("noOutlets")}</p>}
        {outlets.map((o) => (
          <div key={o.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`outlet#${o.id}`}>
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 text-[12.5px] font-medium">{o.id}</span>
              {canEdit && <DeleteButton t={t} what={o.id} onDelete={() => patch((s) => ({ ...s, outlets: (s.outlets ?? []).filter((x) => x.id !== o.id) }))} />}
            </div>
            <FacesRow t={t} role="outlet" pick={o.faces} picked={pickedCount(o.faces)} chosen={chosen} canEdit={canEdit} onUse={() => chosen && patch((s) => ({ ...s, outlets: (s.outlets ?? []).map((x) => (x.id === o.id ? { ...x, faces: chosen } : x)) }))} />
          </div>
        ))}
        <p className="text-muted text-[11px]">{tf("wallsAreTheRest")}</p>
      </Group>

      <Group title={t("mesh")}>
        <label className="flex flex-col gap-0.5 text-[11.5px]">
          <span className="text-muted">{tf("cells")}</span>
          <input
            aria-label={tf("cells")}
            className={fieldClass}
            placeholder={tf("cellsHint")}
            defaultValue={cells?.join(", ") ?? ""}
            key={cells?.join(",") ?? ""}
            disabled={!canEdit}
            onBlur={(e) => {
              const v = listOf(e.target.value);
              if (v.length === 3 && v.every((n) => Number.isInteger(n) && n > 0)) patch((s) => ({ ...s, flowMesh: { ...s.flowMesh, cells: v } }));
            }}
          />
        </label>
        <p className="text-muted text-[11px]">{levels ? tf("levelsAre", { levels: levels.join(", ") }) : tf("levelsAssumed")}</p>
      </Group>

      <Group
        title={t("criteria")}
        action={
          canEdit && (
            <button type="button" className={smallButton} onClick={() => patch((s) => ({ ...s, criteria: [...(s.criteria ?? []), { id: nextId("criterion", studyIds(s)), quantity: "pressureDrop", limit: 1 }] }))}>
              <Icons.Plus className="h-3.5 w-3.5" /> {t("addCriterion")}
            </button>
          )
        }
      >
        {!criteria.length && <p className="text-muted text-[12px]">{t("noCriteria")}</p>}
        {criteria.map((c) => (
          <div key={c.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`criterion#${c.id}`}>
            <span className="text-[12.5px] font-medium">{c.id}: pressureDrop</span>
            <NumberField label={t("limitOf", { id: c.id })} unit="m²/s²" value={typeof c.limit === "number" ? c.limit : undefined} disabled={!canEdit} onCommit={(n) => patch((s) => ({ ...s, criteria: (s.criteria ?? []).map((x) => (x.id === c.id ? { ...x, limit: n } : x)) }))} />
          </div>
        ))}
      </Group>
    </div>
  );
}

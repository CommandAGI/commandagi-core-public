"use client";
/**
 * THE STUDY AS A TREE — the left rail of the study mode: the part, the material, what holds the part (fixtures), what
 * loads it (load cases and their forces and pressures), the mesh and the criteria. Each field is one attribute of one
 * element of the `.study.tsx`: an edit here is written into the code at once (StudyEditor `patch`).
 *
 * A fixture's or a load's faces are the face chosen in the view ("Use the chosen face"), never typed: a pick names the
 * face by its outward normal and a point on it, which the fea kernel finds on the part it meshes.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Icons } from "@commandagi/ui";
import { CRITERION_QUANTITIES, nextId, refineFor, studyIds, type Criterion, type FacePick, type Load, type Picked, type Study, type Vec3 } from "./model";
import { ROLE_COLORS, type FaceRole } from "./StudyView";
import { useTranslations } from "./messages";

type T = ReturnType<typeof useTranslations>;
type Patch = (update: (s: Study) => Study) => void;

export const fieldClass = "border-line bg-panel text-text w-full min-w-0 rounded border px-2 py-1 text-[12.5px] disabled:opacity-60";
const smallButton = "text-text-soft hover:bg-panel-2 hover:text-text inline-flex items-center gap-1 rounded px-2 py-1 text-[12px] disabled:cursor-not-allowed disabled:opacity-40";

export function Group({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="border-line border-b px-3 py-2.5" aria-label={title}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h3 className="text-muted text-[11px] font-semibold tracking-wide uppercase">{title}</h3>
        {action}
      </div>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}

/** A number typed as a person types: each keystroke that reads as a number is an edit; anything else waits. */
export function NumberField({ label, value, onCommit, disabled, unit }: { label: string; value: number | undefined; onCommit(n: number): void; disabled?: boolean; unit?: string }) {
  const [draft, setDraft] = useState(value === undefined ? "" : String(value));
  useEffect(() => {
    setDraft((d) => (Number(d) === value && d.trim() !== "" ? d : value === undefined ? "" : String(value)));
  }, [value]);
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[11.5px]">
      <span className="text-muted">
        {label}
        {unit ? <span className="text-muted/70"> ({unit})</span> : null}
      </span>
      <input
        aria-label={label}
        className={fieldClass}
        inputMode="decimal"
        value={draft}
        disabled={disabled}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== "" && Number.isFinite(n)) onCommit(n);
        }}
      />
    </label>
  );
}

export function FacesRow({ t, pick, picked, chosen, canEdit, onUse, role }: { t: T; pick: FacePick | undefined; picked: Picked; chosen: FacePick | null; canEdit: boolean; onUse(): void; role: FaceRole }) {
  const refused = picked && "refused" in picked ? picked.refused : null;
  const count = picked && "count" in picked ? picked.count : null;
  return (
    <div className="flex items-center gap-2 text-[12px]">
      <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: ROLE_COLORS[role] }} />
      <span className={pick && !refused && count !== 0 ? "text-text-soft min-w-0 flex-1" : "text-bad min-w-0 flex-1"} data-faces={count ?? ""} {...(refused ? { "data-pick-refused": "" } : {})}>
        {!pick ? t("noFaces") : refused ? t("pickRefused", { reason: refused }) : count === null ? t("facesAsking") : t("faces", { count })}
      </span>
      {canEdit && (
        <button type="button" className={smallButton} disabled={!chosen} onClick={onUse} title={chosen ? undefined : t("chooseAFaceFirst")}>
          <Icons.Crosshair className="h-3.5 w-3.5" /> {t("useChosenFace")}
        </button>
      )}
    </div>
  );
}

export function DeleteButton({ t, onDelete, what }: { t: T; onDelete(): void; what: string }) {
  return (
    <button type="button" className="text-muted hover:text-bad shrink-0 rounded p-1" aria-label={t("delete", { what })} title={t("delete", { what })} onClick={onDelete}>
      <Icons.X className="h-3.5 w-3.5" />
    </button>
  );
}

const total = (l: Load): Vec3 => (l.type === "force" && Array.isArray(l.total) ? l.total : [0, 0, 0]);

/**
 * What the material group says under the ν field: which value a run uses, and from where. A study that states its own
 * ν runs on it, so the row is named only when it disagrees (the `material` check reports the same disagreement); a
 * study that states none runs on the grade's row, so the number and its table are said here, and what is missing when
 * the row (or the grade) is not there. → the sentence, or null when there is nothing to add.
 */
export function materialPoissonNote(
  grade: string | undefined,
  stated: number | undefined,
  row: { poissonsRatio?: number; table: string } | null,
  t: T,
): string | null {
  if (!grade) return null;
  if (!row) return t("noGradeRow", { grade });
  if (stated === undefined) return row.poissonsRatio === undefined ? t("noRowPoisson", { grade }) : t("poissonFromTable", { nu: row.poissonsRatio, table: row.table });
  if (row.poissonsRatio !== undefined && row.poissonsRatio !== stated) return t("poissonTableDiffers", { nu: row.poissonsRatio, table: row.table });
  return null;
}

export function StudyPanel({
  study,
  canEdit,
  grades,
  material,
  chosen,
  pickedCount,
  patch,
}: {
  study: Study;
  canEdit: boolean;
  /** The material grades of the tables along the study's folder, nearest first. */
  grades: string[];
  /** The row the study's grade names in those tables (the first table with that id), or null. */
  material: { poissonsRatio?: number; table: string } | null;
  /** The face chosen in the view, as a pick. */
  chosen: FacePick | null;
  /** What the 3D kernel answered for a pick: how many faces it finds, or why it refuses it; null while it is asked. */
  pickedCount(pick: FacePick | undefined): Picked;
  patch: Patch;
}) {
  const t = useTranslations("editors.study.panel");
  const fixtures = study.fixtures ?? [];
  const cases = study.loadCases ?? [];
  const criteria = study.criteria ?? [];
  const levels = study.mesh?.refine?.length ?? 0;
  const note = materialPoissonNote(study.material?.grade, study.material?.poisson, material, t);

  const setLoad = (caseId: string, loadId: string, update: (l: Load) => Load) =>
    patch((s) => ({ ...s, loadCases: (s.loadCases ?? []).map((c) => (c.id !== caseId ? c : { ...c, loads: (c.loads ?? []).map((l) => (l.id === loadId ? update(l) : l)) })) }));
  const setCriterion = (id: string, update: (c: Criterion) => Criterion) => patch((s) => ({ ...s, criteria: (s.criteria ?? []).map((c) => (c.id === id ? update(c) : c)) }));

  return (
    <div className="text-text flex h-full min-h-0 flex-col overflow-y-auto" data-study-panel="">
      <Group title={t("part")}>
        <label className="flex flex-col gap-0.5 text-[11.5px]">
          <span className="text-muted">{t("partFile")}</span>
          <input aria-label={t("partFile")} className={fieldClass} value={study.part ?? ""} disabled={!canEdit} onChange={(e) => patch((s) => ({ ...s, part: e.target.value }))} />
        </label>
      </Group>

      <Group title={t("material")}>
        <label className="flex flex-col gap-0.5 text-[11.5px]">
          <span className="text-muted">{t("grade")}</span>
          <input
            aria-label={t("grade")}
            className={fieldClass}
            list="study-grades"
            value={study.material?.grade ?? ""}
            disabled={!canEdit}
            onChange={(e) => patch((s) => ({ ...s, material: { ...s.material, grade: e.target.value } }))}
          />
          <datalist id="study-grades">
            {grades.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </label>
        <NumberField label={t("poisson")} value={study.material?.poisson} disabled={!canEdit} onCommit={(n) => patch((s) => ({ ...s, material: { ...s.material, poisson: n } }))} />
        {note ? (
          <p className="text-muted text-[11.5px] leading-4" data-material-nu={material?.poissonsRatio ?? ""}>
            {note}
          </p>
        ) : null}
      </Group>

      <Group
        title={t("fixtures")}
        action={
          canEdit && (
            <button type="button" className={smallButton} onClick={() => patch((s) => ({ ...s, fixtures: [...(s.fixtures ?? []), { id: nextId("fixture", studyIds(s)), type: "fixed", ...(chosen ? { faces: chosen } : {}) }] }))}>
              <Icons.Plus className="h-3.5 w-3.5" /> {t("addFixture")}
            </button>
          )
        }
      >
        {!fixtures.length && <p className="text-muted text-[12px]">{t("noFixtures")}</p>}
        {fixtures.map((f) => (
          <div key={f.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`fixture#${f.id}`}>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{f.id}</span>
              <select
                aria-label={t("fixtureType", { id: f.id })}
                className="border-line bg-panel text-text w-28 shrink-0 rounded border px-2 py-1 text-[12.5px] disabled:opacity-60"
                value={f.type}
                disabled={!canEdit}
                onChange={(e) => patch((s) => ({ ...s, fixtures: (s.fixtures ?? []).map((x) => (x.id === f.id ? { ...x, type: e.target.value } : x)) }))}
              >
                <option value="fixed">{t("fixed")}</option>
                <option value="roller">{t("roller")}</option>
              </select>
              {canEdit && <DeleteButton t={t} what={f.id} onDelete={() => patch((s) => ({ ...s, fixtures: (s.fixtures ?? []).filter((x) => x.id !== f.id) }))} />}
            </div>
            <FacesRow
              t={t}
              role="fixture"
              pick={f.faces}
              picked={pickedCount(f.faces)}
              chosen={chosen}
              canEdit={canEdit}
              onUse={() => chosen && patch((s) => ({ ...s, fixtures: (s.fixtures ?? []).map((x) => (x.id === f.id ? { ...x, faces: chosen } : x)) }))}
            />
          </div>
        ))}
      </Group>

      <Group
        title={t("loadCases")}
        action={
          canEdit && (
            <button type="button" className={smallButton} onClick={() => patch((s) => ({ ...s, loadCases: [...(s.loadCases ?? []), { id: nextId("case", studyIds(s)) }] }))}>
              <Icons.Plus className="h-3.5 w-3.5" /> {t("addLoadCase")}
            </button>
          )
        }
      >
        {!cases.length && <p className="text-muted text-[12px]">{t("noLoadCases")}</p>}
        {cases.map((c) => (
          <div key={c.id} className="border-line flex flex-col gap-1.5 rounded border p-2" data-record={`loadCase#${c.id}`}>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{c.id}</span>
              {canEdit && <DeleteButton t={t} what={c.id} onDelete={() => patch((s) => ({ ...s, loadCases: (s.loadCases ?? []).filter((x) => x.id !== c.id) }))} />}
            </div>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-1">
                <button type="button" className={smallButton} onClick={() => patch((s) => addLoad(s, c.id, "force", chosen))}>
                  <Icons.Plus className="h-3.5 w-3.5" /> {t("addForce")}
                </button>
                <button type="button" className={smallButton} onClick={() => patch((s) => addLoad(s, c.id, "pressure", chosen))}>
                  <Icons.Plus className="h-3.5 w-3.5" /> {t("addPressure")}
                </button>
              </div>
            )}
            {!(c.loads ?? []).length && <p className="text-muted text-[12px]">{t("noLoads")}</p>}
            {(c.loads ?? []).map((l) => (
              <div key={l.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`${l.type}#${l.id}`}>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                    {l.id} · {l.type === "force" ? t("force") : t("pressure")}
                  </span>
                  {canEdit && <DeleteButton t={t} what={l.id} onDelete={() => patch((s) => ({ ...s, loadCases: (s.loadCases ?? []).map((x) => (x.id === c.id ? { ...x, loads: (x.loads ?? []).filter((y) => y.id !== l.id) } : x)) }))} />}
                </div>
                {l.type === "force" ? (
                  <div className="flex gap-1.5">
                    {(["Fx", "Fy", "Fz"] as const).map((axis, i) => (
                      <NumberField
                        key={axis}
                        label={axis}
                        unit="N"
                        value={total(l)[i]}
                        disabled={!canEdit}
                        onCommit={(n) => setLoad(c.id, l.id, (x) => ({ ...x, total: total(x).map((v, j) => (j === i ? n : v)) as Vec3 }))}
                      />
                    ))}
                  </div>
                ) : (
                  <NumberField label={t("pressureValue")} unit="MPa" value={l.value} disabled={!canEdit} onCommit={(n) => setLoad(c.id, l.id, (x) => ({ ...x, value: n }))} />
                )}
                <FacesRow t={t} role="load" pick={l.faces} picked={pickedCount(l.faces)} chosen={chosen} canEdit={canEdit} onUse={() => chosen && setLoad(c.id, l.id, (x) => ({ ...x, faces: chosen }))} />
              </div>
            ))}
          </div>
        ))}
      </Group>

      <Group title={t("mesh")}>
        <div className="flex gap-1.5">
          <NumberField label={t("size")} unit="mm" value={study.mesh?.size} disabled={!canEdit} onCommit={(n) => patch((s) => ({ ...s, mesh: { ...s.mesh, size: n } }))} />
          <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[11.5px]">
            <span className="text-muted">{t("order")}</span>
            <select aria-label={t("order")} className={fieldClass} value={String(study.mesh?.order ?? "")} disabled={!canEdit} onChange={(e) => patch((s) => ({ ...s, mesh: { ...s.mesh, order: Number(e.target.value) } }))}>
              {study.mesh?.order === undefined && <option value="">—</option>}
              <option value="2">{t("quadratic")}</option>
              <option value="1">{t("linear")}</option>
            </select>
          </label>
          <NumberField label={t("levels")} value={levels || undefined} disabled={!canEdit} onCommit={(n) => n >= 1 && n <= 6 && patch((s) => ({ ...s, mesh: { ...s.mesh, refine: refineFor(n) } }))} />
        </div>
        {study.mesh?.refine && <p className="text-muted text-[11.5px]">{t("refineIs", { refine: study.mesh.refine.join(", ") })}</p>}
      </Group>

      <Group
        title={t("criteria")}
        action={
          canEdit && (
            <button type="button" className={smallButton} onClick={() => patch((s) => ({ ...s, criteria: [...(s.criteria ?? []), { id: nextId("criterion", studyIds(s)), quantity: "vonMises.max", limit: "yield / 1.5" }] }))}>
              <Icons.Plus className="h-3.5 w-3.5" /> {t("addCriterion")}
            </button>
          )
        }
      >
        {!criteria.length && <p className="text-muted text-[12px]">{t("noCriteria")}</p>}
        {criteria.map((c) => (
          <div key={c.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`criterion#${c.id}`}>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{c.id}</span>
              {canEdit && <DeleteButton t={t} what={c.id} onDelete={() => patch((s) => ({ ...s, criteria: (s.criteria ?? []).filter((x) => x.id !== c.id) }))} />}
            </div>
            <div className="flex gap-1.5">
              <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[11.5px]">
                <span className="text-muted">{t("quantity")}</span>
                <select aria-label={t("quantityOf", { id: c.id })} className={fieldClass} value={c.quantity} disabled={!canEdit} onChange={(e) => setCriterion(c.id, (x) => ({ ...x, quantity: e.target.value }))}>
                  {CRITERION_QUANTITIES.map((q) => (
                    <option key={q} value={q}>
                      {q}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[11.5px]">
                <span className="text-muted">{t("limit")}</span>
                <input
                  aria-label={t("limitOf", { id: c.id })}
                  className={fieldClass}
                  value={String(c.limit ?? "")}
                  disabled={!canEdit}
                  onChange={(e) => {
                    const v = e.target.value, n = Number(v);
                    setCriterion(c.id, (x) => ({ ...x, limit: v.trim() !== "" && Number.isFinite(n) ? n : v }));
                  }}
                />
              </label>
            </div>
            <p className="text-muted text-[11px]">{t("limitHint")}</p>
          </div>
        ))}
      </Group>
    </div>
  );
}

/** A load added to load case `caseId` (on the face chosen, when one is). A force starts at zero: the person says it. */
export function addLoad(s: Study, caseId: string, type: Load["type"], faces: FacePick | null): Study {
  const id = nextId(type, studyIds(s));
  const load: Load = type === "force" ? { type, id, ...(faces ? { faces } : {}), total: [0, 0, 0] } : { type, id, ...(faces ? { faces } : {}), value: 0 };
  return { ...s, loadCases: (s.loadCases ?? []).map((c) => (c.id === caseId ? { ...c, loads: [...(c.loads ?? []), load] } : c)) };
}

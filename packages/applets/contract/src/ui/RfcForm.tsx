/**
 * An RFC being written: a question and the options that would change the law (or replace the engine). The draft IS
 * the `.rfc.tsx` file — every edit goes through `onChange`, and the editor writes it into the code. The status quo is
 * always an option and is added by the contract. The contract checks every option against the kernel when the RFC
 * opens and refuses with the article it would breach; this form only gathers what the person means.
 */
import { useTranslations } from "./intl";
import { Button, Chip, Input, Select, Textarea } from "@commandagi/ui";
import type { LawChange, LawParameters, Modality, ProtectedInterest } from "@commandagi/primitives/contract";
import type { Refusal } from "./api";
import { Refusals } from "./Refusals";
import { blankChange, blankOption, UNIQUENESS, type ChangeDraft, type OptionDraft, type RfcDraft } from "./files";
import { PARAMETER_KEYS, parameterUnit } from "./words";
import { codeLocks } from "./code-locks";

type Op = LawChange["op"];
const OPS: Op[] = ["set_parameter", "add_duty", "amend_duty", "repeal_duty", "recognize_people", "unrecognize_people", "set_evidence_modalities"];
const MEDIA: Modality[] = ["text", "image", "audio", "video", "file"];

export function RfcForm({
  draft,
  onChange,
  onSubmit,
  pending,
  refusals,
  dutyIds,
  interests,
  depositLabel,
  readOnly,
  locked,
}: {
  draft: RfcDraft;
  onChange: (d: RfcDraft) => void;
  onSubmit: () => void;
  pending: boolean;
  refusals: Refusal[];
  dutyIds: string[];
  interests: ProtectedInterest[];
  depositLabel: string | null;
  readOnly: boolean;
  /** Why the field at a draft path cannot be edited here (the code computes it), or null. */
  locked?: (path: string) => string | null;
}) {
  const t = useTranslations("app.contract.rfcForm");
  const { lock, choose, fixed } = codeLocks(locked);
  const p = useTranslations("app.contract.lawParams");
  const it = useTranslations("app.contract.interests");
  const { options } = draft;
  const set = (patch: Partial<RfcDraft>) => onChange({ ...draft, ...patch });
  const setOption = (i: number, patch: Partial<OptionDraft>) => set({ options: options.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
  const setChange = (i: number, k: number, patch: Partial<ChangeDraft>) =>
    set({ options: options.map((o, j) => (j === i ? { ...o, changes: o.changes.map((c, m) => (m === k ? { ...c, ...patch } : c)) } : o)) });

  const interestChips = (c: ChangeDraft, i: number, k: number) => (
    <div className="flex flex-wrap gap-1.5">
      {interests.map((x) => (
        <Chip {...choose(`options/${i}/changes/${k}/protects`)} key={x} selected={c.protects.includes(x)} onClick={() => setChange(i, k, { protects: c.protects.includes(x) ? c.protects.filter((y) => y !== x) : [...c.protects, x] })}>
          {it(`${x}`)}
        </Chip>
      ))}
    </div>
  );

  return (
    <fieldset disabled={readOnly} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-text-strong">{t("title")}</span>
        <Input {...lock("title")} value={draft.title} onChange={(e) => set({ title: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-text-strong">{t("body")}</span>
        <Textarea {...lock("body")} value={draft.body} onChange={(e) => set({ body: e.target.value })} rows={5} />
      </label>
      <div className="flex gap-2">
        {(["deliberative", "binding_score"] as const).map((procedure) => <Chip {...choose("procedure")} key={procedure} selected={draft.procedure === procedure} onClick={() => set({ procedure })}>{t(`procedure.${procedure}`)}</Chip>)}
      </div>
      <p className="text-text-soft text-sm">{t("procedureNote")}</p>
      <div className="flex gap-2">
        <Chip {...choose("target")} selected={draft.target === "law"} onClick={() => set({ target: "law" })}>{t("targetLaw")}</Chip>
        <Chip {...choose("target")} selected={draft.target === "engine"} onClick={() => set({ target: "engine" })}>{t("targetEngine")}</Chip>
      </div>

      {draft.target === "engine" ? (
        <div className="flex flex-col gap-2">
          <Input {...lock("options/0/title")} value={options[0]?.title ?? ""} onChange={(e) => setOption(0, { title: e.target.value })} placeholder={t("optionTitle")} aria-label={t("optionTitle")} />
          <p className="text-text-soft text-sm">{t("engineNote")}</p>
          <Textarea {...lock("engineJson")} value={draft.engineJson} onChange={(e) => set({ engineJson: e.target.value })} rows={12} className="font-mono text-xs" aria-label={t("engineJson")} />
        </div>
      ) : (
        options.map((o, i) => (
          <fieldset key={i} className="border-line flex flex-col gap-3 rounded-xl border px-4 py-3">
            <legend className="text-text-strong px-1 text-sm font-medium">{t("optionN", { n: i + 1 })}</legend>
            <Input {...lock(`options/${i}/title`)} value={o.title} onChange={(e) => setOption(i, { title: e.target.value })} placeholder={t("optionTitle")} aria-label={t("optionTitle")} />
            <Input {...lock(`options/${i}/summary`)} value={o.summary} onChange={(e) => setOption(i, { summary: e.target.value })} placeholder={t("optionSummary")} aria-label={t("optionSummary")} />
            {o.changes.map((c, k) => (
              <div key={k} className="bg-panel-2 flex flex-col gap-2 rounded-lg p-3">
                <Select disabled={fixed(`options/${i}/changes/${k}/op`)} value={c.op} onChange={(v) => setChange(i, k, { op: v as Op })} options={OPS.map((op) => ({ value: op, label: t(`op.${op}`) }))} placeholder={t("chooseChange")} />
                {c.op === "set_parameter" ? (
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Select disabled={fixed(`options/${i}/changes/${k}/key`)} value={c.key} onChange={(v) => setChange(i, k, { key: v as keyof LawParameters })} options={PARAMETER_KEYS.map((key) => ({ value: key, label: p(`${key}`) }))} placeholder={t("chooseParameter")} />
                    <Input {...lock(`options/${i}/changes/${k}/value`)} inputMode="numeric" value={c.value} onChange={(e) => setChange(i, k, { value: e.target.value.replace(/[^0-9-]/g, "") })} aria-label={t("value")} placeholder={t(`unit.${parameterUnit(c.key)}`)} />
                  </div>
                ) : null}
                {c.op === "repeal_duty" ? (
                  <Select disabled={fixed(`options/${i}/changes/${k}/dutyId`)} value={c.dutyId} onChange={(v) => setChange(i, k, { dutyId: v })} options={dutyIds.map((id) => ({ value: id, label: id }))} placeholder={t("chooseDuty")} />
                ) : null}
                {c.op === "add_duty" || c.op === "amend_duty" ? (
                  <>
                    {c.op === "amend_duty" ? (
                      <Select disabled={fixed(`options/${i}/changes/${k}/dutyId`)} value={c.dutyId} onChange={(v) => setChange(i, k, { dutyId: v })} options={dutyIds.map((id) => ({ value: id, label: id }))} placeholder={t("chooseDuty")} />
                    ) : (
                      <Input {...lock(`options/${i}/changes/${k}/dutyId`)} value={c.dutyId} onChange={(e) => setChange(i, k, { dutyId: e.target.value })} placeholder={t("dutyId")} aria-label={t("dutyId")} />
                    )}
                    <Input {...lock(`options/${i}/changes/${k}/title`)} value={c.title} onChange={(e) => setChange(i, k, { title: e.target.value })} placeholder={t("dutyTitle")} aria-label={t("dutyTitle")} />
                    <Textarea {...lock(`options/${i}/changes/${k}/text`)} value={c.text} onChange={(e) => setChange(i, k, { text: e.target.value })} rows={3} placeholder={t("dutyText")} aria-label={t("dutyText")} />
                    <p className="text-text-soft text-xs">{t("protects")}</p>
                    {interestChips(c, i, k)}
                    <Input {...lock(`options/${i}/changes/${k}/harm`)} value={c.harm} onChange={(e) => setChange(i, k, { harm: e.target.value })} placeholder={t("harm")} aria-label={t("harm")} />
                    <Textarea {...lock(`options/${i}/changes/${k}/elements`)} value={c.elements} onChange={(e) => setChange(i, k, { elements: e.target.value })} rows={3} placeholder={t("elements")} aria-label={t("elements")} />
                    <Chip {...choose(`options/${i}/changes/${k}/criminal`)} selected={c.criminal} onClick={() => setChange(i, k, { criminal: !c.criminal })}>{t("criminal")}</Chip>
                  </>
                ) : null}
                {c.op === "set_evidence_modalities" ? (
                  <>
                    <p className="text-text-soft text-xs">{t("modalitiesNote")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {MEDIA.map((m) => (
                        <Chip
                          {...choose(`options/${i}/changes/${k}/modalities`)}
                          key={m}
                          selected={c.modalities.includes(m)}
                          onClick={() => m !== "text" && setChange(i, k, { modalities: c.modalities.includes(m) ? c.modalities.filter((x) => x !== m) : [...c.modalities, m] })}
                        >
                          {m}
                        </Chip>
                      ))}
                    </div>
                  </>
                ) : null}
                {c.op === "recognize_people" || c.op === "unrecognize_people" ? (
                  <Input {...lock(`options/${i}/changes/${k}/kind`)} value={c.kind} onChange={(e) => setChange(i, k, { kind: e.target.value })} placeholder={t("kind")} aria-label={t("kind")} />
                ) : null}
                {c.op === "recognize_people" ? (
                  <>
                    <Select disabled={fixed(`options/${i}/changes/${k}/uniqueness`)} value={c.uniqueness} onChange={(v) => setChange(i, k, { uniqueness: v as ChangeDraft["uniqueness"] })} options={UNIQUENESS.map((u) => ({ value: u, label: t(`uniqueness.${u}`) }))} placeholder={t("chooseUniqueness")} />
                    <Input {...lock(`options/${i}/changes/${k}/issuers`)} value={c.issuers} onChange={(e) => setChange(i, k, { issuers: e.target.value })} placeholder={t("issuers")} aria-label={t("issuers")} />
                  </>
                ) : null}
                {o.changes.length > 1 ? (
                  <Button size="sm" variant="ghost" onClick={() => setOption(i, { changes: o.changes.filter((_, m) => m !== k) })}>{t("removeChange")}</Button>
                ) : null}
              </div>
            ))}
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setOption(i, { changes: [...o.changes, blankChange()] })}>{t("addChange")}</Button>
              {options.length > 1 ? <Button size="sm" variant="ghost" onClick={() => set({ options: options.filter((_, j) => j !== i) })}>{t("removeOption")}</Button> : null}
            </div>
          </fieldset>
        ))
      )}
      {draft.target === "law" ? (
        <Button size="sm" variant="secondary" className="self-start" onClick={() => set({ options: [...options, blankOption()] })}>{t("addOption")}</Button>
      ) : null}

      {depositLabel ? <p className="text-text-soft text-sm">{t("depositNote", { deposit: depositLabel })}</p> : null}
      <Refusals refusals={refusals} />
      <Button className="self-start" disabled={readOnly || pending || !draft.title.trim() || !draft.body.trim()} onClick={onSubmit}>{t("submit")}</Button>
    </fieldset>
  );
}

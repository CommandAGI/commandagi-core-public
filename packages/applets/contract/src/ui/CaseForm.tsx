/**
 * A case being written. The draft IS the `.case.tsx` file. The claimant is whoever is signed in; filing for someone who
 * cannot is `filed for`, never acting as them. The duty is a law duty (judged under the law in force when the act
 * happened), a kernel article, or an agreement the respondent accepted. The form applies the kernel's remedy limits
 * before sending; the contract applies them again and is the one that decides.
 */
import type { ReactNode } from "react";
import { useTranslations } from "./intl";
import { Button, Chip, Input, Select, Textarea } from "@commandagi/ui";
import type { LawParameters, ProtectedInterest } from "@commandagi/primitives/contract";
import type { Refusal } from "./api";
import { Refusals } from "./Refusals";
import { MediaAttach } from "./MediaAttach";
import { StreamAttach, type FolderFiles } from "./StreamAttach";
import { blankHarm, harmRowsOf, reliefRowsOf, streamProblem, type CaseDraft, type HarmDraft, type MediaPart, type ReliefDraft } from "./files";
import { reliefKindsFor, reliefProblems, type RemedyKind } from "./words";
import { codeLocks } from "./code-locks";

export function CaseForm({
  draft,
  onChange,
  onSubmit,
  pending,
  refusals,
  duties,
  articles,
  interests,
  limits,
  readOnly,
  files,
  locked,
}: {
  files: FolderFiles | null;
  draft: CaseDraft;
  onChange: (d: CaseDraft) => void;
  onSubmit: () => void;
  pending: boolean;
  refusals: Refusal[];
  duties: Array<{ id: string; title: string; criminal: boolean }>;
  articles: Array<{ id: string; title: string }>;
  interests: ProtectedInterest[];
  limits: Pick<LawParameters, "penaltyMultiplePermille" | "exclusionMaxMs"> | null;
  readOnly: boolean;
  /** Why the field at a draft path cannot be edited here (the code computes it), or null. */
  locked?: (path: string) => string | null;
}) {
  const t = useTranslations("app.contract.caseForm");
  const { lock, choose, fixed } = codeLocks(locked);
  const it = useTranslations("app.contract.interests");
  const rk = useTranslations("app.contract.remedyKinds");
  const d = draft;
  const set = (patch: Partial<CaseDraft>) => onChange({ ...d, ...patch });
  const setRow = (i: number, patch: Partial<ReliefDraft>) => set({ relief: d.relief.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const setHarm = (i: number, patch: Partial<HarmDraft>) => {
    const before = d.harms[i]!.id;
    const harms = d.harms.map((h, j) => (j === i ? { ...h, ...patch } : h));
    // A renamed harm item stays cited by the remedies that named it.
    const relief = patch.id !== undefined ? d.relief.map((r) => ({ ...r, harmIds: r.harmIds.map((x) => (x === before ? patch.id! : x)) })) : d.relief;
    set({ harms, relief });
  };
  const kinds = reliefKindsFor(d.criminal);
  const stored = d.media.filter((p): p is MediaPart => p.type === "ref");
  const streamsReady = d.media.every((p) => p.type !== "stream" || !streamProblem(p));
  const problems = limits ? reliefProblems(harmRowsOf(d), reliefRowsOf(d), d.criminal, limits) : [];
  const single = (k: RemedyKind) => k === "restitution" || k === "compensation";
  const field = (label: string, el: ReactNode) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-text-strong">{label}</span>
      {el}
    </label>
  );

  return (
    <fieldset disabled={readOnly} className="flex flex-col gap-4">
      <p className="text-text-soft text-sm">{t("note")}</p>
      {field(t("respondent"), <Input {...lock("respondent")} value={d.respondent} onChange={(e) => set({ respondent: e.target.value })} />)}
      {field(t("filedFor"), <Input {...lock("filedFor")} value={d.filedFor} onChange={(e) => set({ filedFor: e.target.value })} placeholder={t("filedForHint")} />)}
      <div className="flex gap-2">
        <Chip {...choose("criminal")} selected={!d.criminal} onClick={() => set({ criminal: false })}>{t("civil")}</Chip>
        <Chip {...choose("criminal")} selected={d.criminal} onClick={() => set({ criminal: true })}>{t("criminal")}</Chip>
      </div>
      {d.criminal ? <p className="text-muted text-xs">{t("criminalNote")}</p> : null}

      <div className="flex flex-wrap gap-2">
        {(["law", "kernel", "agreement"] as const).map((s) => (
          <Chip {...choose("source")} key={s} selected={d.source === s} onClick={() => set({ source: s })}>{t(`source.${s}`)}</Chip>
        ))}
      </div>
      {d.source === "law" ? (
        <Select disabled={fixed("dutyId")} value={d.dutyId} onChange={(v) => set({ dutyId: v })} options={duties.map((x) => ({ value: x.id, label: `${x.title} (${x.id})` }))} placeholder={t("chooseDuty")} />
      ) : null}
      {d.source === "kernel" ? (
        <Select disabled={fixed("article")} value={d.article} onChange={(v) => set({ article: v })} options={articles.map((a) => ({ value: a.id, label: `${a.id}. ${a.title}` }))} placeholder={t("chooseArticle")} />
      ) : null}
      {d.source === "agreement" ? (
        <>
          {field(t("agreementId"), <Input {...lock("agreementId")} value={d.agreementId} onChange={(e) => set({ agreementId: e.target.value })} />)}
          {field(t("term"), <Input {...lock("term")} value={d.term} onChange={(e) => set({ term: e.target.value })} />)}
        </>
      ) : null}

      {field(t("act"), <Textarea {...lock("act")} value={d.act} onChange={(e) => set({ act: e.target.value })} rows={3} />)}
      {field(t("actDate"), <Input {...lock("actDate")} type="date" value={d.actDate} onChange={(e) => set({ actDate: e.target.value })} />)}

      <p className="text-text-strong text-sm">{t("harmTitle")}</p>
      <p className="text-muted text-xs">{t("harmNote")}</p>
      {d.harms.map((h, i) => (
        <div key={i} className="bg-panel-2 flex flex-col gap-2 rounded-lg p-3">
          <Input {...lock(`harms/${i}/id`)} value={h.id} onChange={(e) => setHarm(i, { id: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") })} placeholder={t("harmId")} aria-label={t("harmId")} />
          <Select disabled={fixed(`harms/${i}/interest`)} value={h.interest} onChange={(v) => setHarm(i, { interest: v as ProtectedInterest })} options={interests.map((x) => ({ value: x, label: it(`${x}`) }))} placeholder={t("chooseInterest")} />
          <Input {...lock(`harms/${i}/description`)} value={h.description} onChange={(e) => setHarm(i, { description: e.target.value })} placeholder={t("harm")} aria-label={t("harm")} />
          <Input {...lock(`harms/${i}/amount`)} inputMode="decimal" value={h.amount} onChange={(e) => setHarm(i, { amount: e.target.value })} placeholder={t("harmAmount")} aria-label={t("harmAmount")} />
          {d.harms.length > 1 ? (
            <Button size="sm" variant="ghost" onClick={() => set({ harms: d.harms.filter((_, j) => j !== i), relief: d.relief.map((r) => ({ ...r, harmIds: r.harmIds.filter((x) => x !== h.id) })) })}>
              {t("removeHarm")}
            </Button>
          ) : null}
        </div>
      ))}
      <Button size="sm" variant="secondary" className="self-start" onClick={() => set({ harms: [...d.harms, blankHarm(d.harms.length)] })}>{t("addHarm")}</Button>

      <p className="text-text-strong text-sm">{t("reliefTitle")}</p>
      {d.relief.map((r, i) => (
        <div key={i} className="bg-panel-2 flex flex-col gap-2 rounded-lg p-3">
          <Select
            disabled={fixed(`relief/${i}/kind`)}
            value={r.kind}
            onChange={(v) => setRow(i, { kind: v as RemedyKind, harmIds: single(v as RemedyKind) ? r.harmIds.slice(0, 1) : r.harmIds })}
            options={kinds.map((k) => ({ value: k, label: rk(`${k}`) }))}
            placeholder={t("chooseRemedy")}
          />
          <p className="text-muted text-xs">{single(r.kind) ? t("answersOneHarm") : t("answersHarms")}</p>
          <div className="flex flex-wrap gap-1.5">
            {d.harms.map((h) => (
              <Chip
                {...choose(`relief/${i}/harmIds`)}
                key={h.id}
                selected={r.harmIds.includes(h.id)}
                onClick={() => setRow(i, { harmIds: single(r.kind) ? [h.id] : r.harmIds.includes(h.id) ? r.harmIds.filter((x) => x !== h.id) : [...r.harmIds, h.id] })}
              >
                {h.id || "—"}
              </Chip>
            ))}
          </div>
          <Input {...lock(`relief/${i}/description`)} value={r.description} onChange={(e) => setRow(i, { description: e.target.value })} placeholder={t("reliefDescription")} aria-label={t("reliefDescription")} />
          {single(r.kind) || r.kind === "penalty" ? (
            <Input {...lock(`relief/${i}/amount`)} inputMode="decimal" value={r.amount} onChange={(e) => setRow(i, { amount: e.target.value })} placeholder={t("reliefAmount")} aria-label={t("reliefAmount")} />
          ) : null}
          {r.kind === "exclusion" ? (
            <Input {...lock(`relief/${i}/days`)} inputMode="numeric" value={r.days} onChange={(e) => setRow(i, { days: e.target.value.replace(/[^0-9]/g, "") })} placeholder={t("reliefDays")} aria-label={t("reliefDays")} />
          ) : null}
          {d.relief.length > 1 ? <Button size="sm" variant="ghost" onClick={() => set({ relief: d.relief.filter((_, j) => j !== i) })}>{t("removeRelief")}</Button> : null}
        </div>
      ))}
      <Button size="sm" variant="secondary" className="self-start" onClick={() => set({ relief: [...d.relief, { kind: "correction", description: "", harmIds: d.harms[0] ? [d.harms[0].id] : [], amount: "", days: "" }] })}>
        {t("addRelief")}
      </Button>

      {field(t("evidence"), <Textarea {...lock("evidence")} value={d.evidence} onChange={(e) => set({ evidence: e.target.value })} rows={4} />)}
      <MediaAttach parts={stored} onChange={(media) => set({ media: [...media, ...d.media.filter((p) => p.type === "stream")] })} disabled={readOnly} />
      <StreamAttach parts={d.media} onChange={(media) => set({ media })} files={files} disabled={readOnly} />
      {field(t("reopens"), <Input {...lock("reopens")} value={d.reopens} onChange={(e) => set({ reopens: e.target.value.trim() })} placeholder={t("reopensHint")} />)}

      {problems.length ? (
        <ul className="text-warn text-sm">
          {problems.map((k) => (
            <li key={k}>{t(`${k}`)}</li>
          ))}
        </ul>
      ) : null}
      <Refusals refusals={refusals} />
      <Button className="self-start" disabled={readOnly || pending || problems.length > 0 || !streamsReady || !d.respondent.trim() || !d.act.trim()} onClick={onSubmit}>{t("submit")}</Button>
    </fieldset>
  );
}

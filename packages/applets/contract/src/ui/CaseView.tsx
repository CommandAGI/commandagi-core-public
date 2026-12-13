/**
 * One case, live from the contract. Its parties see the record: who, under which duty and its elements, where it
 * stands and until when, what each party submitted (media as the engine's renderers read it), each instance's panels
 * and findings question by question, the judgments with their elements, awards and remedies, the deposits, and what
 * execution did. A stream window shows the facts the contract proved from it (the text the seats read). A case on an
 * agreement shows that agreement's stream leaves and intents, and what each intent's run on the chain and the host came to. Anyone else sees only the public projection (kernel k11): the claim without its evidence and the
 * judgments. No human decides any of it; the engine's seats do.
 */
import type { ReactNode } from "react";
import { Badge } from "@commandagi/ui";
import { caseStakesCents, type Case, type InputPart, type Instance, type Judgment, type Rendering } from "@commandagi/primitives/contract";
import { useTranslations } from "./intl";
import type { CaseDetail, CaseRecordView, PublicCase } from "./api";
import { agreementOfParts, streamFactsOf } from "./agreement";
import { AgreementTermsView } from "./AgreementView";
import type { FolderFiles } from "./StreamAttach";
import { money, when } from "./fmt";
import { CaseActions } from "./CaseActions";
import { DeterminationView } from "./DeterminationView";
import { Prose } from "./Prose";
import { Section } from "./Section";
import { days } from "./words";

const OUTCOME_TONE: Record<string, "good" | "bad" | "warn" | "neutral"> = {
  liable: "bad",
  not_liable: "good",
  dismissed: "neutral",
};

export function CaseView({ data, onChanged, files = null }: { data: CaseDetail; onChanged: () => void; files?: FolderFiles | null }) {
  if ("public" in data) return <PublicCaseView c={data.public} />;
  return <PartyCaseView data={data} onChanged={onChanged} files={files} />;
}

function JudgmentBlock({ j, instance }: { j: Pick<Judgment, "outcome" | "elements" | "awards" | "remedies" | "reason" | "at">; instance: number }) {
  const t = useTranslations("app.contract.cases");
  const out = useTranslations("app.contract.outcomes");
  const rk = useTranslations("app.contract.remedyKinds");
  return (
    <div className="text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone={OUTCOME_TONE[j.outcome] ?? "neutral"}>{out(`${j.outcome}`)}</Badge>
        <span className="text-muted text-xs">{t(instance === 2 ? "appealJudgment" : "firstJudgment", { when: when(j.at) })}</span>
      </p>
      <p className="text-text-soft mt-1">{j.reason}</p>
      {Object.keys(j.elements).length ? (
        <ul className="text-text-soft mt-1 text-xs">
          {Object.entries(j.elements).map(([id, ok]) => (
            <li key={id}>{t(ok ? "elementEstablished" : "elementNotEstablished", { id })}</li>
          ))}
        </ul>
      ) : null}
      {Object.keys(j.awards).length ? (
        <ul className="text-text-soft mt-1 text-xs">
          {Object.entries(j.awards).map(([id, a]) => (
            <li key={id}>{t(a.figure === "claimant" ? "awardClaimant" : "awardRespondent", { id, amount: money(a.cents) })}</li>
          ))}
        </ul>
      ) : null}
      {j.remedies.length ? (
        <ul className="text-text-soft mt-1 list-disc pl-5">
          {j.remedies.map((r, k) => (
            <li key={k}>
              {rk(`${r.kind}`)} ({r.harmIds.join(", ")})
              {r.amountCents !== undefined ? ` · ${money(r.amountCents)}` : ""}
              {r.durationMs !== undefined ? ` · ${t("days", { n: days(r.durationMs) })}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function PublicCaseView({ c }: { c: PublicCase }) {
  const t = useTranslations("app.contract.cases");
  const st = useTranslations("app.contract.stages");
  const it = useTranslations("app.contract.interests");
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-text-strong text-lg font-medium">{t("publicTitle", { claimant: c.claimant, respondent: c.respondent })}</h1>
      <div className="flex flex-wrap items-center gap-2">
        <Badge>{st(`${c.stage}`)}</Badge>
        <Badge tone={c.criminal ? "warn" : "neutral"}>{c.criminal ? t("criminal") : t("civil")}</Badge>
      </div>
      <p className="text-muted text-xs">{t("publicNote")}</p>
      {c.dutyTitle ? <p className="text-text-soft text-sm">{c.dutyTitle}</p> : null}
      <ul className="text-text-soft text-sm">
        {c.harms.map((h) => (
          <li key={h.id}>{t("harmItem", { id: h.id, interest: it(`${h.interest}`), amount: money(h.amountCents) })}</li>
        ))}
      </ul>
      <dl className="text-muted flex flex-col gap-1 text-xs">
        <div>{t("filed", { when: when(c.filedAt) })}</div>
        {c.servedAt ? <div>{t("served", { when: when(c.servedAt) })}</div> : null}
        {c.closedReason ? <div>{t("closed", { reason: c.closedReason })}</div> : null}
      </dl>
      <Section title={t("judgmentsTitle")}>
        {c.judgments.length ? (
          <ol className="flex flex-col gap-3">
            {c.judgments.map((j, i) => (
              <li key={i}>
                <JudgmentBlock j={j} instance={j.instance} />
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-text-soft text-sm">{t("noJudgment")}</p>
        )}
      </Section>
    </div>
  );
}

function PartView({ p, renderings }: { p: InputPart; renderings: Record<string, Rendering> }) {
  const t = useTranslations("app.contract.cases");
  const stream = streamFactsOf(p);
  if (stream !== null && p.type === "text")
    return (
      <div className="border-line mt-1 rounded-lg border px-3 py-2 text-xs" data-stream-facts>
        <p className="text-text-strong">{t("streamFacts", { stream })}</p>
        <p className="text-muted">{t("streamFactsNote")}</p>
        <p className="text-text-soft mt-1 font-mono whitespace-pre-wrap">{p.text}</p>
      </div>
    );
  if (p.type === "text") return <Prose text={p.text} className="text-text-soft mt-1" />;
  const r = renderings[p.sha256];
  return (
    <div className="mt-1 text-xs">
      <p className="text-text-soft">{t("mediaItem", { modality: p.modality, label: p.label ?? p.sha256.slice(0, 12) })}</p>
      {!r ? (
        <p className="text-muted">{t("notRendered")}</p>
      ) : (
        <>
          {!r.ok ? <p className="text-warn">{t("renderFailed")}</p> : null}
          <ul className="flex flex-col gap-1">
            {r.by.map((b) => (
              <li key={b.seat} className="text-text-soft">
                <span className="text-muted font-mono">{b.seat}</span> {b.text ? <span className="whitespace-pre-wrap">{b.text}</span> : <span className="text-bad">{b.error}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function InstanceView({ inst }: { inst: Instance }) {
  const t = useTranslations("app.contract.cases");
  const row = (label: string, v: ReactNode) => (
    <li className="flex flex-wrap justify-between gap-2 py-1 text-xs">
      <span className="text-text-strong font-mono">{label}</span>
      <span className="text-text-soft">{v}</span>
    </li>
  );
  return (
    <div className="border-line rounded-xl border px-4 py-3">
      <p className="text-text-strong text-sm font-medium">{t(inst.n === 2 ? "instanceAppeal" : "instanceFirst", { tier: inst.startTier, when: when(inst.startedAt) })}</p>
      {inst.routing ? (
        <div className="text-muted mt-1 text-xs">
          <p>{t("routingPlan", { start: inst.routing.plan.startTier, top: inst.routing.plan.maxTier, loss: money(inst.routing.plan.expectedLossMicroUsd / 10_000) })}</p>
          {([2, 3] as const).map((tier) => {
            const tp = inst.routing.plan.tiers[tier];
            return tp ? (
              <p key={tier} className="font-mono break-all">
                {t("routingTier", { tier, quorum: tp.quorum, seats: tp.groups.map((g) => g.seat).join(", ") })}
              </p>
            ) : null;
          })}
        </div>
      ) : (
        <p className="text-muted mt-1 font-mono text-xs break-all">
          {t("panels", { two: (inst.panels[2] ?? []).join(", ") || "—", three: (inst.panels[3] ?? []).join(", ") || "—" })}
        </p>
      )}
      {inst.blockedSince ? <p className="text-warn mt-1 text-xs">{t("blocked", { since: when(inst.blockedSince) })}</p> : null}
      <ul className="divide-line mt-2 divide-y">
        {Object.entries(inst.findings).map(([key, f]) =>
          row(
            key,
            f.status === "decided" ? t("findingDecided", { label: f.label ?? "", tier: f.tier ?? 0, confidence: f.confidence }) : t(f.status === "unresolved" ? "findingUnresolved" : "findingUnavailable"),
          ),
        )}
      </ul>
    </div>
  );
}

function PartyCaseView({ data, onChanged, files }: { data: CaseRecordView; onChanged: () => void; files: FolderFiles | null }) {
  const t = useTranslations("app.contract.cases");
  const st = useTranslations("app.contract.stages");
  const it = useTranslations("app.contract.interests");
  const rk = useTranslations("app.contract.remedyKinds");
  const c: Case = data.case;
  const f = c.filing;
  const exec = data.execution as { plan?: Record<string, unknown>; verdict?: string; poolClaimCents?: number } | null;
  const plan = (exec?.plan ?? null) as Record<string, number | string> | null;
  const terms = data.agreementId ? agreementOfParts(c.submissions.flatMap((s) => s.parts)) : null;
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-text-strong text-lg font-medium">{f.act.description}</h1>
      <div className="flex flex-wrap items-center gap-2">
        <Badge>{st(`${c.stage}`)}</Badge>
        <Badge tone={f.criminal ? "warn" : "neutral"}>{f.criminal ? t("criminal") : t("civil")}</Badge>
        {data.agreementId ? <Badge tone="accent">{t("agreement", { id: data.agreementId })}</Badge> : null}
        {c.family !== c.id ? <Badge>{t("reopening", { id: c.family.slice(0, 12) })}</Badge> : null}
        {c.expedited ? <Badge tone="accent">{t("expedited")}</Badge> : null}
      </div>
      <p className="text-text-soft text-sm">{t("stakes", { amount: money(caseStakesCents(c)) })}</p>
      <p className="text-text-strong mt-2 text-sm">{t("parties", { claimant: f.claimant, respondent: f.respondent })}</p>
      {f.filedFor ? <p className="text-muted text-xs">{t("filedFor", { person: f.filedFor })}</p> : null}
      <p className="text-text-strong mt-2 text-sm">{c.duty.title}</p>
      <p className="text-text-soft text-sm">{c.duty.text}</p>
      <ul className="text-text-soft mt-1 list-disc pl-5 text-xs">
        {c.duty.elements.map((e) => (
          <li key={e.id}>
            <span className="font-mono">{e.id}</span>: {e.text}
          </li>
        ))}
      </ul>
      <p className="text-text-soft mt-1 text-sm">{t("act", { description: f.act.description, when: when(f.act.at) })}</p>
      <ul className="text-text-soft text-sm">
        {f.harms.map((h) => (
          <li key={h.id}>{t("harmLine", { id: h.id, interest: it(`${h.interest}`), description: h.description, amount: money(h.amountCents) })}</li>
        ))}
      </ul>
      <dl className="text-muted mt-2 flex flex-col gap-1 text-xs">
        <div>{t("filed", { when: when(c.filedAt) })}</div>
        <div>{c.servedAt ? t("served", { when: when(c.servedAt) }) : t("notServed")}</div>
        {c.responseDue ? <div>{t("responseDue", { when: when(c.responseDue) })}</div> : null}
        {c.evidenceDue ? <div>{t("evidenceDue", { when: when(c.evidenceDue) })}</div> : null}
        {c.appealableUntil ? <div>{t("appealableUntil", { when: when(c.appealableUntil) })}</div> : null}
        {c.appealedBy ? <div>{t("appealedBy", { party: c.appealedBy === "claimant" ? t("claimant") : t("respondent") })}</div> : null}
        {c.closedReason ? <div>{t("closed", { reason: c.closedReason })}</div> : null}
        <div>{t("deposits", { claimant: money(c.deposits.claimant), respondent: money(c.deposits.respondent), costs: money(c.costCents) })}</div>
        <div>{t("noHuman")}</div>
      </dl>

      <Section title={t("reliefTitle")}>
        <ul className="text-text-soft text-sm">
          {f.relief.map((r, i) => (
            <li key={i}>
              {rk(`${r.kind}`)} ({r.harmIds.join(", ")}): {r.description}
              {r.amountCents !== undefined ? ` · ${money(r.amountCents)}` : ""}
              {r.durationMs !== undefined ? ` · ${t("days", { n: days(r.durationMs) })}` : ""}
            </li>
          ))}
        </ul>
      </Section>

      <Section title={t("submissionsTitle")}>
        <ul className="divide-line divide-y">
          {c.submissions.map((s, i) => (
            <li key={i} className="py-2 text-sm">
              <p className="text-muted text-xs">{t("submittedBy", { party: s.party === "claimant" ? t("claimant") : t("respondent"), when: when(s.at) })}</p>
              {s.counter ? (
                <p className="text-text-soft mt-1 text-xs">
                  {t("counter", { figures: Object.entries(s.counter).map(([id, v]) => `${id}: ${money(v)}`).join(", ") })}
                </p>
              ) : null}
              {s.parts.map((p, j) => (
                <PartView key={j} p={p} renderings={data.renderings} />
              ))}
            </li>
          ))}
        </ul>
      </Section>

      {data.agreementId && terms && (terms.leaves.length || terms.intents.length) ? <AgreementTermsView agreementId={data.agreementId} terms={terms} /> : null}

      <Section title={t("instancesTitle")}>
        {c.instances.length === 0 ? (
          <p className="text-text-soft text-sm">{t("noInstance")}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {c.instances.map((inst) => (
              <div key={inst.n} className="flex flex-col gap-2">
                <InstanceView inst={inst} />
                {inst.judgment ? <JudgmentBlock j={inst.judgment} instance={inst.n} /> : null}
              </div>
            ))}
          </div>
        )}
        {data.determinations.length ? (
          <div className="mt-4 flex flex-col gap-2">
            {data.determinations.map((d) => (
              <DeterminationView key={d.id} d={d} />
            ))}
          </div>
        ) : null}
      </Section>

      {exec ? (
        <Section title={t("executionTitle")}>
          {exec.verdict ? <p className="text-text-soft text-sm">{t("agreementSettled", { verdict: exec.verdict })}</p> : null}
          {plan ? (
            <p className="text-text-soft text-sm">
              {t("executionLine", {
                due: money(Number(plan.dueCents ?? 0)),
                collected: money(Number(plan.collectedCents ?? 0)),
                shortfall: money(Number(exec.poolClaimCents ?? 0)),
                payer: String(plan.costPayer ?? ""),
              })}
            </p>
          ) : null}
        </Section>
      ) : null}

      <Section title={t("actionsTitle")}>
        <CaseActions
          caseId={c.id}
          role={data.role}
          stage={c.stage}
          harmIds={f.harms.map((h) => h.id)}
          appealable={c.stage === "decided" && !c.appealedBy && (c.appealableUntil ?? 0) >= Date.now()}
          appealed={!!c.appealedBy}
          pendingInterim={!!data.pendingInterim}
          canRaiseStakes={c.instances.length === 0 || (c.stage === "appealed" && c.instances.length === 1)}
          onChanged={onChanged}
          files={files}
        />
      </Section>
    </div>
  );
}

/**
 * The coordination contract at a glance, as dock panels the editor contributes: the kernel (never changes), the law
 * (changes by RFC), the engine (changes by RFC, with both engines concurring), the person's voice, and the RFCs and
 * cases to open. Each is its own panel, so a person arranges them in whatever pane and dock layout they choose.
 */
import { useCallback, useEffect, useState } from "react";
import { Badge, Button } from "@commandagi/ui";
import type { Engine, Law, Seat } from "@commandagi/primitives/contract";
import { useTranslations } from "./intl";
import { listNotices, markNoticeRead, startIdentityVerification, type CaseRow, type ContractOverview, type Me, type Notice, type RfcRow } from "./api";
import { day, money, when } from "./fmt";
import { DockSection } from "./Section";
import { InspectorEmpty, InspectorSubhead } from "@commandagi/appkit-ui/studio/creative";
import { SHOWN_PARAMETERS, parameterValue } from "./words";

export function KernelPanel({ kernel }: { kernel: ContractOverview["kernel"] }) {
  const t = useTranslations("app.contract.overview");
  return (
    <DockSection title={t("kernelTitle")} description={t("kernelNote")}>
      <p className="text-muted mb-3 font-mono text-[11px] break-all">{t("kernelHash", { hash: kernel.hash })}</p>
      <div className="divide-line divide-y">
        {kernel.articles.map((a) => (
          <details key={a.id} className="group py-2">
            <summary className="text-text-strong cursor-pointer text-[12px] font-medium">
              <span className="text-muted mr-2 font-mono text-[11px]">{a.id}</span>
              {a.title}
            </summary>
            <p className="text-text-soft mt-2 text-[12px] leading-relaxed">{a.text}</p>
          </details>
        ))}
      </div>
    </DockSection>
  );
}

export function LawPanel({ law }: { law: Law }) {
  const t = useTranslations("app.contract.overview");
  const p = useTranslations("app.contract.lawParams");
  const interests = useTranslations("app.contract.interests");
  return (
    <DockSection title={t("lawTitle")} description={t("lawVersion", { version: law.version })}>
      {/* Facts, not fields: a parameter's name is a phrase, so it wraps rather than being cut, and its value keeps
          to the right edge. */}
      <dl>
        {SHOWN_PARAMETERS.map((key) => (
          <div key={key} className="flex min-h-7 items-baseline justify-between gap-3 py-1">
            <dt className="text-text-soft min-w-0">{p(`${key}`)}</dt>
            <dd className="text-text-strong shrink-0 tabular-nums">{parameterValue(key, law.parameters[key], money, (k, v) => p(`${k}`, v))}</dd>
          </div>
        ))}
      </dl>
      <InspectorSubhead>{t("dutiesTitle")}</InspectorSubhead>
      <ul className="divide-line divide-y">
        {law.duties.map((d) => (
          <li key={d.id} className="py-2">
            <div className="flex items-center gap-2">
              <span className="text-text-strong text-[12px] font-medium">{d.title}</span>
              {d.criminal ? <Badge tone="warn">{t("criminal")}</Badge> : null}
            </div>
            <p className="text-text-soft mt-1 text-[12px]">{d.text}</p>
            <p className="text-muted mt-1 text-[11px]">{t("protects", { interests: d.protects.map((i) => interests(`${i}`)).join(", ") })}</p>
            <ul className="text-muted mt-1 list-disc pl-5 text-[11px]">
              {d.elements.map((e) => (
                <li key={e.id}>
                  <span className="font-mono">{e.id}</span>: {e.text}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <p className="text-muted mt-3 text-[11px]">{t("people", { kinds: law.people.map((k) => k.kind).join(", ") })}</p>
      <p className="text-muted mt-1 text-[11px]">{t("evidenceModalities", { modalities: law.evidenceModalities.join(", ") })}</p>
    </DockSection>
  );
}

export function EnginePanel({ engine, hash }: { engine: Engine; hash: string }) {
  const t = useTranslations("app.contract.overview");
  const row = (s: Seat) => (
    <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-[12px]">
      <span className="text-text-strong font-mono">{s.model}</span>
      <span className="text-muted text-[11px]">
        {t("operatorLineage", { operator: s.operator, lineage: s.lineage })} · {s.pin.kind === "weights" ? t("openWeights") : t("hosted", { id: s.pin.id })}
      </span>
    </li>
  );
  return (
    <DockSection title={t("engineTitle")} description={t("engineName", { name: engine.name, hash: hash.slice(0, 12) })}>
      <p className="text-warn mb-3 text-[12px]">{t("trustBoundary")}</p>
      <InspectorSubhead>{t("tierEmbedding")}</InspectorSubhead>
      <ul className="divide-line divide-y">{row(engine.embedding.seat)}</ul>
      <p className="text-muted text-[11px]">{engine.embedding.heads.length ? t("heads", { count: engine.embedding.heads.length }) : t("noHeads")}</p>
      <InspectorSubhead>{t("tierClassifiers", { quorum: engine.classifiers.quorum, band: engine.bands[2] })}</InspectorSubhead>
      <ul className="divide-line divide-y">{engine.classifiers.seats.map(row)}</ul>
      <InspectorSubhead>{t("tierDeliberative", { quorum: engine.deliberative.quorum, band: engine.bands[3] })}</InspectorSubhead>
      <ul className="divide-line divide-y">{engine.deliberative.seats.map(row)}</ul>
      <InspectorSubhead>{t("renderers")}</InspectorSubhead>
      <ul className="divide-line divide-y">
        {engine.renderers.map((s) => (
          <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-[12px]">
            <span className="text-text-strong font-mono">{s.model}</span>
            <span className="text-muted text-[11px]">{t("renders", { media: s.modalities.join(", "), operator: s.operator })}</span>
          </li>
        ))}
      </ul>
      <p className="text-muted mt-3 text-[11px]">{t("engineNote")}</p>
    </DockSection>
  );
}

export function VoicePanel({ me }: { me: Me | null }) {
  const t = useTranslations("app.contract.overview");
  const r = useTranslations("app.contract.refusals");
  const why = me?.why ?? "not_a_person";
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const start = async () => {
    setStarting(true);
    setFailed(null);
    const out = await startIdentityVerification();
    if ("url" in out) window.location.href = out.url;
    else {
      setStarting(false);
      setFailed(out.error);
    }
  };
  // A person without a voice because they have not verified (or the check needs another try) is offered the check; a
  // check in flight says so; a voice held by another account says what that means and what to do.
  const canVerify = !!me && !me.voice && why === "not_a_person" && me.verification !== null && me.verification !== "processing";
  return (
    <DockSection title={t("voiceTitle")}>
      <p className="text-text-soft text-[12px] break-all">
        {!me ? t("voiceSignIn") : me.voice ? t("voiceYes", { voice: me.voice }) : t("voiceNo", { reason: r.has(`${why}`) ? r(`${why}`) : why })}
      </p>
      {me && !me.voice && me.verification === "processing" ? <p className="text-muted mt-2 text-[11px]">{t("verifyPending")}</p> : null}
      {me && !me.voice && why === "duplicate_voice" ? <p className="text-muted mt-2 text-[11px]">{t("duplicateHelp")}</p> : null}
      {canVerify ? (
        <div className="mt-3 flex flex-col gap-2">
          <p className="text-muted text-[11px]">{t("verifyNote")}</p>
          <div>
            <Button size="sm" variant="secondary" disabled={starting} onClick={() => void start()}>
              {starting ? t("verifyStarting") : me?.verification === "requires_input" ? t("verifyRetry") : t("verifyAction")}
            </Button>
          </div>
          {failed ? <p className="text-bad text-[11px]">{t("verifyFailed", { error: failed })}</p> : null}
        </div>
      ) : null}
    </DockSection>
  );
}

const STATUS_TONE: Record<string, "neutral" | "good" | "warn" | "bad"> = {
  open: "good",
  interpreting: "warn",
  contest: "warn",
  deciding: "warn",
  adopted: "good",
  rejected: "neutral",
};

/** Every RFC; picking one opens it (in this file when it is still a blank draft, else in a new `.rfc.tsx` file). */
export function RfcListPanel({ rfcs, onPick }: { rfcs: RfcRow[]; onPick: (r: RfcRow) => void }) {
  const t = useTranslations("app.contract.page");
  const s = useTranslations("app.contract.status");
  if (!rfcs.length) return <p className="text-text-soft px-1 py-4 text-sm">{t("rfcsEmpty")}</p>;
  return (
    <ul className="divide-line divide-y">
      {rfcs.map((r) => (
        <li key={r.id} className="flex flex-col gap-1 py-2">
          <button type="button" onClick={() => onPick(r)} className="text-text-strong min-w-0 truncate text-left text-sm font-medium hover:underline">
            {r.title}
          </button>
          <span className="flex items-center gap-2">
            <Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{s(`${r.status}`)}</Badge>
            <span className="text-muted text-xs">{t("closes", { when: when(r.closesAt) })}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The person's cases; picking one opens it (in this file when it is still a blank draft, else in a new `.case.tsx` file). */
export function CaseListPanel({ cases, me, onPick }: { cases: CaseRow[]; me: string | null; onPick: (c: CaseRow) => void }) {
  const t = useTranslations("app.contract.cases");
  const st = useTranslations("app.contract.stages");
  if (!cases.length) return <p className="text-text-soft px-1 py-4 text-sm">{t("empty")}</p>;
  return (
    <ul className="divide-line divide-y">
      {cases.map((c) => (
        <li key={c.id} className="flex flex-col gap-1 py-2">
          <button type="button" onClick={() => onPick(c)} className="text-text-strong min-w-0 truncate text-left text-sm hover:underline">
            {c.claimant === me ? t("youAgainst", { respondent: c.respondent }) : t("againstYou", { claimant: c.claimant })}
          </button>
          <span className="flex items-center gap-2">
            {c.criminal ? <Badge tone="warn">{t("criminal")}</Badge> : null}
            <Badge>{st(`${c.stage}`)}</Badge>
            <span className="text-muted text-xs">{day(c.filedAt)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The person's contract inbox: service of a case, an interpretation ready to contest, a judgment, a payout. */
export function NoticesPanel() {
  const t = useTranslations("app.contract.notices");
  const [notices, setNotices] = useState<Notice[] | null>(null);
  const load = useCallback(() => void listNotices().then(setNotices), []);
  useEffect(load, [load]);
  if (!notices) return <InspectorEmpty>{t("loading")}</InspectorEmpty>;
  if (!notices.length) return <InspectorEmpty>{t("empty")}</InspectorEmpty>;
  return (
    <DockSection title={t("title")} description={t("note")}>
      <ul className="divide-line divide-y">
        {notices.map((n) => (
          <li key={n.id} className="flex flex-col gap-1 py-2 text-[12px]">
            <span className="flex items-center gap-2">
              {!n.readAt ? <Badge tone="accent">{t("unread")}</Badge> : null}
              <span className="text-muted text-[11px]">{when(n.deliveredAt)}</span>
            </span>
            <p className="text-text-soft">{n.body}</p>
            {!n.readAt ? (
              <Button size="sm" variant="ghost" className="self-start" onClick={() => void markNoticeRead(n.id).then(load)}>
                {t("markRead")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </DockSection>
  );
}

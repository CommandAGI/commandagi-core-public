/**
 * One RFC, live from the contract: what it would change, what it began under (the pinned engine and state), its
 * clocks, and — only once its responses are interpreted — the score tally (−2…+2 per voice per option), how the
 * person's own response was read, where the engine's concurrence stands, and what was decided with the decision's
 * hash. No running tally while it is open.
 */
import { useEffect, useState } from "react";
import { Badge } from "@commandagi/ui";
import type { Determination, RfcOption } from "@commandagi/primitives/contract";
import { useTranslations } from "./intl";
import { loadDetermination, type RfcDetail } from "./api";
import { money, when } from "./fmt";
import { DeterminationView } from "./DeterminationView";
import { Prose } from "./Prose";
import { RespondPanel } from "./RespondPanel";
import { Section } from "./Section";
import { days, describeLawChange, parameterValue } from "./words";

export function OptionList({ options }: { options: RfcOption[] }) {
  const t = useTranslations("app.contract.rfc");
  const c = useTranslations("app.contract.changes");
  const p = useTranslations("app.contract.lawParams");
  const tr = (k: string, v?: Record<string, string | number>) => c(`${k}`, v);
  const param = (k: string) => p(`${k}`);
  const value = (k: string, n: number) => parameterValue(k, n, money, (key, v) => p(`${key}`, v));
  return (
    <ol className="flex flex-col gap-3">
      {options.map((o) => (
        <li key={o.id} className="border-line rounded-xl border px-4 py-3">
          <p className="text-text-strong text-sm font-medium">
            {o.id === "status_quo" ? t("statusQuo") : o.title}
            <span className="text-muted ml-2 font-mono text-xs">{o.id}</span>
          </p>
          {o.summary && o.id !== "status_quo" ? <Prose text={o.summary} className="text-text-soft mt-1 text-sm" /> : null}
          {o.target === "law" ? (
            <ul className="text-text-soft mt-2 list-disc pl-5 text-sm">
              {o.changes.map((ch, i) => (
                <li key={i}>{describeLawChange(ch, tr, param, value)}</li>
              ))}
            </ul>
          ) : null}
          {o.target === "engine" ? (
            <details className="mt-2 text-sm">
              <summary className="text-text-soft cursor-pointer">{t("engineOption", { name: o.engine.name })}</summary>
              <pre className="bg-panel-2 mt-2 max-h-80 overflow-auto rounded-lg p-3 text-xs">{JSON.stringify(o.engine, null, 2)}</pre>
            </details>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function RfcView({ data, onChanged }: { data: RfcDetail; onChanged: () => void }) {
  const t = useTranslations("app.contract.rfc");
  const s = useTranslations("app.contract.status");
  const { rfc, tally, decision } = data;
  const [concurrence, setConcurrence] = useState<Determination[]>([]);
  const progress = data.concurrence;
  const wanted = [progress?.deliberation, progress?.outgoing, progress?.incoming, progress?.grounds].filter((x): x is string => !!x);
  const ids = wanted.join(",");
  useEffect(() => {
    let live = true;
    void Promise.all(wanted.map((d) => loadDetermination(d))).then((ds) => {
      if (live) setConcurrence(ds.filter((d): d is Determination => !!d));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  const open = data.status === "open";
  const titleOf = (id: string) => (id === "status_quo" ? t("statusQuo") : (rfc.options.find((o) => o.id === id)?.title ?? id));
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-text-strong text-lg font-medium">{rfc.title}</h1>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={open ? "good" : "neutral"}>{s(`${data.status}`)}</Badge>
        <Badge>{t(rfc.target === "engine" ? "targetEngine" : "targetLaw")}</Badge>
        <span className="text-muted text-xs">{t("responses", { count: data.responses })}</span>
      </div>
      <Prose text={rfc.body} className="text-text-soft mt-2 text-sm" />
      <dl className="text-muted mt-2 flex flex-col gap-1 text-xs">
        <div>{t("opened", { when: when(rfc.openedAt) })}</div>
        <div>{t("closesAt", { when: when(rfc.closesAt) })}</div>
        <div>{t("contestWindow", { days: days(rfc.contestMs) })}</div>
        <div className="font-mono break-all">{t("pinned", { version: rfc.contractVersion, engine: rfc.engineHash.slice(0, 12), state: rfc.baseStateHash.slice(0, 12) })}</div>
        <div>{t("kinds", { kinds: rfc.people.join(", ") })}</div>
      </dl>

      <Section title={t("optionsTitle")}>
        <OptionList options={rfc.options} />
      </Section>

      <Section title={t("yourResponseTitle")}>
        <RespondPanel
          rfc={rfc}
          open={open}
          extraction={data.myExtraction}
          myResponses={data.myResponses}
          optionTitles={Object.fromEntries(rfc.options.filter((o) => o.id !== "status_quo").map((o) => [o.id, o.title]))}
          onChanged={onChanged}
        />
      </Section>

      <Section title={t("tallyTitle")} description={t(rfc.procedure === "deliberative" ? "deliberativeNote" : "tallyNote")}>
        {!tally ? (
          <p className="text-text-soft text-sm">{t("noTallyWhileOpen")}</p>
        ) : (
          <>
            <p className="text-text-soft mb-2 text-sm">{t("respondents", { count: tally.respondents })}</p>
            <ul className="divide-line divide-y">
              {Object.keys(tally.scores).map((id) => (
                <li key={id} className="flex flex-col gap-1 py-2 text-sm">
                  <span className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-text-strong">{titleOf(id)}</span>
                    <span className={`tabular-nums ${tally.favored === id ? "text-good" : "text-muted"}`}>{t("score", { score: tally.scores[id] ?? 0 })}</span>
                  </span>
                  <span className="text-muted text-xs tabular-nums">
                    {t("histogram", {
                      m2: tally.histogram[id]?.[0] ?? 0,
                      m1: tally.histogram[id]?.[1] ?? 0,
                      z: tally.histogram[id]?.[2] ?? 0,
                      p1: tally.histogram[id]?.[3] ?? 0,
                      p2: tally.histogram[id]?.[4] ?? 0,
                    })}
                    {tally.unscored[id] ? ` · ${t("unscoredCount", { count: tally.unscored[id] ?? 0 })}` : ""}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-muted mt-2 text-xs">{tally.favored ? t("favored", { option: titleOf(tally.favored) }) : t("noneFavored")}</p>
            <p className="text-muted mt-1 font-mono text-xs break-all">{t("recordDigest", { digest: tally.recordDigest })}</p>
          </>
        )}
      </Section>

      {progress ? (
        <Section title={t("concurrenceTitle")} description={t("concurrenceNote")}>
          <ul className="text-text-soft flex flex-col gap-1 text-xs">
            <li>{progress.outgoing ? t("outgoingAnswered") : progress.outgoingUnavailableSince ? t("outgoingUnavailable", { since: when(progress.outgoingUnavailableSince) }) : t("outgoingWaiting")}</li>
            {rfc.target === "engine" ? (
              <li>{progress.incoming ? t("incomingAnswered") : progress.incomingUnavailableSince ? t("incomingUnavailable", { since: when(progress.incomingUnavailableSince) }) : t("incomingWaiting")}</li>
            ) : null}
            {progress.fallback ? <li>{t("fallback")}</li> : null}
          </ul>
          {concurrence.length ? (
            <div className="mt-3 flex flex-col gap-2">
              {concurrence.map((d) => (
                <DeterminationView key={d.id} d={d} />
              ))}
            </div>
          ) : null}
        </Section>
      ) : null}

      {decision ? (
        <Section title={t("decisionTitle")}>
          <p className="text-text-strong text-sm">{decision.adopted ? t("adopted", { option: titleOf(decision.adopted) }) : t("notAdopted")}</p>
          <p className="text-muted mt-1 text-xs">{decision.reason}</p>
          <p className="text-muted mt-1 text-xs">{decision.depositReturned ? t("depositReturned") : t("depositKept")}</p>
          {data.decisionHash ? <p className="text-muted mt-1 font-mono text-xs break-all">{t("decisionHash", { hash: data.decisionHash })}</p> : null}
        </Section>
      ) : null}
    </div>
  );
}

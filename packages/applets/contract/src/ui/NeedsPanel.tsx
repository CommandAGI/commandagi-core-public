/**
 * What needs the signed-in principal's voice, first in the contract editor's left dock (docs/vibegov.md § what needs my
 * voice): the open RFCs it may answer and has not, the readings it may still contest, its cases with the clock that
 * runs for it, and the decisions it has not read. Picking one opens that RFC or case, as the RFC list does. The
 * contract decides what is listed (`GET /contract/awaiting`); this panel only shows it.
 */
import { Badge, Button } from "@commandagi/ui";
import { InspectorEmpty } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "./intl";
import { markNoticeRead, type Awaiting } from "./api";
import { when } from "./fmt";

/** How many items wait on the principal: what the panel's tab counts. */
export function needsCount(a: Awaiting | null): number {
  return a ? a.rfcs.length + a.contests.length + a.cases.filter((c) => c.act !== "wait").length + a.decisions.length : 0;
}

function Heading({ children }: { children: string }) {
  return <h3 className="text-muted mt-3 mb-1 text-[11px] font-medium tracking-wide uppercase">{children}</h3>;
}

export function NeedsPanel({ awaiting, loaded, onOpen, onSeen }: { awaiting: Awaiting | null; loaded: boolean; onOpen: (kind: "rfc" | "case", id: string, title: string) => void; onSeen: () => void }) {
  const t = useTranslations("app.contract.needs");
  const st = useTranslations("app.contract.stages");
  if (!loaded) return <InspectorEmpty>{t("loading")}</InspectorEmpty>;
  if (!awaiting) return <p className="text-text-soft px-1 py-4 text-sm">{t("signedOut")}</p>;
  const { rfcs, contests, cases, decisions } = awaiting;
  const seen = (ids: string[]) => void Promise.all(ids.map((id) => markNoticeRead(id))).then(onSeen);
  const caseWords = (c: Awaiting["cases"][number]) =>
    c.act === "answer" ? t("caseAnswer", { when: when(c.due) }) : c.act === "evidence" ? t("caseEvidence", { when: when(c.due) }) : c.act === "appeal" ? t("caseAppeal", { when: when(c.due) }) : t("caseWait", { stage: st(`${c.stage}`) });
  return (
    <div className="text-[12px]">
      <p className="text-muted pb-1 text-[11px] leading-snug">{t("note")}</p>
      {!awaiting.voice ? <p className="text-text-soft py-1">{t("noVoice")}</p> : null}
      {!needsCount(awaiting) && !cases.length ? <p className="text-text-soft py-3 text-sm">{t("empty")}</p> : null}

      {rfcs.length ? (
        <>
          <Heading>{t("rfcsTitle")}</Heading>
          <ul className="divide-line divide-y">
            {rfcs.map((r) => (
              <li key={r.id} className="flex flex-col gap-1 py-2">
                <button type="button" onClick={() => onOpen("rfc", r.id, r.title)} className="text-text-strong min-w-0 truncate text-left text-sm font-medium hover:underline">
                  {r.title}
                </button>
                <span className="text-muted text-xs">{t("rfcLine", { when: when(r.closesAt) })}</span>
                {r.unconfirmed ? <span className="text-text-soft text-xs">{t("unconfirmed")}</span> : null}
                {r.anonymous ? <span className="text-text-soft text-xs">{t("anonymous")}</span> : null}
                <Button size="sm" variant="ghost" className="self-start" onClick={() => onOpen("rfc", r.id, r.title)}>
                  {t("respond")}
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {contests.length ? (
        <>
          <Heading>{t("contestsTitle")}</Heading>
          <ul className="divide-line divide-y">
            {contests.map((c) => (
              <li key={c.rfcId} className="flex flex-col gap-1 py-2">
                <button type="button" onClick={() => onOpen("rfc", c.rfcId, c.title)} className="text-text-strong min-w-0 truncate text-left text-sm hover:underline">
                  {c.title}
                </button>
                <span className="text-muted text-xs">{t("contestLine", { when: when(c.contestUntil) })}</span>
                <Button size="sm" variant="ghost" className="self-start" onClick={() => onOpen("rfc", c.rfcId, c.title)}>
                  {t("review")}
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {cases.length ? (
        <>
          <Heading>{t("casesTitle")}</Heading>
          <ul className="divide-line divide-y">
            {cases.map((c) => (
              <li key={c.id} className="flex flex-col gap-1 py-2">
                <button type="button" onClick={() => onOpen("case", c.id, `case-${c.id.slice(0, 8)}`)} className="text-text-strong min-w-0 truncate text-left text-sm hover:underline">
                  {c.duty}
                </button>
                <span className="flex items-center gap-2">
                  <Badge tone={c.act === "wait" ? "neutral" : "accent"}>{c.role === "respondent" ? t("roleRespondent") : t("roleClaimant")}</Badge>
                  <span className="text-muted text-xs">{caseWords(c)}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {decisions.length ? (
        <>
          <Heading>{t("decisionsTitle")}</Heading>
          <ul className="divide-line divide-y">
            {decisions.map((d) => (
              <li key={d.id} className="flex flex-col gap-1 py-2">
                <span className="text-muted text-[11px]">{when(d.at)}</span>
                <p className="text-text-soft">{d.body}</p>
                <span className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => onOpen(d.kind.startsWith("case.") ? "case" : "rfc", d.subject, d.subject)}>
                    {t("open")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => seen([d.id])}>
                    {t("seen")}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          {decisions.length > 1 ? (
            <Button size="sm" variant="ghost" className="mt-1" onClick={() => seen(decisions.map((d) => d.id))}>
              {t("allSeen")}
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

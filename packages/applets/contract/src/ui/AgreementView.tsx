/**
 * The agreement a case was filed on, as far as it reaches into the world (docs/integrity.md): its stream leaves (what
 * a device recorded, in a window around a moment the agreement names, and what that record must show), and its
 * intents (what the contract makes happen on the verdict). For each intent that was put in motion, its status as the
 * contract recorded it: authorized on the chain or not and why, the host's receipt, and the receipt root on the chain.
 * A transaction links to the explorer only when the chain it was sent on is known.
 */
import { useEffect, useState } from "react";
import { Badge } from "@commandagi/ui";
import { useTranslations } from "./intl";
import { loadIntents, type IntentRow } from "./api";
import { explorerTx, intentFields, type AgreementTerms, type IntentView, type StreamLeafView } from "./agreement";
import { Section } from "./Section";

const MOMENTS = new Set(["signed", "delivered", "deadline", "checked"]);
const STATUS_TONE: Record<string, "good" | "bad" | "warn" | "neutral"> = { receipted: "good", authorized: "neutral", pending: "neutral", not_authorized: "warn", refused: "bad", failed: "bad" };
const STATUSES = new Set(["pending", "authorized", "not_authorized", "receipted", "refused", "failed"]);
const OUTCOMES = new Set(["sent", "written", "said", "refused", "failed", "unknown"]);

export function AgreementTermsView({ agreementId, terms }: { agreementId: string; terms: AgreementTerms }) {
  const t = useTranslations("app.contract.agreement");
  const [rows, setRows] = useState<IntentRow[] | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    if (terms.intents.length) void loadIntents(agreementId).then((r) => live && setRows(r));
    return () => {
      live = false;
    };
  }, [agreementId, terms.intents.length]);
  return (
    <Section title={t("title", { id: agreementId })} description={t("note")}>
      {terms.leaves.length ? (
        <div className="flex flex-col gap-2">
          <p className="text-text-strong text-sm">{t("leavesTitle")}</p>
          {terms.leaves.map((l) => (
            <LeafView key={l.id} l={l} />
          ))}
        </div>
      ) : null}
      {terms.intents.length ? (
        <div className="mt-4 flex flex-col gap-2">
          <p className="text-text-strong text-sm">{t("intentsTitle")}</p>
          <p className="text-muted text-xs">{t("intentsNote")}</p>
          {terms.intents.map((i, k) => (
            <IntentBlock key={k} v={i} />
          ))}
          <p className="text-text-strong mt-2 text-sm">{t("statusTitle")}</p>
          {rows === undefined ? null : rows === null ? (
            <p className="text-text-soft text-xs">{t("statusUnavailable")}</p>
          ) : rows.length === 0 ? (
            <p className="text-text-soft text-xs">{t("statusNone")}</p>
          ) : (
            <ul className="divide-line divide-y">
              {rows.map((r) => (
                <IntentStatus key={r.commandIdHash} r={r} />
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </Section>
  );
}

function LeafView({ l }: { l: StreamLeafView }) {
  const t = useTranslations("app.contract.agreement");
  const required = (["sealed", "complete", "anchored", "hardwareKey", "envelope"] as const).filter((k) => l.require[k]);
  return (
    <div className="border-line rounded-lg border px-3 py-2 text-xs" data-stream-leaf>
      <p className="text-text-strong font-mono">{l.id}</p>
      <p className="text-text-soft font-mono break-all">{l.stream}</p>
      <p className="text-text-soft mt-1">
        {t("leafWindow", {
          pick: t(`pick.${l.pick === "first" || l.pick === "all" ? l.pick : "last"}`),
          kinds: l.kinds?.length ? l.kinds.join(", ") : t("anyKind"),
          before: l.beforeMs / 1000,
          after: l.afterMs / 1000,
          at: MOMENTS.has(l.at) ? t(`moment.${l.at}`) : l.at,
        })}
      </p>
      {l.test ? <p className="text-text-soft">{t("leafTest", { test: `${l.test.field} ${l.test.op}${l.test.value !== undefined ? ` ${String(l.test.value)}` : ""}` })}</p> : null}
      {l.proposition ? <p className="text-text-soft">{t("leafProposition", { proposition: l.proposition })}</p> : null}
      <p className="text-muted">
        {required.length ? t("leafRequires", { what: required.map((k) => t(`require.${k}`)).join(", ") }) : t("leafRequiresNothing")}
        {" · "}
        {l.require.trust?.length ? t("leafTrust", { lists: l.require.trust.join(", ") }) : t("leafTrustAll")}
      </p>
    </div>
  );
}

function IntentBlock({ v }: { v: IntentView }) {
  const t = useTranslations("app.contract.agreement");
  const i = v.intent;
  const kind = String(i.kind);
  return (
    <div className="border-line rounded-lg border px-3 py-2 text-xs" data-intent>
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone={v.on === "pass" ? "good" : "warn"}>{t(v.on === "pass" ? "onPass" : "onFail")}</Badge>
        <span className="text-text-strong">{kind === "command" || kind === "write" || kind === "message" ? t(`kind.${kind}`) : kind}</span>
      </p>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {intentFields(i).map(([k, val]) => (
          <div key={k} className="contents">
            <dt className="text-muted font-mono">{k}</dt>
            <dd className="text-text-soft font-mono break-all whitespace-pre-wrap">{val}</dd>
          </div>
        ))}
      </dl>
      {i.notBefore || i.deadline ? <p className="text-muted mt-1">{t("intentWindow", { from: String(i.notBefore ?? "—"), to: String(i.deadline ?? "—") })}</p> : null}
      {v.problem ? <p className="text-bad mt-1">{t("intentInvalid", { problem: v.problem })}</p> : null}
    </div>
  );
}

function TxLink({ label, sig, cluster }: { label: string; sig: string; cluster: string | null }) {
  const href = explorerTx(sig, cluster);
  return (
    <span>
      {label}{" "}
      {href ? (
        <a className="text-accent font-mono underline" href={href} target="_blank" rel="noreferrer">
          {sig.slice(0, 16)}…
        </a>
      ) : (
        <span className="font-mono">{sig.slice(0, 16)}…</span>
      )}
    </span>
  );
}

function IntentStatus({ r }: { r: IntentRow }) {
  const t = useTranslations("app.contract.agreement");
  const kind = String(r.intent.kind);
  return (
    <li className="py-2 text-xs" data-intent-status={r.status}>
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{STATUSES.has(r.status) ? t(`status.${r.status}`) : r.status}</Badge>
        <span className="text-text-soft">{kind === "command" || kind === "write" || kind === "message" ? t(`kind.${kind}`) : kind}</span>
        <span className="text-muted font-mono">{r.intentId.slice(0, 12)}</span>
      </p>
      <div className="text-text-soft mt-1 flex flex-col gap-0.5">
        {r.tx ? <TxLink label={t("authorizeTx")} sig={r.tx} cluster={r.cluster} /> : null}
        {r.receipt ? (
          <span>
            {t("receipt", { outcome: OUTCOMES.has(r.receipt.outcome) ? t(`outcome.${r.receipt.outcome}`) : r.receipt.outcome, when: r.receipt.t })}
            {r.receipt.reason ? ` — ${r.receipt.reason}` : ""}
          </span>
        ) : null}
        {r.rootTx ? <TxLink label={t("rootTx")} sig={r.rootTx} cluster={r.cluster} /> : null}
        {r.closeTx ? <TxLink label={t("closeTx")} sig={r.closeTx} cluster={r.cluster} /> : null}
        {r.close && "waiting" in r.close ? <span className="text-muted">{t("closeWaiting", { why: r.close.waiting })}</span> : null}
        {r.detail ? <span className="text-muted">{r.detail}</span> : null}
      </div>
    </li>
  );
}

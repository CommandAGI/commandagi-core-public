/**
 * The person's part in one RFC. While it is open: write a response (text, and images or recordings if the law admits
 * them); the contract answers with a receipt — the response's digest — and the response counts only once the person
 * confirms that exact digest (kernel k2: their own deliberate act). A later confirmed response replaces an earlier one.
 * After it closes: how that response was read, option by option, as a score from −2 to +2, and — once, until the
 * interpretation's own contest window ends — a request that fresh seats read it again.
 *
 * A person whose identity commitment is in the tree this RFC pinned answers it ANONYMOUSLY (and only so): the response is
 * proved in the browser and sent without the session; the proof over its digest is the deliberate act, so there is no
 * separate confirm; the interpretation is looked up, and contested, under a proof (anonymity.ts).
 */
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "./intl";
import { Badge, Button, Textarea } from "@commandagi/ui";
import type { Extraction, InputPart, Rfc } from "@commandagi/primitives/contract";
import type { Identity } from "@semaphore-protocol/identity";
import { confirmResponse, contestInterpretation, respondToRfc, type ContractActionResult, type MyResponse, type Refusal } from "./api";
import {
  contestAnonymously,
  delayMs,
  inTree,
  loadIdentity,
  lookupAnonymously,
  pinnedTree,
  respondAnonymously,
  uploadMediaAnonymously,
  type AnonymousLookup,
  type PublicTree,
} from "./anonymity";
import type { MediaPart } from "./files";
import { when } from "./fmt";
import { MediaAttach } from "./MediaAttach";
import { Prose } from "./Prose";
import { Refusals } from "./Refusals";
import { scoreKey } from "./words";

type Delay = "none" | "minutes" | "hour";

export function RespondPanel({
  rfc,
  open,
  extraction,
  myResponses,
  optionTitles,
  onChanged,
}: {
  rfc: Rfc;
  open: boolean;
  extraction: Extraction | null;
  myResponses: MyResponse[];
  optionTitles: Record<string, string>;
  onChanged: () => void;
}) {
  const t = useTranslations("app.contract.respond");
  const a = useTranslations("app.contract.anonymity");
  const rfcId = rfc.id;
  const [text, setText] = useState("");
  const [media, setMedia] = useState<MediaPart[]>([]);
  const [receipt, setReceipt] = useState<{ id: string; digest: string } | null>(null);
  const [anonReceipt, setAnonReceipt] = useState<{ id: string; digest: string; nullifier: string } | null>(null);
  const [refusals, setRefusals] = useState<Refusal[]>([]);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // Anonymous mode: this device's identity is in the tree the RFC pinned.
  const [identity] = useState<Identity | null>(() => loadIdentity());
  const [tree, setTree] = useState<PublicTree | null>(null);
  const [delay, setDelay] = useState<Delay>("none");
  const [lookup, setLookup] = useState<AnonymousLookup | null>(null);
  useEffect(() => {
    if (identity && (rfc.anonymity?.human?.size ?? 0) > 0) void pinnedTree(rfc).then(setTree);
  }, [identity, rfc]);
  const anonymous = inTree(identity, tree);

  const act = (run: () => Promise<ContractActionResult>, doneKey: string, after?: () => void) =>
    start(async () => {
      setRefusals([]);
      const r = await run();
      if (r.ok) {
        setDone(doneKey);
        after?.();
        onChanged();
      } else setRefusals(r.refusals);
    });

  const parts = (): InputPart[] => [
    ...(text.trim() ? [{ type: "text" as const, text: text.trim() }] : []),
    // An anonymous response carries no file names: a name can say who someone is.
    ...(anonymous ? media.map(({ label: _label, ...p }) => p) : media),
  ];

  const send = () =>
    start(async () => {
      setRefusals([]);
      setDone(null);
      if (anonymous && identity) {
        if (delay !== "none") setDone("anonymousWaiting");
        const r = await respondAnonymously(identity, rfc, parts(), { delay: delayMs(delay) });
        if (r.ok) {
          setAnonReceipt(r.receipt);
          setDone("anonymousSent");
          setText("");
          setMedia([]);
        } else {
          setDone(null);
          setRefusals(r.refusals);
        }
        return;
      }
      const r = await respondToRfc(rfcId, parts());
      if (r.ok) {
        setReceipt(r.receipt);
        onChanged();
      } else setRefusals(r.refusals);
    });

  const look = () =>
    start(async () => {
      if (!identity) return;
      setRefusals([]);
      const r = await lookupAnonymously(identity, rfc);
      if (r.ok) setLookup(r.lookup);
      else setRefusals(r.refusals);
    });

  const mine = myResponses.length ? (
    <ul className="divide-line divide-y">
      {[...myResponses].sort((x, y) => y.at - x.at).map((r) => (
        <li key={r.id} className="flex flex-col gap-1 py-2 text-xs">
          <span className="flex items-center gap-2">
            <Badge tone={r.confirmedAt ? "good" : "warn"}>{r.confirmedAt ? t("confirmed") : t("unconfirmed")}</Badge>
            <span className="text-muted">{when(r.confirmedAt ?? r.at)}</span>
            <span className="text-muted font-mono">{r.digest.slice(0, 16)}</span>
          </span>
          {r.parts.map((p, i) =>
            p.type === "text" ? (
              <Prose key={i} text={p.text} className="text-text-soft" />
            ) : (
              <span key={i} className="text-text-soft">{`${p.modality}: ${p.label ?? p.sha256.slice(0, 12)}`}</span>
            ),
          )}
          {open && !r.confirmedAt ? (
            <Button size="sm" variant="secondary" className="self-start" disabled={pending} onClick={() => act(() => confirmResponse(rfcId, r.id, r.digest), "confirmedNow")}>
              {t("confirm")}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  ) : null;

  const anonBanner = anonymous ? (
    <div className="border-line flex flex-col gap-1 rounded-xl border px-4 py-3 text-xs">
      <span className="flex items-center gap-2">
        <Badge tone="good">{a("modeBadge")}</Badge>
        <span className="text-muted">{a("setSize", { size: tree?.size ?? 0 })}</span>
      </span>
      <span className="text-text-soft">{a("modeNote")}</span>
    </div>
  ) : null;

  if (open)
    return (
      <div className="flex flex-col gap-3">
        {anonBanner}
        <p className="text-text-soft text-sm">{anonymous ? a("respondNote") : t("note")}</p>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} placeholder={t("placeholder")} aria-label={t("label")} />
        <MediaAttach parts={media} onChange={setMedia} disabled={pending} upload={anonymous && identity ? (f) => uploadMediaAnonymously(identity, rfc, f) : undefined} />
        {anonymous ? (
          <label className="text-text-soft flex items-center gap-2 text-xs">
            {a("delayLabel")}
            <select className="border-line rounded border bg-transparent px-2 py-1" value={delay} onChange={(e) => setDelay(e.target.value as Delay)}>
              <option value="none">{a("delay.none")}</option>
              <option value="minutes">{a("delay.minutes")}</option>
              <option value="hour">{a("delay.hour")}</option>
            </select>
          </label>
        ) : null}
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={pending || (!text.trim() && !media.length)} onClick={send}>
            {anonymous ? a("submit") : t("submit")}
          </Button>
          {done ? <span role="status" className="text-muted text-xs">{anonymous ? a(`status.${done}`) : t(`${done}`)}</span> : null}
        </div>
        {receipt ? (
          <div className="border-line flex flex-col gap-2 rounded-xl border px-4 py-3">
            <p className="text-text-strong text-sm">{t("receiptTitle")}</p>
            <p className="text-muted font-mono text-xs break-all">{t("receiptDigest", { digest: receipt.digest })}</p>
            <p className="text-text-soft text-xs">{t("receiptNote")}</p>
            <Button
              size="sm"
              className="self-start"
              disabled={pending}
              onClick={() =>
                act(() => confirmResponse(rfcId, receipt.id, receipt.digest), "confirmedNow", () => {
                  setReceipt(null);
                  setText("");
                  setMedia([]);
                })
              }
            >
              {t("confirm")}
            </Button>
          </div>
        ) : null}
        {anonReceipt ? (
          <div className="border-line flex flex-col gap-1 rounded-xl border px-4 py-3 text-xs">
            <p className="text-text-strong text-sm">{a("receiptTitle")}</p>
            <p className="text-muted font-mono break-all">{t("receiptDigest", { digest: anonReceipt.digest })}</p>
            <p className="text-muted font-mono break-all">{a("nullifier", { nullifier: anonReceipt.nullifier })}</p>
            <p className="text-text-soft">{a("receiptNote")}</p>
          </div>
        ) : null}
        {anonymous ? null : mine}
        <Refusals refusals={refusals} />
      </div>
    );

  if (anonymous) {
    const ex = lookup?.interpretation ?? null;
    return (
      <div className="flex flex-col gap-3">
        {anonBanner}
        {!lookup ? (
          <Button size="sm" variant="secondary" className="self-start" disabled={pending} onClick={look}>
            {a("lookup")}
          </Button>
        ) : !ex ? (
          <p className="text-text-soft text-sm">{lookup.responses.length ? t("notInterpretedYet") : t("noResponse")}</p>
        ) : (
          <Interpretation
            extraction={ex}
            optionTitles={optionTitles}
            pending={pending}
            done={done}
            onContest={() => act(() => contestAnonymously(identity!, rfc), "contestSent", () => void lookupAnonymously(identity!, rfc).then((r) => r.ok && setLookup(r.lookup)))}
          />
        )}
        <Refusals refusals={refusals} />
      </div>
    );
  }

  if (!extraction)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-text-soft text-sm">{myResponses.some((r) => r.confirmedAt) ? t("notInterpretedYet") : t("noResponse")}</p>
        {mine}
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <Interpretation extraction={extraction} optionTitles={optionTitles} pending={pending} done={done} onContest={() => act(() => contestInterpretation(rfcId), "contestSent")} />
      <Refusals refusals={refusals} />
    </div>
  );
}

function Interpretation({
  extraction,
  optionTitles,
  pending,
  done,
  onContest,
}: {
  extraction: Extraction;
  optionTitles: Record<string, string>;
  pending: boolean;
  done: string | null;
  onContest: () => void;
}) {
  const t = useTranslations("app.contract.respond");
  const contestOpen = !extraction.contested && Date.now() <= extraction.contestUntil;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-text-soft text-sm">{t("readAs")}</p>
      <ul className="divide-line divide-y">
        {Object.entries(extraction.scores).map(([id, v]) => (
          <li key={id} className="flex flex-wrap justify-between gap-3 py-2 text-sm">
            <span className="text-text-strong">{optionTitles[id] ?? id}</span>
            <span className="text-text-soft">
              {t(`stance.${scoreKey(v)}`)} <span className="text-muted tabular-nums">({v > 0 ? `+${v}` : v})</span>
              {extraction.unscored[id] ? <span className="text-muted ml-2 text-xs">{t(`unscored.${extraction.unscored[id]}`)}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-muted text-xs">{t("available", { when: when(extraction.availableAt), until: when(extraction.contestUntil) })}</p>
      {extraction.contested ? (
        <p className="text-muted text-xs">{t("contested")}</p>
      ) : contestOpen ? (
        <div className="flex items-center gap-3">
          <Button size="sm" variant="secondary" disabled={pending} onClick={onContest}>
            {t("contest")}
          </Button>
          <span className="text-muted text-xs">{done ? t(`${done}`) : t("contestNote")}</span>
        </div>
      ) : null}
    </div>
  );
}

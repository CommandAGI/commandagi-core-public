/**
 * What a party may do in a case right now: add evidence (text, images, recordings, stream windows) while the record is open — the
 * respondent also gives their own figure for each harm item (the engine picks, per item, whichever figure is closer
 * to the loss the record proves) — ask for an interim freeze (claimant), raise the matter's stakes before its next
 * hearing (either party: the engine then spends as if that much were at stake, for both sides), and appeal once
 * while the judgment is appealable. The contract refuses anything else and says why.
 */
import { useState, useTransition } from "react";
import { useTranslations } from "./intl";
import { Button, Input, Textarea } from "@commandagi/ui";
import { appealCase, raiseStakes, requestFreeze, submitEvidence, type ContractActionResult, type Refusal } from "./api";
import { partsRequest, readBundles, streamProblem, type EvidencePart, type MediaPart } from "./files";
import { MediaAttach } from "./MediaAttach";
import { StreamAttach, type FolderFiles } from "./StreamAttach";
import { Refusals } from "./Refusals";
import { centsOf } from "./words";

export function CaseActions({
  caseId,
  role,
  stage,
  harmIds,
  appealable,
  appealed,
  pendingInterim,
  canRaiseStakes,
  onChanged,
  files,
}: {
  files: FolderFiles | null;
  caseId: string;
  role: "claimant" | "respondent";
  stage: string;
  harmIds: string[];
  appealable: boolean;
  appealed: boolean;
  pendingInterim: boolean;
  /** The next hearing has not started (k7: stakes are raised before it, never during). */
  canRaiseStakes: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations("app.contract.caseActions");
  const [evidence, setEvidence] = useState("");
  const [media, setMedia] = useState<EvidencePart[]>([]);
  const [figures, setFigures] = useState<Record<string, string>>({});
  const [amount, setAmount] = useState("");
  const [floor, setFloor] = useState("");
  const [refusals, setRefusals] = useState<Refusal[]>([]);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const recordOpen = stage === "awaiting_response" || stage === "evidence" || (role === "claimant" && (stage === "screening" || stage === "serving"));
  const closed = ["final", "unprocessable", "duplicate"].includes(stage);

  const act = (run: () => Promise<ContractActionResult>, doneKey: string) =>
    start(async () => {
      setRefusals([]);
      const r = await run();
      if (r.ok) {
        setDone(doneKey);
        setEvidence("");
        setMedia([]);
        setFigures({});
        setFloor("");
        onChanged();
      } else setRefusals(r.refusals);
    });

  const counter = () => {
    const out: Record<string, number> = {};
    for (const [id, v] of Object.entries(figures)) {
      const c = centsOf(v);
      if (v.trim() && c !== null) out[id] = c;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const badFigure = Object.values(figures).some((v) => v.trim() && centsOf(v) === null);

  return (
    <div className="flex flex-col gap-4">
      {recordOpen ? (
        <div className="flex flex-col gap-2">
          <p className="text-text-strong text-sm">{t(role === "respondent" && stage === "awaiting_response" ? "answer" : "addEvidence")}</p>
          <Textarea value={evidence} onChange={(e) => setEvidence(e.target.value)} rows={4} aria-label={t("evidenceLabel")} />
          <MediaAttach parts={media.filter((p): p is MediaPart => p.type === "ref")} onChange={(m) => setMedia([...m, ...media.filter((p) => p.type === "stream")])} disabled={pending} />
          <StreamAttach parts={media} onChange={setMedia} files={files} disabled={pending} />
          {role === "respondent" ? (
            <div className="flex flex-col gap-2">
              <p className="text-text-soft text-xs">{t("figuresNote")}</p>
              {harmIds.map((id) => (
                <label key={id} className="flex items-center gap-2 text-sm">
                  <span className="text-text-strong w-32 truncate font-mono text-xs">{id}</span>
                  <Input inputMode="decimal" value={figures[id] ?? ""} onChange={(e) => setFigures({ ...figures, [id]: e.target.value })} placeholder="0.00" aria-label={t("figureFor", { id })} />
                </label>
              ))}
            </div>
          ) : null}
          <Button
            size="sm"
            className="self-start"
            disabled={pending || badFigure || media.some((p) => p.type === "stream" && !!streamProblem(p)) || (!evidence.trim() && !media.length && !counter())}
            onClick={() =>
              act(async () => {
                const read = await readBundles(media, files?.read ?? (async () => null));
                if ("refusal" in read) return { ok: false, refusals: [read.refusal] };
                const parts = [...(evidence.trim() ? [{ type: "text" as const, text: evidence.trim() }] : []), ...partsRequest(media, read.bundles)];
                return submitEvidence(caseId, parts, role === "respondent" ? counter() : undefined);
              }, "submitted")
            }
          >
            {t("submit")}
          </Button>
        </div>
      ) : (
        <p className="text-muted text-xs">{t("recordClosed")}</p>
      )}

      {role === "claimant" && !closed ? (
        pendingInterim ? (
          <p className="text-muted text-xs">{t("freezePending")}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-text-strong text-sm">{t("freezeTitle")}</p>
            <p className="text-text-soft text-xs">{t("freezeNote")}</p>
            <div className="flex gap-2">
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" aria-label={t("freezeAmount")} />
              <Button size="sm" variant="secondary" disabled={pending || !centsOf(amount)} onClick={() => act(() => requestFreeze(caseId, centsOf(amount) ?? 0), "freezeRequested")}>
                {t("freeze")}
              </Button>
            </div>
          </div>
        )
      ) : null}

      {canRaiseStakes && !closed ? (
        <div className="flex flex-col gap-2">
          <p className="text-text-strong text-sm">{t("stakesTitle")}</p>
          <p className="text-text-soft text-xs">{t("stakesNote")}</p>
          <div className="flex gap-2">
            <Input inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value)} placeholder="0.00" aria-label={t("stakesAmount")} />
            <Button size="sm" variant="secondary" disabled={pending || !centsOf(floor)} onClick={() => act(() => raiseStakes(caseId, centsOf(floor) ?? 0), "stakesRaised")}>
              {t("raiseStakes")}
            </Button>
          </div>
        </div>
      ) : null}

      {appealed ? (
        <p className="text-muted text-xs">{t("appealPending")}</p>
      ) : appealable ? (
        <div className="flex flex-col gap-2">
          <p className="text-text-soft text-xs">{t("appealNote")}</p>
          <Button size="sm" variant="secondary" className="self-start" disabled={pending} onClick={() => act(() => appealCase(caseId), "appealed")}>
            {t("appeal")}
          </Button>
        </div>
      ) : null}

      {done ? <p role="status" className="text-muted text-xs">{t(`${done}`)}</p> : null}
      <Refusals refusals={refusals} />
    </div>
  );
}

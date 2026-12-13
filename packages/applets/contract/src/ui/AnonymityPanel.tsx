/**
 * The person's anonymous identity: made on this device, kept by the person (an exported `.identity` file), registered
 * with the contract only by its commitment. With it registered, the person answers RFCs opened afterwards anonymously —
 * and only anonymously, so one person still counts once (docs/coordination-contract.md § anonymous voice).
 */
import { useEffect, useState } from "react";
import { Badge, Button } from "@commandagi/ui";
import type { Identity } from "@semaphore-protocol/identity";
import { useTranslations } from "./intl";
import { loadMyCommitment, registerCommitment, type Me, type Refusal } from "./api";
import { identityFileText, loadIdentity, newIdentity, parseIdentityFile, saveIdentity } from "./anonymity";
import { DockSection } from "./Section";
import { Refusals } from "./Refusals";
import { when } from "./fmt";

export function AnonymityPanel({ me }: { me: Me | null }) {
  const t = useTranslations("app.contract.anonymity");
  const [identity, setIdentity] = useState<Identity | null>(() => loadIdentity());
  const [registered, setRegistered] = useState<{ commitment: string; at: number } | null | undefined>(undefined);
  const [refusals, setRefusals] = useState<Refusal[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (me?.voice) void loadMyCommitment().then(setRegistered);
  }, [me?.voice]);

  if (!me?.voice) return null;
  const mine = identity?.commitment.toString() ?? null;
  const matches = !!mine && registered?.commitment === mine;

  const keep = (id: Identity | null) => {
    setIdentity(id);
    if (!saveIdentity(id)) setNote("storageUnavailable");
  };
  const download = () => {
    if (!identity) return;
    const url = URL.createObjectURL(new Blob([identityFileText(identity)], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "contract.identity" });
    a.click();
    URL.revokeObjectURL(url);
    setNote("exported");
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    const id = parseIdentityFile(await file.text());
    if (!id) return setRefusals([{ code: "malformed_identity_file" }]);
    keep(id);
    setNote("imported");
  };
  const register = async () => {
    if (!identity) return;
    setBusy(true);
    setRefusals([]);
    const r = await registerCommitment(identity.commitment.toString());
    setBusy(false);
    if (!r.ok) return setRefusals(r.refusals);
    setRegistered(await loadMyCommitment());
    setNote(r.rotated ? "rotated" : "registered");
  };

  return (
    <DockSection title={t("title")} description={t("note")}>
      <div className="flex flex-col gap-3 text-[12px]">
        <p className="text-text-soft break-all">{identity ? t("haveIdentity", { commitment: mine!.slice(0, 16) }) : t("noIdentity")}</p>
        <p className="flex items-center gap-2 text-[11px]">
          <Badge tone={matches ? "good" : registered ? "warn" : "neutral"}>{matches ? t("registeredThis") : registered ? t("registeredOther") : t("notRegistered")}</Badge>
          {registered ? <span className="text-muted">{t("since", { when: when(registered.at) })}</span> : null}
        </p>
        <div className="flex flex-wrap gap-2">
          {!identity ? (
            <Button size="sm" onClick={() => keep(newIdentity())}>
              {t("create")}
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={download}>
              {t("export")}
            </Button>
          )}
          <label className="border-line text-text-soft hover:text-text-strong inline-flex h-7 cursor-pointer items-center rounded-sm border px-2.5 text-[11px]">
            {t("import")}
            <input type="file" accept=".identity,application/json" className="sr-only" onChange={(e) => void upload(e.target.files?.[0])} />
          </label>
          {identity && !matches ? (
            <Button size="sm" disabled={busy} onClick={() => void register()}>
              {registered ? t("rotate") : t("register")}
            </Button>
          ) : null}
        </div>
        <ul className="text-muted list-disc pl-5 text-[11px]">
          <li>{t("ruleOnlyAnonymous")}</li>
          <li>{t("ruleRotation")}</li>
          <li>{t("ruleKeepFile")}</li>
          <li>{t("ruleLinkability")}</li>
        </ul>
        {note ? <p role="status" className="text-muted text-[11px]">{t(`notes.${note}`)}</p> : null}
        <Refusals refusals={refusals} />
      </div>
    </DockSection>
  );
}

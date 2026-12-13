/**
 * Attach an image or a recording to a response or a submission. The bytes go to the contract once (stored by their
 * sha256); what is cited is the returned part. The engine never sees the media itself: two independent renderers turn
 * it into text that every deciding seat reads, and the parties see those renderings.
 */
import { useRef, useState } from "react";
import { Button } from "@commandagi/ui";
import { useTranslations } from "./intl";
import { uploadMedia, type ContractActionResult, type Refusal } from "./api";
import type { MediaPart } from "./files";
import { Refusals } from "./Refusals";

export function MediaAttach({
  parts,
  onChange,
  disabled,
  upload = uploadMedia,
}: {
  parts: MediaPart[];
  onChange: (parts: MediaPart[]) => void;
  disabled?: boolean;
  /** How a file is stored: signed in (default), or anonymously under a proof (anonymity.ts). */
  upload?: (file: File) => Promise<ContractActionResult<{ part: MediaPart }>>;
}) {
  const t = useTranslations("app.contract.media");
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [refusals, setRefusals] = useState<Refusal[]>([]);
  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setRefusals([]);
    const added: MediaPart[] = [];
    for (const f of Array.from(files)) {
      const r = await upload(f);
      if (r.ok) added.push({ ...r.part, label: f.name });
      else setRefusals((x) => [...x, ...r.refusals]);
    }
    onChange([...parts, ...added]);
    setBusy(false);
    if (input.current) input.current.value = "";
  };
  return (
    <div className="flex flex-col gap-2">
      {parts.length ? (
        <ul className="flex flex-col gap-1 text-xs">
          {parts.map((p, i) => (
            <li key={`${p.sha256}-${i}`} className="text-text-soft flex items-center gap-2">
              <span>{t(`modality.${p.modality}`)}</span>
              <span className="truncate">{p.label ?? p.sha256.slice(0, 12)}</span>
              <span className="text-muted font-mono">{p.sha256.slice(0, 12)}</span>
              <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange(parts.filter((_, j) => j !== i))}>
                {t("remove")}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-2">
        <input ref={input} type="file" accept="image/*,audio/*" multiple hidden onChange={(e) => void pick(e.target.files)} />
        <Button size="sm" variant="secondary" disabled={disabled || busy} onClick={() => input.current?.click()}>
          {busy ? t("uploading") : t("attach")}
        </Button>
        <span className="text-muted text-xs">{t("note")}</span>
      </div>
      <Refusals refusals={refusals} />
    </div>
  );
}

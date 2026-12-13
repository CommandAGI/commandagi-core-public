/**
 * Name windows of streams as evidence (docs/integrity.md § evidence). Each is a stream folder's address, a window
 * (between two times, or around a moment), which records it picks, and optionally the trust lists that count and a
 * proof bundle file from this folder. The contract proves a cloud stream itself; a stream on a host needs the bundle
 * its owner's host made (`commandagi stream prove`). Attaching a bundle takes its stream and window, because the
 * contract refuses a bundle that proves anything else.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Button, Chip, Input } from "@commandagi/ui";
import type { Bundle } from "@commandagi/world/samples.js";
import { useTranslations } from "./intl";
import {
  PICKS,
  TRUST_LISTS,
  blankStreamPart,
  bundleMatches,
  bundleOf,
  isoOfInput,
  localInput,
  streamProblem,
  windowAround,
  type EvidencePart,
  type StreamPart,
} from "./files";

/** The files of the document's folder: paths from it (for the bundle picker), and a reader by such a path. */
export interface FolderFiles {
  list: () => Promise<string[]>;
  read: (ref: string) => Promise<ArrayBuffer | null>;
}

export function StreamAttach({ parts, onChange, files, disabled }: { parts: EvidencePart[]; onChange: (parts: EvidencePart[]) => void; files: FolderFiles | null; disabled?: boolean }) {
  const t = useTranslations("app.contract.stream");
  const [jsonFiles, setJsonFiles] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void files
      ?.list()
      .then((all) => live && setJsonFiles(all.filter((f) => f.toLowerCase().endsWith(".json"))))
      .catch(() => null);
    return () => {
      live = false;
    };
  }, [files]);
  const streams = parts.map((p, i) => [p, i] as const).filter((x): x is readonly [StreamPart, number] => x[0].type === "stream");
  const setAt = (i: number, next: StreamPart | null) => onChange(next ? parts.map((p, j) => (j === i ? next : p)) : parts.filter((_, j) => j !== i));
  return (
    <div className="flex flex-col gap-2">
      <p className="text-text-strong text-sm">{t("title")}</p>
      <p className="text-muted text-xs">{t("note")}</p>
      {streams.map(([p, i]) => (
        <StreamPartEditor key={i} part={p} onChange={(n) => setAt(i, n)} files={files} jsonFiles={jsonFiles} disabled={disabled} />
      ))}
      <Button size="sm" variant="secondary" className="self-start" disabled={disabled} onClick={() => onChange([...parts, blankStreamPart()])}>
        {t("add")}
      </Button>
    </div>
  );
}

function StreamPartEditor({
  part: p,
  onChange,
  files,
  jsonFiles,
  disabled,
}: {
  part: StreamPart;
  onChange: (p: StreamPart | null) => void;
  files: FolderFiles | null;
  jsonFiles: string[];
  disabled?: boolean;
}) {
  const t = useTranslations("app.contract.stream");
  const [mode, setMode] = useState<"between" | "around">("between");
  const [moment, setMoment] = useState(() => localInput(p.selector.to));
  const [before, setBefore] = useState("60");
  const [after, setAfter] = useState("0");
  const [kinds, setKinds] = useState((p.selector.kinds ?? []).join(", "));
  const [bundleRef, setBundleRef] = useState(p.bundle ?? "");
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const set = (patch: Partial<StreamPart>) => onChange({ ...p, ...patch });
  const setSelector = (patch: Partial<StreamPart["selector"]>) => set({ selector: { ...p.selector, ...patch } });

  // The attached bundle, read once, so a later change of window can be told apart from what it proves.
  useEffect(() => {
    let live = true;
    if (p.bundle && files) void files.read(p.bundle).then((b) => live && setBundle(b ? bundleOf(b) : null));
    else setBundle(null);
    return () => {
      live = false;
    };
  }, [p.bundle, files]);

  const around = (m: string, b: string, a: string) => {
    const w = windowAround(isoOfInput(m), Number(b || 0) * 1000, Number(a || 0) * 1000);
    if (w) setSelector(w);
  };
  const attach = async () => {
    const ref = bundleRef.trim();
    setBundleError(null);
    const bytes = ref && files ? await files.read(ref) : null;
    const b = bytes ? bundleOf(bytes) : null;
    if (!b) {
      setBundleError(t("bundleNotOne", { ref }));
      return;
    }
    setKinds((b.selector.kinds ?? []).join(", "));
    onChange({ ...p, stream: b.stream, selector: b.selector, bundle: ref });
  };
  const problem = streamProblem(p);
  const mismatch = !!p.bundle && !!bundle && !bundleMatches(p, bundle);
  const label = (text: string, el: ReactNode) => (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-text-soft">{text}</span>
      {el}
    </label>
  );

  return (
    <div className="bg-panel-2 flex flex-col gap-2 rounded-lg p-3" data-stream-part>
      {label(t("address"), <Input className="font-mono" value={p.stream} onChange={(e) => set({ stream: e.target.value })} placeholder={t("addressHint")} />)}
      <div className="flex flex-wrap gap-2">
        {(["between", "around"] as const).map((m) => (
          <Chip key={m} selected={mode === m} onClick={() => setMode(m)}>
            {/* Each key named literally: `t(m)` is a computed key, so no check can tell which copy the chip reads. */}
            {m === "between" ? t("between") : t("around")}
          </Chip>
        ))}
      </div>
      {mode === "between" ? (
        <div className="flex flex-wrap gap-2">
          {label(t("from"), <Input type="datetime-local" step="0.001" value={localInput(p.selector.from)} onChange={(e) => setSelector({ from: isoOfInput(e.target.value) })} />)}
          {label(t("to"), <Input type="datetime-local" step="0.001" value={localInput(p.selector.to)} onChange={(e) => setSelector({ to: isoOfInput(e.target.value) })} />)}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {label(t("moment"), <Input type="datetime-local" step="0.001" value={moment} onChange={(e) => (setMoment(e.target.value), around(e.target.value, before, after))} />)}
          {label(t("beforeS"), <Input inputMode="decimal" value={before} onChange={(e) => (setBefore(e.target.value), around(moment, e.target.value, after))} />)}
          {label(t("afterS"), <Input inputMode="decimal" value={after} onChange={(e) => (setAfter(e.target.value), around(moment, before, e.target.value))} />)}
        </div>
      )}
      <p className="text-muted font-mono text-xs">{t("window", { from: p.selector.from || "—", to: p.selector.to || "—" })}</p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-text-soft text-xs">{t("pickLabel")}</span>
        {PICKS.map((k) => (
          <Chip key={k} selected={(p.selector.pick ?? "last") === k} onClick={() => setSelector({ pick: k })}>
            {t(`pick.${k}`)}
          </Chip>
        ))}
      </div>
      {label(
        t("kinds"),
        <Input
          value={kinds}
          onChange={(e) => {
            setKinds(e.target.value);
            const list = e.target.value.split(",").map((s) => s.trim()).filter(Boolean);
            const { kinds: _drop, ...rest } = p.selector;
            set({ selector: list.length ? { ...rest, kinds: list } : rest });
          }}
        />,
      )}
      <div className="flex flex-col gap-1">
        <span className="text-text-soft text-xs">{t("trust")}</span>
        <div className="flex flex-wrap gap-1.5">
          {TRUST_LISTS.map((name) => {
            const on = p.trust?.includes(name) ?? false;
            return (
              <Chip key={name} selected={on} onClick={() => set({ trust: on ? (p.trust ?? []).filter((x) => x !== name) : [...(p.trust ?? []), name] })}>
                {name}
              </Chip>
            );
          })}
        </div>
      </div>
      {p.bundle ? (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-text-soft">{t("bundleAttached", { ref: p.bundle })}</span>
          <Button size="sm" variant="ghost" disabled={disabled} onClick={() => (setBundleRef(""), onChange({ ...p, bundle: undefined }))}>
            {t("removeBundle")}
          </Button>
        </div>
      ) : (
        label(
          t("bundle"),
          <div className="flex gap-2">
            <Input list="contract-stream-bundles" value={bundleRef} onChange={(e) => setBundleRef(e.target.value)} placeholder={t("bundleHint")} />
            <datalist id="contract-stream-bundles">
              {jsonFiles.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
            <Button size="sm" variant="secondary" disabled={disabled || !bundleRef.trim() || !files} onClick={() => void attach()}>
              {t("attachBundle")}
            </Button>
          </div>,
        )
      )}
      {bundleError ? <p className="text-warn text-xs">{bundleError}</p> : null}
      {mismatch ? <p className="text-warn text-xs">{t("bundleMismatch")}</p> : null}
      {problem ? <p className="text-warn text-xs">{t(`problem.${problem}`)}</p> : null}
      <Button size="sm" variant="ghost" className="self-start" disabled={disabled} onClick={() => onChange(null)}>
        {t("remove")}
      </Button>
    </div>
  );
}

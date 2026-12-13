"use client";

/**
 * THE BOARD JOINED TO A 3D MODEL (docs/eda-authoring.md § a part's engineering data): the board editor's panel of
 * `pcb_bodies`. Each component by its designator and part number against the bodies of a 3D document, read at depth
 * in the page (each placed `.3d.tsx` run in the page's worker: `placedBodies`), with the same join as the host's tool
 * and `commandagi check --bodies` (`mapBodies`). A report: nothing is written.
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Link2, XCircle } from "lucide-react";
import { IconAction, InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { mapBodies, type BodyMap, type BodyMatch, type ComponentIdentity } from "@commandagi/3d-core/engineering";
import { placedBodies } from "@commandagi/app-3d-design/ui/model/placed-parts";
import { runThreeD } from "@commandagi/app-3d-design/ui/model/run-threed";
import { useTranslations } from "../../messages";
import type { ReadSibling } from "../lib/drive-libs";

const THREED = /\.3d\.(?:[jt]sx|py|rs)$/i;
const STATUS_ICON: Record<BodyMatch, typeof CheckCircle2> = { mapped: CheckCircle2, pn_mismatch: AlertTriangle, missing: XCircle };

/** `rel` read from the folder `dir` (both relative to the board's folder); a leading `..` stays. */
function within(dir: string, rel: string): string {
  const out: string[] = [];
  for (const p of (dir ? `${dir}/${rel}` : rel).split("/")) {
    if (p === "" || p === ".") continue;
    if (p === ".." && out.length && out.at(-1) !== "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}
const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const decode = (bytes: ArrayBuffer | Uint8Array) => new TextDecoder().decode(bytes);

/** The join of `components` to the 3D document `model` (a path from the board's folder), read through `read`. */
export async function joinBoardBodies(components: readonly ComponentIdentity[], model: string, read: ReadSibling): Promise<BodyMap> {
  const bytes = await read(model);
  if (!bytes) throw new Error(`${model} cannot be read`);
  const at = dirOf(model);
  const readFrom = (dir: string) => async (rel: string) => read(within(dir, rel));
  const doc = await runThreeD(decode(bytes), model, readFrom(at));
  const bodies = await placedBodies(doc, {
    read: async (path) => read(within(at, path)),
    open: (path, placed) => runThreeD(decode(placed), path, readFrom(within(at, dirOf(path)))),
  });
  return mapBodies(components, bodies);
}

export default function BodiesPanel({
  components,
  readSibling,
  listFiles,
}: {
  /** The board's components: each designator with its part number (`CommandAGI IPN`). */
  components: ComponentIdentity[];
  readSibling: ReadSibling;
  listFiles?: EditorSurfaceProps["listFiles"];
}) {
  const t = useTranslations("editors.eda.bodiesPanel");
  const [model, setModel] = useState("");
  const [offered, setOffered] = useState<string[]>([]);
  const [map, setMap] = useState<BodyMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The 3D documents beside the board, offered as the model; any path from the board's folder may be typed.
  useEffect(() => {
    if (!listFiles) return;
    let live = true;
    void listFiles("folder")
      .then((files) => {
        if (!live) return;
        const names = files.map((f) => f.name).filter((n) => THREED.test(n)).sort();
        setOffered(names);
        setModel((m) => m || names[0] || "");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [listFiles]);

  const join = useCallback(async () => {
    const path = model.trim();
    if (!THREED.test(path)) {
      setError(t("notThreeD"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setMap(await joinBoardBodies(components, path, readSibling));
    } catch (e) {
      setMap(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [model, components, readSibling, t]);

  return (
    <InspectorSection title={t("title")} id="bodies" defaultOpen={false}>
      <div className="eda-bodies" data-testid="pcb-bodies">
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <input
            className="eda-bodies-model"
            data-testid="pcb-bodies-model"
            aria-label={t("modelLabel")}
            title={t("modelLabel")}
            placeholder={t("modelPlaceholder")}
            list="pcb-bodies-models"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void join();
            }}
            style={{ flex: 1, minWidth: 0 }}
          />
          <datalist id="pcb-bodies-models">
            {offered.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
          <IconAction label={t("join")} onClick={() => void join()} disabled={busy || !model.trim()} data-testid="pcb-bodies-join">
            <Link2 size={14} />
          </IconAction>
        </div>
        {error && (
          <p className="cagi-panel-error" role="alert" data-testid="pcb-bodies-error">
            {error}
          </p>
        )}
        {!map && !error && <InspectorEmpty>{busy ? t("reading") : t("empty")}</InspectorEmpty>}
        {map && (
          <>
            <div className="muted" data-testid="pcb-bodies-counts" data-mapped={map.counts.mapped} data-pn-mismatch={map.counts.pn_mismatch} data-missing={map.counts.missing}>
              {t("counts", { mapped: map.counts.mapped, mismatch: map.counts.pn_mismatch, missing: map.counts.missing })}
            </div>
            <ul className="eda-bodies-rows" style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {map.rows.map((row) => {
                const Icon = STATUS_ICON[row.status];
                const label = t(`status.${row.status}`);
                return (
                  <li key={row.ref} data-testid="pcb-bodies-row" data-ref={row.ref} data-status={row.status} title={label} style={{ display: "flex", gap: 6, alignItems: "baseline" }}>
                    <Icon size={12} aria-label={label} />
                    <strong>{row.ref}</strong>
                    {row.partNumber && <span className="muted">{row.partNumber}</span>}
                    <span>{row.bodies.length ? row.bodies.map((b) => (b.partNumber ? `${b.name} (${b.partNumber})` : b.name)).join(", ") : t("noBody")}</span>
                  </li>
                );
              })}
            </ul>
            {map.unclaimed.length > 0 && (
              <>
                <div className="muted">{t("unclaimed", { count: map.unclaimed.length })}</div>
                <ul className="eda-bodies-unclaimed" style={{ listStyle: "none", padding: 0, margin: 0 }}>
                  {map.unclaimed.map((b) => (
                    <li key={b.id} data-testid="pcb-bodies-unclaimed" title={b.file ?? b.id}>
                      {b.name} <span className="muted">{b.partNumber}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </InspectorSection>
  );
}

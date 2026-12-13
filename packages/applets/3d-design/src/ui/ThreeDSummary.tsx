"use client";

// Read-only 3D summary — for a 3D document in code (`.3d.tsx`), a clean monochrome card: part name,
// units, the timeline feature list, and the parameter list. The 65MB OCCT kernel is NOT loaded here
// (it stays in the fullscreen editor + the mesh ThreeDModelViewer); this only runs the code in the page's
// sandbox and reads the graph it declares. Lazily imported by the viewer surface.

import { useEffect, useState } from "react";
import { documentOfGraph, emptyThreeD } from "./model/code-source";
import { threeDStem } from "./model/run-threed";
import type { ThreeDDocument, Feature } from "@commandagi/3d-core/types";
import { useTranslations } from "../messages";
import { featureList } from "@commandagi/3d-core/feature-graph";

interface Props {
  url: string;
  name: string;
  className?: string;
}

// Suffix keys resolved against the `featureTypes.*` catalog group at the render site
// (`t(`featureTypes.${f.type}`)`) — same dynamic-key-suffix pattern as sketchToolbar's
// CONSTRAINT_DEFS / sculptMode's TOOLS. This is a partial map on purpose: FeatureType has many more
// members than these 13 (e.g. linearPattern/circularPattern/combine/volume/...), and any type not in
// this set falls through to its raw, untranslated type string — matching the original behavior.
const KNOWN_FEATURE_TYPES = new Set([
  "sketch",
  "extrude",
  "revolve",
  "sweep",
  "loft",
  "fillet",
  "chamfer",
  "shell",
  "hole",
  "pattern",
  "mirror",
  "boolean",
  "draft",
]);

export default function ThreeDSummary({ url, name, className }: Props) {
  const t = useTranslations("editors.3d-design.threeDSummary");
  const [doc, setDoc] = useState<ThreeDDocument | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    setDoc(null);
    fetch(url)
      .then((r) => r.text())
      .then(async (text) => {
        if (!text.trim()) return emptyThreeD(threeDStem(name));
        const { runInWorker } = await import("@commandagi/document/code");
        // A summary counts features and never draws a texture, so data files are not read.
        return documentOfGraph((await runInWorker({ path: name, source: text, inputs: {} })).graph);
      })
      .then((read) => {
        if (alive) setDoc(read);
      })
      .catch((e: unknown) => {
        if (alive) setError(String((e as Error)?.message || e));
      });
    return () => {
      alive = false;
    };
  }, [url, name]);

  if (error) {
    return (
      <div className="bg-bg text-muted grid h-full w-full place-items-center p-4 text-center text-xs">
        {t("readError")}
      </div>
    );
  }
  if (!doc) {
    return (
      <div className="bg-bg text-muted grid h-full w-full place-items-center text-xs">
        {t("loadingLabel")}
      </div>
    );
  }

  const features: Feature[] = featureList(doc);
  const params = Object.values(doc.parameters ?? {});

  return (
    <div className={className ?? "bg-bg h-full w-full overflow-auto"}>
      <div className="mx-auto max-w-2xl p-4 sm:p-6">
        <div className="border-line bg-panel rounded-2xl border p-4 sm:p-5">
          <div className="text-text text-base font-semibold">{doc.name || name}</div>
          <div className="text-muted mt-0.5 text-xs">
            {t("featureCount", { count: features.length })} · {doc.units}
          </div>
        </div>

        <div className="border-line bg-panel mt-3 rounded-2xl border">
          <div className="border-line text-muted border-b px-4 py-2.5 text-xs font-medium uppercase tracking-wide">
            {t("timelineLabel")}
          </div>
          {features.length === 0 ? (
            <div className="text-muted px-4 py-4 text-xs">{t("noFeaturesLabel")}</div>
          ) : (
            <ol className="divide-line divide-y">
              {features.map((f, i) => (
                <li key={f.id} className="flex items-center gap-3 px-4 py-2">
                  <span className="text-muted w-5 shrink-0 text-right font-mono text-[11px]">
                    {i + 1}
                  </span>
                  <span className="bg-panel-2 text-muted rounded-md px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide">
                    {KNOWN_FEATURE_TYPES.has(f.type) ? t(`featureTypes.${f.type}`) : f.type}
                  </span>
                  <span className="text-text min-w-0 flex-1 truncate text-sm">
                    {f.name || f.type}
                  </span>
                  {f.suppressed && (
                    <span className="text-muted shrink-0 text-[10px]">{t("suppressedBadge")}</span>
                  )}
                  {f.error && <span className="text-bad shrink-0 text-[10px]">{t("errorBadge")}</span>}
                </li>
              ))}
            </ol>
          )}
        </div>

        {params.length > 0 && (
          <div className="border-line bg-panel mt-3 rounded-2xl border">
            <div className="border-line text-muted border-b px-4 py-2.5 text-xs font-medium uppercase tracking-wide">
              {t("parametersLabel")}
            </div>
            <ul className="divide-line divide-y">
              {params.map((p) => (
                <li key={p.name} className="flex items-center gap-3 px-4 py-2">
                  <span className="text-text min-w-0 flex-1 truncate font-mono text-[13px]">
                    {p.name}
                  </span>
                  <span className="text-text shrink-0 font-mono text-[13px]">
                    {p.value}
                    {p.unit ? ` ${p.unit}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

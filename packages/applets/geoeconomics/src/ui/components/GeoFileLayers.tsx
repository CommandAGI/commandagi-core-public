"use client";

/**
 * Geo's FILE-BACKED layers — the project's `.geolayer.tsx` files plus the scenario impact map, in draw order.
 *
 * These render at the foot of the shared Layers tab, under the studio's declared strata. They cannot be
 * declared like those, because they are not a fixed list: each is a file with its own name, dataset,
 * scale, legend, opacity and position in the stack, and the set changes as the project does. The old
 * collapsed "Layers 7" toolbar chip had to hide all of that behind a count, which is why people kept it
 * pinned open.
 *
 * Impact is one of the rows. It used to be a second mechanism entirely — its own store flag, its own chip,
 * its own branch in the resolver — for a thing that has values per entity, a diverging scale and a legend,
 * i.e. a layer. The only thing that distinguished it is that a RUN produces it rather than a file, which
 * is a fact about where its bytes come from.
 */
import { Icons, cn } from "@commandagi/ui";
import { useTranslations } from "../intl";
import { useGeo } from "../lib/store";
import { IMPACT_LAYER } from "@commandagi/app-geoeconomics/layers";
import { useResolvedLayers } from "./useResolvedLayers";
import type { FileEntry } from "../lib/host";
import { geoFileName } from "@commandagi/app-geoeconomics/code-files";

export function GeoFileLayers({ layerFiles }: { layerFiles: FileEntry[] }) {
  const t = useTranslations("app.geo.fileLayers");
  const enabled = useGeo((s) => s.enabledLayers);
  const toggleLayer = useGeo((s) => s.toggleLayer);
  const reorder = useGeo((s) => s.reorderLayer);
  const overrides = useGeo((s) => s.layerOverrides);
  const setOverride = useGeo((s) => s.setLayerOverride);
  const resolved = useResolvedLayers();
  const byPath = new Map(resolved.map((r) => [r.path, r]));

  const rows: Array<{ path: string; name: string; derived: boolean }> = [
    ...layerFiles.map((f) => ({
      path: f.path,
      name: geoFileName(f.name),
      derived: false,
    })),
    { path: IMPACT_LAYER, name: t("scenarioImpact"), derived: true },
  ];

  return (
    <section className="flex flex-col gap-0.5">
      <span className="text-muted px-1 pb-0.5 text-xs font-semibold uppercase tracking-wider">
        {t("projectLayers")}
      </span>
      <div className="flex flex-col gap-1">
        {rows.length === 0 ? (
          <p className="text-muted px-1 py-3 text-xs leading-5">{t("empty")}</p>
        ) : (
          rows.map((row) => {
            const on = enabled.includes(row.path);
            const live = byPath.get(row.path);
            const opacity = overrides[row.path]?.opacity ?? live?.layer.opacity ?? 0.8;
            const index = enabled.indexOf(row.path);
            return (
              <div
                key={row.path}
                className={cn(
                  "bg-surface shrink-0 rounded-2xl border",
                  on ? "border-line" : "border-line-soft",
                )}
              >
                <div className="flex items-center gap-1.5 p-1.5">
                  <NakedIcon
                    label={
                      on ? t("hideLayer", { name: row.name }) : t("showLayer", { name: row.name })
                    }
                    pressed={on}
                    onClick={() => toggleLayer(row.path)}
                  >
                    {on ? (
                      <Icons.Eye className="h-3.5 w-3.5" />
                    ) : (
                      <Icons.EyeOff className="h-3.5 w-3.5" />
                    )}
                  </NakedIcon>
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-xs font-medium",
                      on ? "text-text-strong" : "text-muted",
                    )}
                  >
                    {row.name}
                  </span>
                  {row.derived && (
                    <span
                      className="text-muted shrink-0 text-xs uppercase tracking-wide"
                      title={t("derivedTitle")}
                    >
                      {t("runBadge")}
                    </span>
                  )}
                  {on && index > 0 && (
                    <NakedIcon
                      label={t("reorderLower", { name: row.name })}
                      onClick={() => reorder(row.path, -1)}
                    >
                      <Icons.ArrowUp className="h-3.5 w-3.5" />
                    </NakedIcon>
                  )}
                </div>
                {on && (
                  <div className="border-line-soft flex flex-col gap-1.5 border-t px-2 py-1.5">
                    <label className="flex items-center gap-2">
                      <span className="text-muted w-12 shrink-0 text-xs uppercase tracking-wide">
                        {t("opacity")}
                      </span>
                      <input
                        type="range"
                        min={0.05}
                        max={1}
                        step={0.05}
                        value={opacity}
                        onChange={(e) => setOverride(row.path, { opacity: Number(e.target.value) })}
                        className="min-w-0 flex-1 accent-[var(--accent)]"
                        aria-label={t("opacityAria", { name: row.name })}
                      />
                      <span className="text-muted w-8 shrink-0 text-right font-mono text-xs tabular-nums">
                        {Math.round(opacity * 100)}
                      </span>
                    </label>
                    {live && !live.loading && live.values.size > 0 && (
                      <p className="text-muted text-xs">
                        {t("entitiesCount", { count: live.values.size })}
                        {live.units ? ` · ${live.units}` : ""}
                      </p>
                    )}
                    {live?.loading && <p className="text-muted text-xs">{t("loading")}</p>}
                    {live && !live.loading && live.values.size === 0 && (
                      <p className="text-warn text-xs">
                        {row.derived ? t("noRun") : t("noValues")}
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

function NakedIcon({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "active:text-accent grid h-6 w-6 shrink-0 place-items-center transition-colors focus-visible:outline-none",
        pressed === false
          ? "text-muted/50 hover:text-text-soft"
          : "text-text-soft/70 hover:text-text-strong",
      )}
    >
      {children}
    </button>
  );
}

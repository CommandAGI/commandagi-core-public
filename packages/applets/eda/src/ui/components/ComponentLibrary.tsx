import { useMemo, useState } from "react";
import {
  builtinCatalog,
  filterParts,
  familiesOf,
  ALL_CATEGORIES,
  EMPTY_FILTERS,
  type CatalogPart,
  type CatalogFilters,
  type PartCategory,
  type PadTech,
} from "../lib/libs/builtin-catalog";
import { useTranslations } from "../../messages";

/** MIME type carried on the HTML5 drag when dragging a part onto the board. */
export const FOOTPRINT_DND_MIME = "application/x-cagi-footprint";

interface Props {
  /** Extra parts merged on top of the built-in catalog (e.g. sibling `.kicad_mod` libraries). */
  extraParts?: CatalogPart[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Called on select AND drag-start so the host can prefetch the footprint's `.kicad_mod` text. */
  onPrefetch?: (id: string) => void;
}

/** Draw a quick SVG thumbnail of a footprint by parsing its pad rectangles. */
function preview(mod: string | undefined) {
  if (!mod) return null;
  const pads: { x: number; y: number; w: number; h: number }[] = [];
  const re =
    /\(pad\s+"[^"]*"\s+\w+\s+\w+\s+\(at\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s+-?[\d.]+)?\)\s+\(size\s+([\d.]+)\s+([\d.]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(mod)))
    pads.push({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) });
  if (!pads.length) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of pads) {
    minX = Math.min(minX, p.x - p.w / 2);
    minY = Math.min(minY, p.y - p.h / 2);
    maxX = Math.max(maxX, p.x + p.w / 2);
    maxY = Math.max(maxY, p.y + p.h / 2);
  }
  const pad = 0.3;
  const vw = maxX - minX + pad * 2;
  const vh = maxY - minY + pad * 2;
  return (
    <svg
      width={38}
      height={26}
      viewBox={`${minX - pad} ${minY - pad} ${vw} ${vh}`}
      style={{ flex: "none" }}
      preserveAspectRatio="xMidYMid meet"
    >
      {pads.map((p, i) => (
        <rect
          key={i}
          x={p.x - p.w / 2}
          y={p.y - p.h / 2}
          width={p.w}
          height={p.h}
          rx={Math.min(p.w, p.h) * 0.2}
          fill="var(--accent, #c87f4f)"
          opacity={0.85}
        />
      ))}
    </svg>
  );
}

const TECHS: (PadTech | "all")[] = ["all", "SMD", "THT"];

/**
 * `PartCategory` values are this package's own controlled vocabulary (fixed to ten EDA component
 * kinds — never user data), so they're translated here via the local id->key-suffix pattern rather
 * than by giving `builtin-catalog.ts` a translator (it has no React/hook context). Resolved at the
 * render site with a template literal so `check-catalog-freshness.mjs` can still see the key.
 */
const CATEGORY_LABEL_KEY: Record<PartCategory, string> = {
  Resistor: "resistor",
  Capacitor: "capacitor",
  Inductor: "inductor",
  Diode: "diode",
  LED: "led",
  Transistor: "transistor",
  IC: "ic",
  Connector: "connector",
  Crystal: "crystal",
  Mechanical: "mechanical",
};

export default function ComponentLibrary({ extraParts, selectedId, onSelect, onPrefetch }: Props) {
  const t = useTranslations("editors.eda.componentLibrary");
  const [filters, setFilters] = useState<CatalogFilters>(EMPTY_FILTERS);
  const set = (patch: Partial<CatalogFilters>) => setFilters((f) => ({ ...f, ...patch }));

  const all = useMemo(() => [...builtinCatalog(), ...(extraParts ?? [])], [extraParts]);
  const families = useMemo(() => familiesOf(all), [all]);
  const results = useMemo(() => filterParts(all, filters), [all, filters]);

  const toggleCat = (c: PartCategory) =>
    set({
      categories: filters.categories.includes(c)
        ? filters.categories.filter((x) => x !== c)
        : [...filters.categories, c],
    });

  return (
    <div className="component-library">
      <div className="panel-h">{t("title")}</div>

      <input
        className="search-box"
        placeholder={t("searchPlaceholder")}
        value={filters.query}
        onChange={(e) => set({ query: e.target.value })}
      />

      <div className="cl-cats">
        {ALL_CATEGORIES.map((c) => {
          const label = t(`categories.${CATEGORY_LABEL_KEY[c]}`);
          return (
            <button
              key={c}
              className={`cl-chip ${filters.categories.includes(c) ? "active" : ""}`}
              onClick={() => toggleCat(c)}
              title={t("categoryFilterTitle", { category: label })}
            >
              {label}
            </button>
          );
        })}
      </div>

      <div className="cl-row">
        <div className="cl-seg" role="group" aria-label={t("padTechnologyLabel")}>
          {TECHS.map((tech) => (
            <button
              key={tech}
              className={filters.tech === tech ? "active" : ""}
              onClick={() => set({ tech })}
            >
              {tech === "all" ? t("allTech") : tech}
            </button>
          ))}
        </div>
        <select
          value={filters.family ?? ""}
          onChange={(e) => set({ family: e.target.value || null })}
          title={t("packageFamilyTitle")}
        >
          <option value="">{t("allFamilies")}</option>
          {families.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </div>

      <div className="cl-row">
        <label className="cl-pins">
          {t("pinsLabel")}
          <input
            type="number"
            min={0}
            placeholder="min"
            value={filters.minPins ?? ""}
            onChange={(e) =>
              set({ minPins: e.target.value === "" ? null : Number(e.target.value) })
            }
          />
          <span>–</span>
          <input
            type="number"
            min={0}
            placeholder="max"
            value={filters.maxPins ?? ""}
            onChange={(e) =>
              set({ maxPins: e.target.value === "" ? null : Number(e.target.value) })
            }
          />
        </label>
        {(filters.query ||
          filters.categories.length ||
          filters.tech !== "all" ||
          filters.family ||
          filters.minPins != null ||
          filters.maxPins != null) && (
          <button
            className="cl-clear"
            onClick={() => setFilters(EMPTY_FILTERS)}
            title={t("clearFiltersTitle")}
          >
            {t("clear")}
          </button>
        )}
      </div>

      <div className="cl-count muted">{t("resultCount", { count: results.length })}</div>

      <div className="cl-list">
        {results.length === 0 && (
          <div className="muted" style={{ fontSize: 11, padding: "8px 0" }}>
            {t("noResults")}
          </div>
        )}
        {results.slice(0, 400).map((p) => (
          <div
            key={p.id}
            className={`cl-item ${selectedId === p.id ? "active" : ""}`}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(FOOTPRINT_DND_MIME, p.id);
              e.dataTransfer.setData("text/plain", p.name);
              e.dataTransfer.effectAllowed = "copy";
              onPrefetch?.(p.id);
            }}
            onClick={() => {
              onPrefetch?.(p.id);
              onSelect(p.id);
            }}
            title={t("itemTooltip", {
              id: p.id,
              category: t(`categories.${CATEGORY_LABEL_KEY[p.category]}`),
              tech: p.tech,
              pinCount: p.pins,
              family: p.family,
            })}
          >
            {preview(p.mod)}
            <div className="cl-meta">
              <div className="cl-name">{p.name}</div>
              <div className="cl-badges">
                <span className="cl-badge">{p.tech}</span>
                <span className="cl-badge">{p.pins}p</span>
                <span className="cl-badge dim">{t(`categories.${CATEGORY_LABEL_KEY[p.category]}`)}</span>
              </div>
            </div>
          </div>
        ))}
        {results.length > 400 && (
          <div className="muted" style={{ fontSize: 11, padding: "6px 0" }}>
            {t("moreResults", { count: results.length - 400 })}
          </div>
        )}
      </div>
    </div>
  );
}

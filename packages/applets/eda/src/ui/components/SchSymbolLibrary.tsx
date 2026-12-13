import { useMemo, useState } from "react";
import { useTranslations } from "../../messages";

/** A placeable symbol already present in the schematic's lib_symbols table. */
export interface DocSymItem {
  id: string;
  pins: number;
  power: boolean;
}
/** A symbol available in a sibling `.kicad_sym` library (resolved + registered on place). */
export interface LibSymItem {
  lib: string;
  name: string;
}

type Cat = "Passive" | "Semiconductor" | "IC" | "Power" | "Connector" | "Other";

function categoryOf(id: string, power: boolean): Cat {
  if (power) return "Power";
  const s = id.toLowerCase();
  if (
    /(:|^)(r|c|l|cap|res|ind|fb|xtal|crystal)[_\d]/.test(s) ||
    /\b(resistor|capacitor|inductor)\b/.test(s)
  )
    return "Passive";
  if (/(:|^)(d|q|led|diode|transistor|mosfet|bjt|scr|triac)[_\d]/.test(s)) return "Semiconductor";
  if (
    s.includes("conn") ||
    s.includes("header") ||
    s.includes("jack") ||
    s.includes("usb") ||
    s.includes("terminal")
  )
    return "Connector";
  if (
    s.includes("gnd") ||
    s.includes("vcc") ||
    s.includes("vdd") ||
    s.includes("power") ||
    s.includes("+5") ||
    s.includes("+3")
  )
    return "Power";
  if (
    s.includes("mcu") ||
    s.includes("opamp") ||
    s.includes("regulator") ||
    s.includes("ic") ||
    s.includes("logic")
  )
    return "IC";
  return "Other";
}

const CATS: Cat[] = ["Passive", "Semiconductor", "IC", "Power", "Connector", "Other"];

const CAT_KEY: Record<Cat, string> = {
  Passive: "passive",
  Semiconductor: "semiconductor",
  IC: "ic",
  Power: "power",
  Connector: "connector",
  Other: "other",
};

interface Props {
  docSymbols: DocSymItem[];
  siblingSymbols: LibSymItem[];
  selectedId: string;
  onSelectDoc: (id: string) => void;
  onSelectLib: (lib: string, name: string) => void;
}

export default function SchSymbolLibrary({
  docSymbols,
  siblingSymbols,
  selectedId,
  onSelectDoc,
  onSelectLib,
}: Props) {
  const t = useTranslations("editors.eda.schSymbolLibrary");
  const [query, setQuery] = useState("");
  const [cats, setCats] = useState<Cat[]>([]);

  const q = query.trim().toLowerCase();
  const docFiltered = useMemo(
    () =>
      docSymbols.filter((s) => {
        if (cats.length && !cats.includes(categoryOf(s.id, s.power))) return false;
        return !q || s.id.toLowerCase().includes(q);
      }),
    [docSymbols, q, cats],
  );
  const libFiltered = useMemo(
    () =>
      siblingSymbols.filter((s) => {
        if (cats.length && !cats.includes(categoryOf(s.name, false))) return false;
        return !q || `${s.lib}:${s.name}`.toLowerCase().includes(q);
      }),
    [siblingSymbols, q, cats],
  );

  const toggle = (c: Cat) =>
    setCats((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));

  return (
    <div className="sch-lib">
      <input
        className="search-box"
        placeholder={t("searchPlaceholder")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="sch-lib-cats">
        {CATS.map((c) => (
          <button
            key={c}
            className={`sch-lib-chip ${cats.includes(c) ? "active" : ""}`}
            onClick={() => toggle(c)}
          >
            {t(`categories.${CAT_KEY[c]}`)}
          </button>
        ))}
      </div>

      <div className="sch-lib-count muted">
        {siblingSymbols.length > 0
          ? t("countWithLibraries", { count: docFiltered.length, libCount: libFiltered.length })
          : t("count", { count: docFiltered.length })}
      </div>

      <div className="sch-lib-list">
        {docFiltered.map((s) => (
          <div
            key={s.id}
            className={`sch-lib-item ${selectedId === s.id ? "active" : ""}`}
            onClick={() => onSelectDoc(s.id)}
            title={s.id}
          >
            <span className="sch-lib-name">{s.id}</span>
            <span className="sch-lib-badges">
              {s.power && <span className="sch-lib-badge">{t("powerBadge")}</span>}
              <span className="sch-lib-badge">{t("pinBadge", { count: s.pins })}</span>
            </span>
          </div>
        ))}

        {libFiltered.length > 0 && <div className="sch-lib-group">{t("libGroup")}</div>}
        {libFiltered.map((s) => (
          <div
            key={`${s.lib}:${s.name}`}
            className="sch-lib-item lib"
            onClick={() => onSelectLib(s.lib, s.name)}
            title={`${s.lib}: ${s.name}`}
          >
            <span className="sch-lib-name">{s.name}</span>
            <span className="sch-lib-badges">
              <span className="sch-lib-badge dim">{s.lib}</span>
            </span>
          </div>
        ))}

        {docFiltered.length === 0 && libFiltered.length === 0 && (
          <div className="muted" style={{ fontSize: 11, padding: "8px 0" }}>
            {t("noMatch")}
          </div>
        )}
      </div>
    </div>
  );
}

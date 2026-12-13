"use client";
import { Icons, cn } from "@commandagi/ui";
import type { EditorModeDef } from "@commandagi/document/editors";
import { useTranslations } from "../messages";

/**
 * The shared editor mode switcher — a segmented pill rendered in the FocusFrame toolbar so every
 * mode-bearing editor (Draw / Sheet / Studio) looks and behaves the same. A mode is a toolset/panels
 * view over the SAME document; switching never forks the doc. See docs/architecture/platform/EDITORS.md.
 */
export function ModeSwitcher<T extends string>({
  modes,
  active,
  onChange,
  compact = false,
  className,
}: {
  modes: readonly EditorModeDef[];
  active: T;
  onChange: (id: T) => void;
  /** Glyphs only, the name in the tooltip: for an editor whose one tool row also carries its modes (EDA). */
  compact?: boolean;
  className?: string;
}) {
  const t = useTranslations("editors.kit.mode");
  return (
    <div
      role="tablist"
      aria-label={t("switcherLabel")}
      className={cn("rounded-pill bg-panel-2 flex shrink-0 items-center gap-0.5 p-0.5", className)}
    >
      {modes.map((m) => {
        const Icon = m.icon ? (Icons as Record<string, typeof Icons.Pencil>)[m.icon] : undefined;
        const on = m.id === active;
        return (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={on}
            title={compact && m.hint ? `${m.label}: ${m.hint}` : (m.hint ?? m.label)}
            aria-label={compact ? m.label : undefined}
            onClick={() => onChange(m.id as T)}
            className={cn(
              "rounded-pill flex h-7 items-center gap-1.5 text-xs font-medium transition",
              compact && Icon ? "w-7 justify-center" : "px-2.5",
              on ? "bg-accent text-accent-on shadow-xs" : "text-text-soft hover:text-text-strong",
            )}
          >
            {Icon && <Icon className="h-4 w-4" />}
            <span className={compact && Icon ? "sr-only" : "hidden sm:inline"}>{m.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The honesty banner an editor shows when it opened a foreign format in `import` capability. */
export function ImportBanner({
  from,
  native,
  className,
}: {
  from: string;
  native: string;
  className?: string;
}) {
  const t = useTranslations("editors.kit.import");
  return (
    <div
      className={cn(
        "border-line bg-warn-soft text-text-soft flex items-center gap-2 border-b px-3 py-1.5 text-xs",
        className,
      )}
    >
      <Icons.Info className="h-3.5 w-3.5 shrink-0" />
      {/* ONE message with a `<name>` tag, not three fragments around the emphasis. Spanish moves the
          clause and Chinese moves the whole verb, and neither can be done to a sentence that has been
          cut into pieces by the JSX — see the note on `RichValues` in ../i18n.ts. `from` and `native`
          are DATA (the format the user opened, this editor's extension) and pass through untranslated. */}
      <span>
        {t.rich("banner", {
          from,
          native,
          name: (chunks) => <span className="text-text-strong font-medium">{chunks}</span>,
        })}
      </span>
    </div>
  );
}

/**
 * The ONE way the import contract is consumed: renders the {@link ImportBanner} iff this editor
 * actually opened a foreign format (`capability === "import"`). Returns null otherwise, so import-
 * capable editors (Draw / Sheet) drop it in unconditionally instead of re-deriving `capability ===
 * "import" && importedFrom` ad hoc. Native-only editors (cad/eda/data/video) MUST NOT mount it — the
 * consistent rule is "import-capable editors render the notice", not "everyone renders a null one".
 */
export function ImportNotice({
  capability,
  importedFrom,
  native,
  className,
}: {
  capability?: "own" | "import" | "view";
  importedFrom?: string;
  native: string;
  className?: string;
}) {
  if (capability !== "import" || !importedFrom) return null;
  return <ImportBanner from={importedFrom} native={native} className={className} />;
}

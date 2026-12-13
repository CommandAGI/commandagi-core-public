/**
 * Injectable host-service registry for the editor UI kit.
 *
 * Editor UIs (formerly under deployments/platform/cloudflare/web-app-worker/src/editors/<domain>) must NOT reach into the web app's
 * `@/components/{confirm,Toast,LoadingScreen}` or `@/lib/track` internals — that is what lets an
 * app UI later live in its own repo depending only on `@commandagi/appkit-ui`. Instead they import
 * these thin delegating fns from the kit; the HOST (deployments/platform/cloudflare/web-app-worker's EditorHost) injects the real
 * implementations once at module load via {@link setEditorHost}.
 *
 * Until a host injects, safe no-op defaults keep everything callable (confirm → false, prompt →
 * null, toast → 0, track → noop) so an editor mounted outside EditorHost degrades gracefully.
 *
 * The fifth service, {@link formatContext}, is the RESOLVED VIEWER — see the long note above it, because
 * its default is the one place where "safe no-op" and `@commandagi/core/format`'s "there is no default"
 * had to be reconciled rather than averaged.
 */

import {
  formatDate as formatDateWith,
  formatNumber as formatNumberWith,
  type DateInput,
  type DateStyle,
  type FormatContext,
  type NumberStyle,
} from "@commandagi/primitives/format";

export type { DateInput, DateStyle, FormatContext, NumberStyle };

// ─── Types (mirror deployments/platform/cloudflare/web-app-worker/src/components/{confirm,Toast}.tsx) ─────────────────

export type ConfirmOptions = {
  /** A short question — "Delete this snapshot?" */
  title: string;
  /** One plain sentence of consequence — "This can't be undone." */
  body?: string;
  /** Label on the confirming button (default "Confirm", or "Delete" when `danger`). */
  confirmLabel?: string;
  /** Label on the way out (default "Cancel"). */
  cancelLabel?: string;
  /** Destructive actions get the danger-tone button. */
  danger?: boolean;
};

export type PromptOptions = {
  /** A short ask — "Name this strip". */
  title: string;
  /** One plain helper sentence under the field. */
  body?: string;
  placeholder?: string;
  /** Pre-filled value (e.g. the current label when renaming). */
  initialValue?: string;
  /** Label on the confirming button (default "Save"). */
  confirmLabel?: string;
  /** `url` gets URL keyboard + inputmode on mobile. */
  kind?: "text" | "url";
};

export type Tone = "error" | "info" | "success";

export type EditorHostServices = {
  confirmSheet: (o: ConfirmOptions) => Promise<boolean>;
  promptSheet: (o: PromptOptions) => Promise<string | null>;
  toast: (m: string, tone?: Tone) => number;
  track: (name: string, props?: Record<string, unknown>) => void;
  /**
   * THE RESOLVED VIEWER — the locale + timezone every number and date in editor chrome is formatted
   * for. `null` means **no host has published one**, which is a real state and not a locale; see
   * {@link fmtNumber} for what the bound helpers do with it.
   *
   * A getter rather than a value because {@link setEditorHost} is called ONCE at module load, before
   * React has resolved anything. The host publishes a live read (deployments/platform/cloudflare/web-app-worker's `EditorHost` assigns from
   * `useFormatContext()` during its render, above every editor surface), so a viewer who changes their
   * language in Settings is picked up on the next render rather than needing a reload.
   */
  formatContext: () => FormatContext | null;
  /**
   * The person's settings (settings.json, one settings model): `get` reads the merged value of a key, `update`
   * writes it at the person's own level, `on` calls back after any level changes. An app's keys are declared by
   * its app entry (apps.json `settings`, named `<app>.<name>`). `null` when no host has settings.
   */
  settings: {
    get: (key: string) => unknown;
    update: (key: string, value: unknown) => Promise<void>;
    on: (listener: () => void) => () => void;
  } | null;
  /**
   * The workbench's terminal menu (packages/appkit/workbench/terminals.js): a new terminal on a machine, or a pane
   * connected to one of the host's open terminal sessions. `null` where no workbench shows terminals.
   */
  terminalMenu: ((anchor: Element) => void) | null;
  /**
   * The product the editors are mounted in, by the name a person knows it by: what a file they export says wrote it
   * (a DXF's registered application, a document's producer). VibeCAD's studio sets its own.
   */
  product: { name: string };
};

// ─── The injectable singleton ──────────────────────────────────────────────────

let host: EditorHostServices = {
  confirmSheet: () => Promise.resolve(false),
  promptSheet: () => Promise.resolve(null),
  toast: () => 0,
  track: () => {},
  // NOT `() => ({ locale: "en-US", timeZone: "UTC" })`. See the note on `fmtNumber`.
  formatContext: () => null,
  settings: null,
  terminalMenu: null,
  product: { name: "CommandAGI" },
};

/** Called ONCE by the host (EditorHost) at module scope to wire the real implementations. */
export function setEditorHost(partial: Partial<EditorHostServices>): void {
  host = { ...host, ...partial };
}

// ─── Delegating fns editor UIs import ──────────────────────────────────────────

export function confirmSheet(opts: ConfirmOptions): Promise<boolean> {
  return host.confirmSheet(opts);
}
export function promptSheet(opts: PromptOptions): Promise<string | null> {
  return host.promptSheet(opts);
}
export function toast(message: string, tone?: Tone): number {
  return host.toast(message, tone);
}
export const toastError = (message: string): number => host.toast(message, "error");
export const toastSuccess = (message: string): number => host.toast(message, "success");
/** Whether this host shows terminals (an editor offers its terminal icon only then). */
export const hasTerminals = (): boolean => !!host.terminalMenu;
/** Open the terminal menu at `anchor` (the editor's terminal icon). */
export function openTerminalMenu(anchor: Element): void {
  host.terminalMenu?.(anchor);
}
export function track(name: string, props?: Record<string, unknown>): void {
  host.track(name, props);
}
/** The name of the product the editors are mounted in (EditorHostServices `product`): an exported file's writer. */
export const productName = (): string => host.product.name;

// ─── Settings ──────────────────────────────────────────────────────────────────

/** The merged value of setting `key`, or `fallback` when no host has settings or the key is unset. */
export function editorSetting<T>(key: string, fallback: T): T {
  const value = host.settings?.get(key);
  return value === undefined || value === null ? fallback : (value as T);
}
/** Write setting `key` at the person's own level. Without a host there is nowhere to keep it: it rejects. */
export function updateEditorSetting(key: string, value: unknown): Promise<void> {
  return host.settings
    ? host.settings.update(key, value)
    : Promise.reject(new Error(`no settings to keep ${key} in`));
}
/** Call `listener` after any settings level changes. → unsubscribe. */
export function onEditorSettings(listener: () => void): () => void {
  return host.settings?.on(listener) ?? (() => {});
}

// ─── Formatting ────────────────────────────────────────────────────────────────

/**
 * The resolved viewer, or `null` when no host has published one. Editor code should normally reach for
 * {@link fmtNumber} / {@link fmtDate}; take this directly only when you need to pass a `FormatContext`
 * on to a `@commandagi/core/format` function the kit does not bind yet.
 */
export function formatContext(): FormatContext | null {
  return host.formatContext();
}

/**
 * WHAT HAPPENS WHEN NO HOST HAS INJECTED, AND WHY IT IS NOT AN AMBIENT DEFAULT.
 *
 * Two rules meet here and they pull in opposite directions.
 *
 * This registry's convention is a *safe no-op* default, so an editor mounted outside a host still
 * works (confirm → false, toast → 0). `@commandagi/core/format`'s convention is that **there is no
 * default at all** — every function takes a required `FormatContext`, enforced by its signature, and
 * `deployments/platform/cloudflare/web-app-worker`'s `useFormatContext()` throws rather than defaulting. That is not stylistic: per
 * .old/docs/product/I18N.md §4 the ONE defect this whole workstream exists to delete is a formatter reading
 * a locale out of the ambient environment and returning a plausible-looking wrong string. Restoring
 * an ambient `en-US` here would reintroduce exactly that, one layer down and behind a seam nobody
 * looks at — and it would do it for the deepest-in-funnel users in the product.
 *
 * So the reconciliation is: **an editor with no host has no viewer, and it renders the value
 * UNFORMATTED.** Not localized-for-nobody. `1234`, never `1,234` and never `1.234`; `2026-08-11`,
 * never `11/08/2026`. Those forms are not any locale's rendering — no grouping separator, no locale
 * decimal mark, ISO-8601 for instants — so:
 *
 *   - it cannot be mistaken for a correct localized answer by a reviewer or a screenshot, which is the
 *     precise failure mode of an ambient default; and
 *   - it cannot show a German viewer American separators, because it shows nobody's separators.
 *
 * Three alternatives were considered and rejected:
 *
 *   - **Throw, matching `useFormatContext()`.** Right inside `deployments/platform/cloudflare/web-app-worker`, wrong at a library boundary:
 *     11 editor packages' own unit tests mount these components with no host, and so does any future
 *     standalone embed. Turning a formatting concern into a mount failure is loud in a place where
 *     there is no viewer to protect.
 *   - **Render the fallback (`—`).** A row count of "—" discards the datum. Showing `1234` unstyled is
 *     strictly more useful and strictly less wrong than showing nothing.
 *   - **A module-level "current locale" the editor sets at startup.** That is the ambient default with
 *     an extra step, and it is what the core module's required-parameter signature exists to forbid.
 *
 * The state is still made loud, by the only means a library that must not crash has: a ONE-SHOT
 * `console.warn` (see {@link warnNoViewer}). One-shot rather than per-call because these helpers run
 * per grid row, and a warning that fires ten thousand times is a warning nobody reads.
 */
let warnedNoViewer = false;
function warnNoViewer(): void {
  if (warnedNoViewer) return;
  warnedNoViewer = true;
  console.warn(
    "[appkit-ui] Formatting with NO RESOLVED VIEWER: no host has published a FormatContext, so " +
      "numbers and dates in editor chrome are rendering unformatted (no grouping separator, ISO-8601 " +
      "dates) rather than in a guessed locale. A host injects it with " +
      "`setEditorHost({ formatContext })` — deployments/platform/cloudflare/web-app-worker does this in src/editors/EditorHost.tsx. See " +
      ".old/docs/product/I18N.md §4.",
  );
}

/**
 * Format a number for the viewer the host published — the kit-bound counterpart of
 * `formatNumber(value, ctx, style)`.
 *
 * Bound (no `ctx` parameter) rather than re-exported, because the point of the seam is that editor code
 * never holds a `FormatContext`: it has no request, no user row, and no way to resolve one. Threading a
 * context down through a grid cell would mean every intermediate component in `app-sheet` grows a prop
 * whose only correct value is "whatever the host said".
 *
 * Only `fmtNumber` and {@link fmtDate} are bound, and deliberately: those are the two the Phase 8 sites
 * actually need (row counts, vertex counts, one autosave timestamp). The core module also has
 * `formatCurrency` / `formatBytes` / `formatPercent` / `formatDuration` / `formatRelative` /
 * `formatDecimal` / `formatList`, and each is a four-line addition here when an editor gains a call
 * site for it. That order is on purpose — §4 records that this module's *first* preset set was picked
 * by taste and its second by four independent passes reporting the same measured gaps. A speculative
 * wrapper has no gap behind it.
 */
export function fmtNumber(
  value: number | null | undefined,
  style: NumberStyle = "auto",
  fallback = "—",
): string {
  const ctx = host.formatContext();
  if (ctx) return formatNumberWith(value, ctx, style, fallback);
  if (value === null || value === undefined || !Number.isFinite(value)) return fallback;
  warnNoViewer();
  // Locale-INDEPENDENT digits. `String`/`toFixed` always emit ASCII digits and a `.` decimal mark with
  // no grouping, which is not how any locale writes a number — that is the property we want here.
  if (style === "integer") return String(Math.round(value));
  if (style === "decimal") return value.toFixed(2);
  return String(value);
}

/**
 * Format an instant for the viewer the host published — the kit-bound counterpart of
 * `formatDate(value, ctx, style)`. See {@link fmtNumber} for the binding rationale and the no-viewer
 * behaviour.
 */
export function fmtDate(
  value: DateInput | null | undefined,
  style: DateStyle = "date",
  fallback = "—",
): string {
  const ctx = host.formatContext();
  if (ctx) return formatDateWith(value, ctx, style, fallback);
  if (value === null || value === undefined) return fallback;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return fallback;
  warnNoViewer();
  // ISO-8601 in UTC, sliced to the granularity the style asked for. Unambiguous, sorts correctly, and
  // unmistakable for a locale's rendering — nobody's date format has a `T` in it. The zone is UTC and
  // not a guess at the viewer's, and the trailing `Z` says so out loud.
  const iso = d.toISOString();
  if (style === "time") return `${iso.slice(11, 16)}Z`;
  // Any preset whose name carries "Time" wants both halves; everything else is date-only. Derived from
  // the name rather than from a copy of the `DateStyle` table, so a preset added to the core module
  // does not silently fall through to the wrong shape here.
  if (style.includes("Time")) return `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
  return iso.slice(0, 10);
}

/** How a measured quantity is written: the `workbench.numberNotation` setting (packages/domain/world/settings.js). */
export type NumberNotation = "engineering" | "scientific" | "plain";
const NOTATIONS: readonly NumberNotation[] = ["engineering", "scientific", "plain"];

/** The person's `workbench.numberNotation`; engineering when no host has settings or the value is not one of the three. */
export function numberNotation(): NumberNotation {
  const v = editorSetting<unknown>("workbench.numberNotation", "engineering");
  return NOTATIONS.includes(v as NumberNotation) ? (v as NumberNotation) : "engineering";
}

/**
 * A measured quantity (a volume, an area, a length) in the person's notation: engineering `77.497E9` (five
 * significant digits, the exponent a multiple of 3), scientific `7.7497E10`, or plain `77,497,050,000` (three
 * decimals at most). A
 * value whose exponent is 0 drops it (`12.5`, not `12.5E0`). The digits are the viewer's locale's; with no viewer
 * published, they are ASCII with no grouping, as {@link fmtNumber} writes them.
 */
export function fmtQuantity(
  value: number | null | undefined,
  notation: NumberNotation = numberNotation(),
  fallback = "—",
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return fallback;
  const ctx = host.formatContext();
  if (!ctx) warnNoViewer();
  const out = new Intl.NumberFormat(ctx?.locale ?? "en-US", {
    ...(notation === "plain"
      ? { maximumFractionDigits: 3 }
      : { notation, maximumSignificantDigits: 5 }),
    ...(ctx ? {} : { useGrouping: false }),
  }).format(value);
  return out.replace(/E0$/, "");
}

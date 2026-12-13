/**
 * THE EDITOR TRANSLATOR — how a message catalog reaches a `packages/applets/*` editor that cannot import
 * `next-intl`.
 *
 * See [.old/docs/product/I18N.md](../../../.old/docs/product/I18N.md) §1c (what must never be translated), §2a (a
 * missing key renders English, never the key name and never blank), §2c (ICU is not optional — Spanish
 * plurals and Chinese's *lack* of plural forms both hit us in week one), §2d (editors carry their own
 * catalogs) and §9's Phase 8.
 *
 * ## Why this exists rather than `next-intl`
 *
 * The eleven editors are separate repos that depend on `@commandagi/appkit-ui` and **not** on
 * `deployments/platform/cloudflare/web-app-worker`, so they cannot import `next-intl`, `@/i18n/*`, or a React context defined in the web app.
 * The formatting half of Phase 8 hit the identical wall and its answer is the precedent this extends:
 * the pure part moves to a package everybody already depends on, and the part that needs a request
 * reaches the editors through {@link EditorHostServices}, the injectable host registry in `./host`.
 *
 * Here the split falls out the same way, but it lands in a *different* place, and that is the one
 * design decision worth reading twice:
 *
 *   - **The resolved viewer's LOCALE is already injected.** `formatContext()` publishes
 *     `{ locale, timeZone }`, live-read per render, and `deployments/platform/cloudflare/web-app-worker`'s `resolveFormatContext()` sets
 *     `locale` to exactly a catalog tag (`en` | `es` | `zh-Hans` | `en-XA` — see
 *     `deployments/platform/cloudflare/web-app-worker/src/lib/locale.ts`). So the translator needs **no new host service at all**: it reads
 *     the locale off the seam that already exists, and a viewer who changes their language in Settings
 *     is picked up on the next render for free, by the same mechanism.
 *   - **The CATALOG does not come from the host.** §2d: "Editors carry their own catalogs inside each
 *     `packages/applets/*` (they are separate repos; a submodule boundary is a privacy boundary, never a
 *     reason to centralize something that belongs local)." So the messages travel *up* from the
 *     package, not *down* from the web app, and {@link defineMessages} is that registration.
 *
 * ## WHAT AN EDITOR WITH NO INJECTED HOST RENDERS, and why it differs from `fmtNumber`
 *
 * `fmtNumber`/`fmtDate` render **unformatted** with no host, on the argument that `1234` is not any
 * locale's rendering and therefore cannot be mistaken for a correct localized answer. That argument
 * has no analogue for a string: there is no "unlocalized rendering" of a sentence. The only two
 * candidates are the **English source** and the **key path**, and the key path is a defect — §2a is
 * explicit that a missing key renders English, "never the key name and never blank", and
 * `deployments/platform/cloudflare/web-app-worker/src/i18n/catalog.ts` calls a raw key path on a production page "the one output worse than
 * English".
 *
 * So: **an editor with no host renders English.** Not a guess, not a degraded state, and not warned
 * about — English is the source language and the specified fallback at every level of this system, so
 * an un-hosted editor is showing the documented answer rather than an ambient one. That is why this
 * module has no `warnNoViewer` counterpart: eleven packages mount these components with no host in
 * their own unit tests, and a warning that fires there would be noise attached to correct behaviour.
 *
 * What *is* warned about, once each, is the state that means a catalog is stale or a key is wrong:
 * a hosted **non-English** viewer whose locale has no registered catalog, and a key that is missing
 * from English too (at which point there is no text to show and the key path is the loudest failure
 * available — the same choice `i18n/catalog.ts` makes).
 *
 * ## ICU, and the one new dependency
 *
 * `intl-messageformat` (the `@formatjs` implementation) rather than a hand-rolled `t()`. §2c names
 * plurals and gender as "where a homegrown `t()` dies", and it pre-authorized exactly this shape:
 * the recorded fallback if `next-intl` had not worked out was "a thin in-house `t()` over
 * `@formatjs/intl-messageformat`". This is that case — not a change of mind about `next-intl`, but the
 * one place `next-intl` structurally cannot reach.
 *
 * It is also the cheapest possible dependency: `intl-messageformat@11.2.13` is **already in
 * `pnpm-lock.yaml`** as `next-intl` → `use-intl`'s own dependency, so declaring it here added three
 * lines to the lockfile, downloads nothing, and resolves to the byte-identical module `deployments/platform/cloudflare/web-app-worker`
 * already ships. That last property is the one that matters beyond bundle size: `scripts/i18n-translate.mjs`
 * feeds ONE translator pipeline, so a message it emits with a number skeleton or a nested plural must
 * render the same in an editor as on a marketing page. A second ICU implementation would make that a
 * coin toss, silently, in the locale we are least able to read.
 *
 * ## Catalog delivery, and the ceiling
 *
 * Catalogs are **JSON bundled with the package**. §2c's mechanism (`i18n/catalog.ts` fetching
 * `/messages/<locale>/<ns>.json` through Cloudflare's `ASSETS` binding) is a *server* mechanism, and
 * editor chrome renders in the browser inside an `ssr:false` chunk, so each package carries its own.
 *
 * English is bundled eagerly — it is the fallback every viewer reads. The other locales are **lazy
 * loaders** ({@link LocaleLoader}): the kit's nine chrome catalogs were 272 kB of every editor page, and a
 * viewer reads one language. A loader's chunk is fetched on the first key rendered in that locale, and
 * {@link useTranslations} re-renders when it lands; a viewer may see English for that one render, never a
 * key path (docs/next.md § 1, the page-apps' JavaScript).
 */
import { createElement, Fragment, useMemo, useSyncExternalStore, type ReactNode } from "react";
import IntlMessageFormat from "intl-messageformat";
import { formatContext } from "./host";

/** A catalog as it is authored: nested groups down to string leaves. Exactly the shape of the JSON. */
export type MessageTree = { readonly [key: string]: string | MessageTree };

/**
 * ICU argument values. `Date` is admitted because `{when, date, short}` is a legal message even though
 * editor chrome mostly reaches for {@link fmtDate} instead.
 */
export type MessageValues = Readonly<Record<string, string | number | boolean | Date>>;

/**
 * The same, plus tag handlers — `{ strong: (chunks) => <strong>{chunks}</strong> }`.
 *
 * ICU tags exist so a sentence with emphasis inside it stays ONE message. The alternative is splitting
 * it at the emphasis ("Imported from" + "— saving writes a .3d.tsx file"), which reads fine in English and
 * is unusable to a translator: Spanish and Chinese both reorder the clause, and a fragment carries no
 * grammar to reorder it with. This is the same reason `next-intl` has `t.rich`, and the method name
 * matches it deliberately — `TRANSLATOR_METHODS` in `scripts/lib/i18n-source.mjs` already knows
 * `rich`, so the extractor sees these call sites without a tooling change.
 */
export type RichValues = Readonly<
  Record<string, string | number | boolean | Date | ((chunks: ReactNode) => ReactNode)>
>;

/** What a component holds: `t("save")`, `t("rowCount", { count })`, `t.rich("banner", { … })`. */
export interface Translator {
  (key: string, values?: MessageValues): string;
  /** A message whose tags become elements. Returns a node, so it goes straight into JSX. */
  rich(key: string, values?: RichValues): ReactNode;
  /**
   * The message as it is written, with no ICU: for text that is not a pattern. An operation's description is one:
   * an agent reads it as written (operations/define.ts `messageIn`), and it names code (`<pivot>`, `{page}`,
   * `{ pngBase64, width }`) that the formatter reads as a tag or an argument and refuses.
   */
  raw(key: string): string;
}

/**
 * The catalogs one package registers, keyed by BCP-47 catalog tag.
 *
 * `en` is required by the type, not by a runtime check, because it is the fallback for every other
 * locale and for the no-host case — a pack without it could only ever render key paths, and that is a
 * defect worth catching at compile time rather than in a Chinese user's screenshot.
 */
export type MessagePack = { readonly en: MessageTree } & {
  readonly [locale: string]: MessageTree | LocaleLoader;
};

/**
 * A catalog a package loads on demand, for the locales it is not worth shipping to everyone.
 *
 * `en` is the fallback every viewer reads, so it is a tree. The other locales are chrome in a language
 * most viewers are not using: bundled eagerly, the kit's nine catalogs were 272 kB of every editor page
 * (`docs/next.md` § 1, the page-apps' JavaScript). A loader's chunk is fetched on the first key a viewer
 * with that locale renders, and {@link useTranslations} re-renders when it lands. Accepts the module
 * namespace a `import()` of a JSON file gives, or the tree itself.
 */
export type LocaleLoader = () => Promise<MessageTree | { readonly default: MessageTree }>;

/** The source language: the fallback for a missing key and the answer when no host has published a locale (§2a). */
const SOURCE_LOCALE = "en";

/**
 * locale tag → flat `dotted.key` → message.
 *
 * Flattened once at registration rather than walked per lookup, because editor chrome renders these
 * inside grid rows and timeline ticks. Flat also makes the fallback chain a plain series of `Map.get`s
 * instead of three tree walks.
 *
 * Resolution is GLOBAL across packages rather than scoped per pack. Keys are namespaced by package
 * (`editors.sheet.…`, `editors.kit.…`) so there is nothing to collide, and a global table means a
 * component that legitimately renders another package's chrome — Sheet mounting the kit's
 * `ProjectFilesPanel`, 3D mounting Draw's decal surface — resolves without either package having to
 * know the other registered. Two packages claiming the same root IS a bug, and
 * {@link defineMessages} reports it rather than letting the later one win quietly.
 */
const CATALOGS = new Map<string, Map<string, string>>();

/** Which root namespace each pack claimed, so a double claim is loud. */
const ROOTS = new Map<string, MessageTree>();

/** `locale/root` → the loader for one deferred pack (a locale's tree under the namespace root it belongs to). */
const LOADERS = new Map<string, LocaleLoader>();
/** Loaders in flight or done, so a render does not start one twice. */
const ASKING = new Set<string>();
/** The load of each deferred catalog while it is in flight, so a caller can wait for its words. */
const LOADING = new Map<string, Promise<void>>();
/** Bumped when a loader lands; {@link useTranslations} subscribes, so the chrome re-renders in its locale. */
let CATALOG_EPOCH = 0;
const ON_CATALOG = new Set<() => void>();
function catalogChanged(): void {
  CATALOG_EPOCH++;
  for (const fn of ON_CATALOG) fn();
}
function subscribeCatalogs(fn: () => void): () => void {
  ON_CATALOG.add(fn);
  return () => {
    ON_CATALOG.delete(fn);
  };
}

/**
 * Start a deferred locale's load for the pack that owns `root`, once. A key rendered before it lands
 * reads English (the fallback chain), and the epoch bump re-renders the hook that asked.
 */
function askLocale(tag: string, root: string): void {
  const key = `${tag}\u0000${root}`;
  const load = LOADERS.get(key);
  if (!load || ASKING.has(key)) return;
  ASKING.add(key);
  const settled = load().then(
    (mod) => {
      const tree = (mod as { default?: MessageTree }).default ?? (mod as MessageTree);
      let flat = CATALOGS.get(tag);
      if (!flat) CATALOGS.set(tag, (flat = new Map()));
      flattenInto(tree, root, flat);
      LOADING.delete(key);
      catalogChanged();
    },
    (error) => {
      // A rejection is not remembered as "asked": a transient network failure must not leave this locale in
      // English for the life of the page.
      ASKING.delete(key);
      LOADING.delete(key);
      warnOnce(
        `load:${key}`,
        `the ${tag} catalog failed to load — staying in ${SOURCE_LOCALE}: ${String(error)}`,
      );
    },
  );
  LOADING.set(key, settled);
}

/**
 * Start every deferred catalog a pack registered for `tag`, and resolve when they have landed (or failed).
 *
 * A plain call like a refusal's words cannot re-render the way {@link useTranslations} does, so the caller
 * that already knows the viewer's language starts the chunk instead of waiting for the first label to ask
 * for it: {@link defineMessages} does that at import for the published locale, and a test that reads the
 * words without a render awaits this.
 */
export function preloadLocale(tag: string): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const key of LOADERS.keys()) {
    if (!key.startsWith(`${tag}\u0000`)) continue;
    askLocale(tag, key.slice(tag.length + 1));
    const load = LOADING.get(key);
    if (load) pending.push(load);
  }
  return Promise.all(pending).then(() => undefined);
}

/** The namespace root a message path belongs to: the first two segments, the depth every pack claims (§2d). */
const catalogRootOf = (path: string): string => path.split(".").slice(0, 2).join(".");

function flattenInto(node: MessageTree, prefix: string, out: Map<string, string>): void {
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(path, value);
    else flattenInto(value, path, out);
  }
}

/**
 * Register one package's catalogs and get the translator entry points bound to them.
 *
 * ## Why this returns the hooks instead of the kit exporting them directly
 *
 * A plain `export function useTranslations()` on the kit would work — and it would have an ordering
 * hazard that only shows up in production. Registration is a module side effect; a component that
 * imports its translator from the kit has no import edge to the module that registers the catalog, so
 * whether the catalog is loaded before the first render depends on bundler module ordering. The symptom
 * is key paths on screen for one frame, in one chunk layout, on one route.
 *
 * Returning the hooks from the registration call makes that impossible by construction: the import
 * that gives a component `useTranslations` **is** the import that loads the catalog. There is no
 * ordering left to get wrong, and no `import "./i18n";` side-effect line for a reviewer to delete as
 * dead.
 *
 * The names are `useTranslations` / `createTranslator` on purpose, and not for familiarity. They are
 * two of the three names in `scripts/lib/i18n-source.mjs`'s `TRANSLATOR_FACTORIES`, so the extractor
 * and `make check-catalog-freshness` recognize an editor's call sites with **zero** changes to the
 * tooling — `node scripts/checks/check-catalog-freshness.mjs --source-root packages/applets/sheets
 * --catalog-root packages/applets/sheets/messages` audits a package today. Choosing a different name would
 * have cost a script change for nothing.
 *
 * @param root  The package's namespace root — `editors.sheet`, `editors.kit`. Depth two, matching
 *              `NAMESPACE_DEPTH` in `deployments/platform/cloudflare/web-app-worker/src/i18n/catalog.ts`, so the same sharding rule applies
 *              if these catalogs ever join the asset pipeline.
 */
export function defineMessages(
  root: string,
  pack: MessagePack,
): {
  useTranslations: (namespace: string) => Translator;
  createTranslator: (namespace: string) => Translator;
} {
  const claimed = ROOTS.get(root);
  if (claimed && claimed !== pack.en) {
    warnOnce(
      `root:${root}`,
      `two different catalogs both claim the namespace root "${root}". Keys from one will shadow the ` +
        `other. Namespace roots are per package (editors.sheet, editors.kit) — see .old/docs/product/I18N.md §2d.`,
    );
  }
  ROOTS.set(root, pack.en);

  for (const [locale, entry] of Object.entries(pack)) {
    if (typeof entry === "function") {
      LOADERS.set(`${locale}\u0000${root}`, entry);
      continue;
    }
    let flat = CATALOGS.get(locale);
    if (!flat) CATALOGS.set(locale, (flat = new Map()));
    flattenInto(entry, root, flat);
  }

  // The viewer's language is already known where the pack is imported (the shell publishes it before an app
  // chunk is fetched): start its chunk now, so the first menu or refusal a person reads is not English.
  const published = viewerLocale();
  if (published && published !== SOURCE_LOCALE) void preloadLocale(published);

  return { useTranslations, createTranslator };
}

/**
 * A host's own words: `dotted.key` → message, read before every catalog. A product that mounts the editors under its
 * own name (VibeCAD's studio) says "your designs" where the workbench's catalog says "your Drive"; the catalogs and the
 * workbench's words stay as they are. The words are in the host's language and win in every locale.
 *
 * They are published on `globalThis.commandagiHostWords`, because the workbench's resolver (`packages/appkit/workbench/
 * i18n.js`, the `l10n('workbench.ui.…', 'English')` strings) is a module of its own and reads the same table.
 */
export function setHostWords(words: Readonly<Record<string, string>>): void {
  (globalThis as { commandagiHostWords?: Readonly<Record<string, string>> }).commandagiHostWords = { ...words };
  COMPILED.clear();
  catalogChanged();
}
const hostWord = (path: string): string | undefined =>
  (globalThis as { commandagiHostWords?: Readonly<Record<string, string>> }).commandagiHostWords?.[path];

/**
 * The locales to try, best first, for a viewer.
 *
 * `en-XA`, the pseudolocale, falls through its primary subtag to `en` — which is honest but IS a real
 * gap, recorded here rather than discovered: §7.3's whole value is that an *unextracted* string renders
 * un-accented next to extracted ones, and editor chrome currently renders un-accented either way. The
 * fix is not in this file. `scripts/i18n/pseudolocale.mjs` hardcodes `CATALOG_ROOT`, so generating
 * a package's `messages/en-XA/` catalogs needs that script to accept a root — at which point this
 * function already prefers the exact tag and nothing here changes.
 */
function localeChain(locale: string | null): string[] {
  if (!locale) return [SOURCE_LOCALE];
  const primary = locale.split("-")[0];
  const chain = [locale];
  if (primary && primary !== locale) chain.push(primary);
  if (!chain.includes(SOURCE_LOCALE)) chain.push(SOURCE_LOCALE);
  return chain;
}

/** One line per distinct problem. These fire inside render paths that run per grid row. */
const warned = new Set<string>();
function warnOnce(tag: string, message: string): void {
  if (warned.has(tag)) return;
  warned.add(tag);
  console.warn(`[appkit-ui/i18n] ${message}`);
}

/**
 * Compiled-message cache. `IntlMessageFormat` construction parses the ICU pattern; formatting through
 * an existing instance is cheap — the same trade `packages/domain/core/src/format.ts` makes for `Intl.*Format`.
 *
 * Keyed `locale|key`. A `|` separator rather than an escaped control character on purpose: locale tags
 * and dotted key paths are both `[A-Za-z0-9.-]`, so `|` cannot occur in either half and the key stays
 * readable in a debugger. (`make check-nul-bytes` exists because `deployments/platform/cloudflare/web-app-worker/src/lib/format.ts` once used
 * raw NUL bytes for this and turned itself binary to git and invisible to grep.)
 *
 * Bounded by the source: the key space is the registered locale set times the literal keys in the
 * catalogs, never anything a user can grow.
 */
const COMPILED = new Map<string, IntlMessageFormat>();

/**
 * Resolve one key for one locale. Returns the rendered string; never throws.
 *
 * The fallback chain is the whole of §2a: exact tag → primary subtag → English → the key path, and the
 * last of those is reached only when English itself is missing the key, which is a stale-catalog bug
 * rather than a translation gap.
 */
function translate(
  namespace: string,
  key: string,
  locale: string | null,
  values: RichValues | undefined,
  rich: boolean,
  raw = false,
): ReactNode {
  const path = namespace ? `${namespace}.${key}` : key;
  const own = hostWord(path);
  // A host word is formatted in the viewer's locale, compiled under a key of its own.
  if (own !== undefined) return raw ? own : format(locale ?? SOURCE_LOCALE, `host:${path}`, own, values, rich);
  const chain = localeChain(locale);
  // A deferred catalog still in flight is not a stale catalog: this pass reads English by design, and
  // {@link askLocale} reports a failure of its own.
  let awaited = false;

  for (const tag of chain) {
    const message = CATALOGS.get(tag)?.get(path);
    if (message === undefined) {
      // A deferred locale: fetch its chunk now, render the fallback for this pass, re-render when it lands.
      askLocale(tag, catalogRootOf(path));
      // The pack's chunk is still on its way: this pass reads English by design, and a landed catalog that
      // still lacks the key is the stale one that warns below.
      if (LOADING.has(`${tag}\u0000${catalogRootOf(path)}`)) awaited = true;
      continue;
    }
    if (tag !== chain[0] && locale && !awaited) {
      warnOnce(
        `fill:${locale}:${path}`,
        `"${path}" has no ${locale} translation — rendering ${tag}. A catalog is stale; ` +
          `run make check-catalog-freshness against this package's messages/ (.old/docs/product/I18N.md §7.2).`,
      );
    }
    return raw ? message : format(tag, path, message, values, rich);
  }

  // Nothing, not even English. There is no text to show, so show the loudest thing available — the same
  // choice deployments/platform/cloudflare/web-app-worker/src/i18n/catalog.ts makes when a namespace is missing from `en` too.
  warnOnce(
    `missing:${path}`,
    `no message for "${path}" in any catalog, including ${SOURCE_LOCALE} — rendering the key path. ` +
      `Either the key is wrong or the package's messages/ is stale.`,
  );
  return path;
}

/**
 * Render one message. Plain strings — the overwhelming majority of editor chrome — skip ICU entirely;
 * only a message that actually contains an argument or a tag is compiled.
 *
 * `rich` decides what comes back: a plain string (every ordinary call site) or a React node (a `t.rich`
 * call, whose tag handlers produce elements). Splitting these into two functions was tried and folded
 * back: the fallback chain, the compile cache and the error handling are identical, and duplicating them
 * is how the two paths end up disagreeing about which locale they fell back to.
 */
function format(
  locale: string,
  path: string,
  message: string,
  values: RichValues | undefined,
  rich: boolean,
): ReactNode {
  if (!rich && !message.includes("{") && !message.includes("<")) return message;
  const cacheKey = `${locale}|${path}`;
  try {
    let compiled = COMPILED.get(cacheKey);
    if (!compiled) {
      compiled = new IntlMessageFormat(message, locale);
      COMPILED.set(cacheKey, compiled);
    }
    // A PLAIN call on a tag-bearing message must not leak `<em>` (or the whole raw pattern, via the
    // catch below) into a tooltip. ICU refuses to format a tag with no handler, so the non-rich path
    // supplies identity handlers for every tag the message declares: the tags collapse to their inner
    // text and the sentence still reads. This is not hypothetical — the first version of this function
    // rendered `Imported from <em>{from}</em> — saving writes a {native} file.` verbatim to the user.
    const args = !rich && message.includes("<") ? withIdentityTags(message, values) : values;
    const out = compiled.format<ReactNode>(args as never);
    if (typeof out === "string") return out;
    if (!Array.isArray(out)) return out ?? "";
    // A message with tags formats to an array of parts. React needs keys for an array child, and a
    // caller must not have to supply them for text it did not split — so wrap each part in a keyed
    // Fragment. A non-rich call is joined instead: its parts are all strings and its consumer's type is
    // `string`.
    if (!rich) return out.join("");
    return out.map((part, i) => createElement(Fragment, { key: i }, part as ReactNode));
  } catch (err) {
    // A malformed pattern or a missing argument must not take an editor down over a tooltip. The raw
    // message is wrong but readable; the warning names the key so it is fixable.
    warnOnce(
      `icu:${cacheKey}`,
      `"${path}" (${locale}) could not be formatted: ${err instanceof Error ? err.message : String(err)}. ` +
        `Rendering the raw message.`,
    );
    return message;
  }
}

/** Every `<tag>` a message opens. Deliberately narrow: an ICU tag name is `[a-zA-Z][\w-]*` and nothing else. */
const TAG_RE = /<([a-zA-Z][\w-]*)>/g;

/** `values` plus a pass-through handler for each tag in `message`, so a plain call renders the inner text. */
function withIdentityTags(message: string, values: RichValues | undefined): RichValues {
  const out: Record<string, unknown> = { ...(values ?? {}) };
  for (const [, tag] of message.matchAll(TAG_RE)) {
    if (tag && typeof out[tag] !== "function") out[tag] = (chunks: ReactNode) => chunks;
  }
  return out as RichValues;
}

/**
 * The viewer's interface locale: the host's {@link formatContext}, else the locale the page published as
 * `globalThis.commandagiLocale` (the workbench's `i18n.js`; the web app's `PublishLocale`, for the applet screens
 * it mounts outside an editor host — the node-graph editor, the graph dock), else none (English).
 */
function viewerLocale(): string | null {
  return formatContext()?.locale ?? (globalThis as { commandagiLocale?: { locale?: string } }).commandagiLocale?.locale ?? null;
}

/**
 * The translator for a namespace, for use inside a component. Reads the locale from the host-published
 * {@link formatContext} on every render, so a language change in Settings reaches editor chrome on the
 * next render without a reload.
 *
 * Exported for the kit's own components; editor packages get this same function back from
 * {@link defineMessages}, which is the call that guarantees their catalog is loaded first.
 */
export function useTranslations(namespace: string): Translator {
  const locale = viewerLocale();
  // A deferred locale's catalog lands after this render; the epoch tells React to render it again. The server
  // snapshot is the same count so a component using the translator also renders under `renderToStaticMarkup`.
  const epoch = useSyncExternalStore(subscribeCatalogs, () => CATALOG_EPOCH, () => CATALOG_EPOCH);
  // The epoch is a memo dep, not only a re-render trigger: a consumer that memoizes resolved words on `t`
  // (`useLocalizedModes` keeps the mode rail's labels by `t`) would otherwise keep the words it computed
  // before the chunk landed, because the re-render hands it the same translator.
  return useMemo(() => bind(namespace, () => locale), [namespace, locale, epoch]);
}

/** Assemble a {@link Translator} over a locale the caller decides how to read. */
function bind(namespace: string, localeOf: () => string | null): Translator {
  const t = ((key: string, values?: MessageValues) =>
    translate(namespace, key, localeOf(), values, false) as string) as Translator;
  t.rich = (key: string, values?: RichValues) =>
    translate(namespace, key, localeOf(), values, true);
  t.raw = (key: string) => translate(namespace, key, localeOf(), undefined, false, true) as string;
  return t;
}

/**
 * The non-React translator, for a store, a reducer, or a thrown error message — anywhere there is no
 * render to hang a hook off.
 *
 * It reads the locale at CALL time, not at creation time, so a module-scope translator does not freeze
 * whatever locale happened to be published when its module loaded.
 */
export function createTranslator(namespace: string): Translator {
  return bind(namespace, viewerLocale);
}

/** Whether any registered catalog (the viewer's locale chain, English included) has `path` (next-intl's `t.has`). */
export function hasMessage(path: string): boolean {
  return hostWord(path) !== undefined || localeChain(viewerLocale()).some((tag) => CATALOGS.get(tag)?.has(path));
}

/**
 * Test seam: forget every registered catalog and cached compilation.
 *
 * Only for unit tests that need to assert the fallback chain from a known-empty state. Production code
 * has no reason to call it — registration happens once per module load and there is nothing to undo.
 */
export function __resetMessagesForTest(): void {
  CATALOGS.clear();
  ROOTS.clear();
  LOADERS.clear();
  ASKING.clear();
  LOADING.clear();
  COMPILED.clear();
  warned.clear();
  delete (globalThis as { commandagiHostWords?: unknown }).commandagiHostWords;
}

/**
 * THE APP MODEL — what a top-level "App" IS, and who may see one. An **App** is a navigable surface you
 * tap into (Agents, Threads, Simulations, Cameras, 3D Design, EDA, Drive, Email, …) — the
 * presentation/navigation unit that sits ABOVE the finer-grained {@link ./artifacts ARTIFACT_TYPES}
 * (record/embodiment kinds) and the account's feature flags.
 *
 * ## The SET of apps is not here — it is `@commandagi/apps-registry`
 *
 * Each app declares its own row in `packages/applets/<id>/src/app.ts`, and those rows are composed one
 * layer UP. They cannot be composed here: an applet is built on top of core (`core → document →
 * appkit-ui → app-*`), so importing every one of them from core points the bottom of the stack at the
 * top. `turbo run typecheck` rejects that graph — and only there, because TypeScript resolves through
 * the workspace symlinks regardless and a single-package typecheck never sees it.
 *
 * So: this module owns {@link AppDef}, {@link AppGate} and {@link appAvailable}; the registry package
 * owns `APPS`, `appById` and `resolveApps`. Anything that needs "every app" imports from there.
 *
 * Many apps are *backed by* an artifact kind (Agents → `agent`, Simulations → `simulation`); a few are
 * editor/creative surfaces (3D Design, EDA, Docs, …) or first-party service surfaces (Email, Calendar,
 * Contacts) gated behind feature flags; the Admin console's sections are apps too, grouped into an
 * Admin folder shown only to staff. The model is UI-agnostic (core can't import React/icons), so
 * each app carries a *semantic icon key* resolved to a house `Icons.*` by the web layer
 * (`deployments/platform/cloudflare/web-app-worker/src/lib/appUi.tsx`), exactly like the artifact registry.
 *
 * The home layout ({@link ./home-layout}) is an ordered arrangement of these apps (plus pinned
 * artifacts + folders).
 *
 * ## What an app DECLARES — and why the list keeps growing
 *
 * See **docs/architecture/platform/APPLET_SPEC.md** for the whole contract. The short version, because it is the
 * governing rule for anything added below: **a fact about ONE app belongs on that app's declaration,
 * not in a table somewhere that happens to be keyed by app id.**
 *
 * That was not how the platform was built. "Which files does this app open?" was a 21-row literal in
 * `deployments/platform/cloudflare/web-app-worker/src/lib/appRoutes.ts`; "does this app have settings?" was a 3-row literal in
 * `deployments/platform/cloudflare/web-app-worker/src/components/settings/apps/registry.ts`; "which agent tools does it offer?" was ~70
 * entries inside a 12,577-line file in a DIFFERENT deployable. Each was individually reasonable and
 * collectively meant an applet had no single description, and — the load-bearing half — **nothing in
 * `deployments/platform/cloudflare/web-app-worker` is importable by the api worker, the agent tools, or the headless eval Lambdas**, so the
 * second consumer of any of those facts had to grow its own copy.
 *
 * So {@link AppDef} now carries {@link AppDef.opens} and {@link AppDef.settings}, each declared in
 * `packages/applets/<id>/src/app.ts`, and the web/api layers PROJECT them rather than restating them. The
 * agent-tool half sits one layer up, in `@commandagi/apps-registry`, because it is composed from every
 * applet exactly as the rows are.
 *
 * The test for a candidate field is not "would it be tidy here" — it is: does some consumer outside
 * `deployments/platform/cloudflare/web-app-worker` need this fact, or is the same fact currently spelled twice? If neither, it is a web
 * concern and stays in the web layer.
 *
 * ## The tile CAPTION is not in this file — see {@link appLabel}
 *
 * An {@link AppDef} used to carry a `label`, and `deployments/platform/cloudflare/web-app-worker` rendered it verbatim in every locale, so
 * the home screen's tile captions and every "Open in …" menu stayed English however the app was
 * translated. Core cannot translate — no request context, and it must never import `next-intl` — so
 * the captions moved to `deployments/platform/cloudflare/web-app-worker/messages/<locale>/core.json` under `core.apps.*`, keyed by
 * {@link AppDef.id}. The registry keeps the id, the icon key, the href, the gate and the category;
 * everything that is a WORD comes in as a value.
 */
import {
  isDirectory,
  nodeKindById,
  type BuiltinSurface,
  type NodeType,
} from "@commandagi/node-kinds";

/**
 * When an app is OFFERED to a viewer:
 *  - `always`  — everyone (the core resource surfaces).
 *  - `flag` — behind a feature flag (packages/domain/world/flags.js, docs/feature-flags.md).
 *  - `admin`   — staff-only (the Admin console sections).
 *
 * ## A gate is not an auth check, and reading it as one produced a wrong decision
 *
 * `always` said "every **signed-in** user" here for a long time, and it was never true:
 * {@link appAvailable} returns `true` for `always` with no viewer check at all — there is not even a
 * user id in {@link AppContext}. The gate decides whether a **tile is offered**. Whether a **route
 * needs a session** is `deployments/platform/cloudflare/web-app-worker/src/lib/routeAuth.ts`, a different table on a different axis.
 *
 * The two got conflated, and on 2026-08-15 that sentence was quoted as the structural reason
 * Marketplace could not be an app ("`AppGate` cannot express public"). The tree already disagreed:
 * `files` is an `always` app whose home renders for a **signed-out** visitor — that is the whole
 * premise of landing people in a directory rather than a marketing page, and it is server-rendered
 * because it is what a crawler receives. Visitors are not user rows, but they are not nothing either:
 * middleware stamps a stable `cagi_vid` that their view history and eventually their account are
 * keyed on.
 *
 * So a PUBLIC applet needs no new gate kind. It needs an `always` row and no entry in `AUTH_SUBTREES`.
 *
 * ## `optIn` — the axis the other three genuinely could not express
 *
 * `always`, `flag` and `admin` are all *us* deciding who sees a product. None of them says **the
 * viewer turned this on**, and that state is real and already load-bearing: `workerEnabled` rides on
 * `/me` and drives the conditional Work nav and Settings entry today. Three route families were sitting
 * outside the registry purely because the model could not say the thing the product had already
 * decided — so the surfaces existed, and nothing could caption, gate or describe them.
 *
 * This is a gate on REAL STATE, not a feature flag, and the distinction is the one
 * `docs/product/FLAGS.md` draws: the state is already in the system, it is enforced on every call, and
 * a viewer who has not opted in is simply not offered the tile. A key may only be added here when the
 * state behind it actually reaches {@link AppContext} — a key with nothing feeding it is a flag
 * wearing a gate's clothes, and would silently hide an app from everyone.
 */
export type AppOptIn = "worker";

export type AppGate =
  | { kind: "always" }
  | { kind: "flag"; flag: string }
  | { kind: "admin" }
  | { kind: "optIn"; key: AppOptIn };

/** Broad grouping used for default-layout organization + App Library section headers. */
export type AppCategory = "core" | "environments" | "build" | "comms" | "admin";

/**
 * HOW FULLY an app handles a file kind. The one axis, and the ranking below is the whole model:
 *
 *  - `native` — the app's own document format. Opens, edits and SAVES BACK. Round-trips.
 *  - `view`   — opens it without rewriting it. Non-destructive, and a legitimate default.
 *  - `import` — ingests a foreign format under restrictions; saving means Save-As in the app's own
 *               format, so the original is left behind. LOSSY, and therefore never a default while any
 *               other answer exists.
 *
 * **`import` ranks LAST, not second.** The old rank was `native < import < view`, treating capability as
 * quality, and it was backwards in the case that mattered: a `.csv` was offered Sheets (import — rewrite
 * it as a workbook) ahead of Data (view — query it in place), while a separate field designated Data as
 * the actual default. The Open-with list and the default therefore disagreed about the same file. One
 * rank, ordered by how much of the original survives, makes them the same answer.
 */
export type OpenCapability = "own" | "view" | "import";

/**
 * ONE EDGE of the relation `(app, kind) → capability` — the single fact behind "which app opens this
 * file", "what does Open with offer", "does `/app/<id>/<node…>` address anything", and "what can this
 * app create".
 *
 * ## What this replaced
 *
 * Five declarations across three packages, joined by hand at each call site
 * (docs/records/decisions/2026-08-16-one-relation-app-opens-kind-replaces-documents-and-edit-mode.md):
 *
 *  | was | said |
 *  |---|---|
 *  | `NodeKindDef.edit: {mode:"creative", editor}` | kind → editor |
 *  | `EditorDescriptor.opens: [{kind, capability}]` | editor → kinds |
 *  | `EditorDescriptor.nativeKind` | editor → its own kind |
 *  | `AppDef.documents: {by: editor\|ext\|dir\|any}` | app → nodes |
 *  | `AppManifest.opens: string[]` | third-party app → exts/kinds |
 *
 * The first three were one fact spelled three times, in two directions, in two files — `defaultEditorFor`
 * performed the join on every call, and two other helpers each read only one of the two spellings, so
 * they could disagree. `documents` was not four cases of one thing: `by:"editor"` was a DEFERRAL to the
 * second table rather than a claim (and was separately read as a type tag, "is this app an editor"),
 * `by:"ext"` restated the extension table from a third package, `by:"dir"` was a predicate on node kind
 * rather than on document type, and `by:"any"` was already dead for files because the URL layer appended
 * `"files"` as a hardcoded floor without ever consulting it.
 *
 * The root cause was layering, not taste: `core` sits below `@commandagi/document`, so `AppDef` could not name a
 * `NodeType` and had to express `app → kind` as `app → "go ask someone else"`, with the registry
 * injected as a function parameter. Moving the taxonomy down into `./node-kinds` is what made this one
 * field expressible.
 *
 * ## `kind` is a NodeType, never an extension
 *
 * An app names a KIND. Extensions belong to the taxonomy and are spelled in exactly one table. A
 * third-party manifest still writes `opens: ["stl", "3d"]` — extensions or kind ids, whichever the
 * author knows — and {@link ./app-manifest appDefFromManifest} normalizes those strings into these
 * edges, so first-party and third-party claims are the same field and not two mechanisms.
 */
export interface AppOpen {
  kind: NodeType | ExtClaim;
  capability: OpenCapability;
  /**
   * This app is the DEFAULT opener for this kind — the one a double-click lands in.
   *
   * ── WHY THIS FIELD EXISTS ───────────────────────────────────────────────────────────────────────
   *
   * `capability` ranks openers, and it cannot separate two apps that claim the same kind at the same
   * capability. Until this field the tie fell to whichever app appeared EARLIER IN THE REGISTRY ARRAY,
   * because the sort below is stable and `appsForTokens` iterates `APPS` in order. That is precedence
   * as a function of import position: nobody chose it, nothing recorded it, and it changed the moment
   * a row moved.
   *
   * It changed for real. Adding the CAD app — which opens `3d` natively on purpose, because one
   * document can have more than one honest editor — put `appCad` above `app3dDesign` in the composed
   * list and every 3D document in the product started opening in CAD. Nothing failed; the file simply
   * arrived somewhere else, which is the failure mode this codebase keeps paying for.
   *
   * ── WHAT IT DOES NOT MEAN ───────────────────────────────────────────────────────────────────────
   *
   * Not "better" and not "more capable" — `capability` already says that, and a `primary` edge never
   * outranks a stronger capability (a `native` opener still beats a `primary` `view` one). It means
   * OWNERSHIP: among the apps that open this kind equally well, this is the one the platform hands a
   * file to when the viewer has expressed no preference. Everyone else stays in "Open with".
   *
   * At most ONE app may declare it per kind, and `scripts/checks/check-openers.mjs` fails when a kind has
   * several equal claimants and no primary among them — because that is exactly the state where the
   * answer would silently become array order again.
   */
  primary?: boolean;
}

/**
 * An app-REGISTERED file type — an extension the platform's own taxonomy does not model.
 *
 * Third-party apps need this and it is not a loophole: a published app may legitimately introduce a
 * format we have never heard of, and `docs/architecture/platform/SERVERLESS_APPS.md` §4 has always promised it.
 * What it is NOT is a way to redefine a type we DO model — {@link claimTokens} only ever produces an
 * `ext:` token for a file the taxonomy resolved to `other`, so a stranger's manifest can add to the
 * vocabulary and can never argue with it.
 *
 * Namespaced rather than left as a bare string, because the field it replaced accepted "either an
 * extension or a kind id, we will try both" — and an ambiguous match is how `3d` (a kind) and `.3d` (an
 * extension nothing claims) become the same claim by accident. A first-party applet never uses this:
 * if the platform mints the file, the platform models the kind, and `scripts/checks/check-openers.mjs` is
 * what keeps that true.
 */
export type ExtClaim = `ext:${string}`;

/**
 * Which SCOPE an app's settings exist for — `user` (a person's own preferences) or `org` (a workspace's).
 *
 * An app declaring this is what puts a row in Settings → Apps (docs/product/SETTINGS_ROUTING.md
 * § "Apps"). It lives on the app for the same reason the caption and the icon do: a settings row that
 * names an app id and nothing else can never be captioned differently from the app, can never outlive
 * it, and is hidden by the app's OWN gate — if you cannot see the Email app you do not get Email
 * settings. Absent ⇒ the app has no preferences, which is the majority: most of the registry is a
 * navigation surface with nothing to configure, and a row with nothing behind it is a dead end the
 * reader has to open to discover is empty.
 */
export type AppSettingsScope = "user" | "org";

export interface AppDef {
  /**
   * Stable id — the home-layout tile key + App Library id. Never rename casually (layouts store it).
   * Also the catalog key the tile caption is worded by: `core.apps.<id>`, read through
   * {@link appLabel}. An id alone carries no name of its own — only a manifest-backed def sets
   * {@link AppDef.label} (this said "there is no `label` field" until 2026-09-11, twelve lines above
   * the field).
   */
  id: string;
  /**
   * The app's OWN name, when the app authored one — a manifest-backed code app
   * ({@link ./app-manifest appDefFromManifest} copies `AppManifest.label` here). That is third-party
   * content, and content is never translated (.old/docs/product/I18N.md §1c), so it stays on the record.
   *
   * A static registry tile below leaves this ABSENT: its caption is our copy, and our copy lives in
   * `core.apps.<id>`. {@link appLabel} resolves the two in that order — catalog first, so a first-party
   * manifest that shadows a registry id (`human-body`) still reads in the viewer's language.
   */
  label?: string;
  /** Semantic icon key, resolved to a house icon by the web layer. NEVER an emoji. */
  icon: string;
  /** Where tapping the app navigates. */
  href: string;
  /** Who may see it. */
  gate: AppGate;
  /** Broad grouping (App Library sections; drives default-layout folder placement). */
  category: AppCategory;
  /** Home-screen folder this app defaults into (admin apps → the "Admin" folder). Absent = top level. */
  folder?: string;
  /**
   * How the app's window MOUNTS (docs/architecture/platform/APP_CONTRACT.md §1/§4) — the
   * {@link ./app-manifest AppUiMount} value, carried on the tile so every consumer decides where to
   * send a document from the model: `route` (or absent) navigates to `appNode(id, node)`; `frame` and
   * `native` are addressed inside the launcher at `/app/apps/<id>`. Static registry tiles are routes
   * and leave this absent; a manifest-backed app sets it via `appDefFromManifest`.
   *
   * This was `runtime?: string` and the consumers asked `!runtime || runtime === "ref"` — three copies
   * of a mount question asked through an EXECUTION field, which is why `human-body` (a first-party
   * React route that also ships a VM bundle) answered "frame" and had to be corrected downstream by a
   * registry `href` override. Typed as a string here (not `AppUiMount`) to keep this module free of an
   * app-manifest import cycle.
   */
  ui?: string;
  /**
   * Which file kinds this app opens, and how fully — see {@link AppOpen}. Absent ⇒ the app has no
   * document concept and therefore no `/app/<id>/<node…>` route (docs/product/APP_URLS.md §5e). That is
   * the majority of the registry, and it is the grammar applied, not an exception carved out.
   */
  opens?: readonly AppOpen[];
  /**
   * THE NODE BROWSER — accepts every node, is offered LAST in "Open with", and is never the default
   * opener for a kind something else claims. Exactly one app sets it (Files).
   *
   * A boolean rather than a `{kind:"*"}` edge, because a wildcard edge would have to carry a capability
   * and every choice is wrong: `native` makes Files win the default for every document, `view` makes it
   * tie with real viewers and win on registry order. It is not an edge — it is the statement that this
   * app is the floor. It replaces `documents: {by:"any"}` AND the hardcoded `"files"` append in
   * `appRoutes.appsForNode`, which were two spellings of this one rule, only one of which ran.
   *
   * Files still declares a real `native` edge on `folder`: being the browser is why it can open a `.pdf`
   * it has no reader for, and opening a DIRECTORY is a thing it genuinely does natively.
   */
  browser?: boolean;
  /**
   * The scopes this app's settings exist for — see {@link AppSettingsScope}. Absent ⇒ no settings.
   */
  settings?: readonly AppSettingsScope[];
  /**
   * THE APP'S TEMPLATE FOLDER — a folder name under the first-party templates root
   * ({@link ./app-templates APP_TEMPLATES_ROOT}), holding real, public Drive documents the launcher's
   * New row offers alongside the blanks. Absent ⇒ this app ships no templates and offers blanks only.
   *
   * A folder NAME rather than a builder, a manifest or a registry row, because a template IS a
   * document: authored in the editor it opens in, stored as the bytes it will be opened as, and
   * addressable by the same URL as any other file. See `app-templates.ts` for why that is the whole
   * design and where the previous two catalogs (assets, worlds) landed on the same answer.
   *
   * It belongs HERE and not in a `TEMPLATES_BY_APP` table in `deployments/platform/cloudflare/web-app-worker`, for the reason that governs
   * every field on this interface: nothing in `deployments/platform/cloudflare/web-app-worker` is importable by the api worker, and the SEED
   * — which must write to exactly the folder the launcher reads — runs outside it.
   */
  templates?: string;
}

// ─── The projections ───────────────────────────────────────────────────────────────────────────────
//
// Everything below answers a question the platform used to answer with a table somewhere else. They
// are pure and live beside the model rather than in the registry package, because they interpret ONE
// app's declaration and never need the set.

/** How much of the original survives — the one rank for both the default and the Open-with list. */
const OPEN_RANK: Record<OpenCapability, number> = { own: 0, view: 1, import: 2 };

/** This app's edge for a claim token, if it has one. */
export function appOpensKind(app: AppDef, kind: string): AppOpen | undefined {
  return app.opens?.find((o) => o.kind === kind);
}

/**
 * The claim tokens a file matches — normally just its KIND.
 *
 * A file the taxonomy resolves to `other` also matches `ext:<extension>`, which is the ONLY way an
 * app-registered type can be claimed (see {@link ExtClaim}). The order matters: `other` first, so an
 * app that deliberately claims the unknown still outranks one that named this specific extension only
 * if it declares a better capability — the rank is the rank, everywhere.
 */
export function claimTokens(file: { type: NodeType; name: string }): string[] {
  const kind = file.type;
  // A REFINED DIRECTORY matches its refinement first and `folder` second — specific before generic,
  // the same two-token shape `other` + `ext:` already has below. Without the second token, giving a
  // directory a refined kind would silently REVOKE every generic-folder claim on it: Files declares
  // `folder`, so a repository would have stopped being browsable the moment `.git` was noticed.
  if (isDirectory(kind)) return [...new Set([kind, "folder"])];
  if (kind !== "other") return [kind];
  const name = file.name.toLowerCase();
  const dot = name.lastIndexOf(".");
  const ext = dot < 0 ? "" : name.slice(dot + 1);
  return ext ? ["other", `ext:${ext}`] : ["other"];
}

/** One app's claim on a file, resolved through the taxonomy. */
export function appOpensFileKind(
  app: AppDef,
  file: { type: NodeType; name: string },
): AppOpen | undefined {
  for (const token of claimTokens(file)) {
    const edge = appOpensKind(app, token);
    if (edge) return edge;
  }
  return undefined;
}

/** An app paired with the capability it brings to a kind. */
export interface AppOpener {
  app: AppDef;
  capability: OpenCapability;
}

/**
 * Every app that opens a kind, best first — THE "Open with" list.
 *
 * Ranked by {@link OPEN_RANK} (how much of the original survives), then by registry order, then
 * the browser LAST. There is no per-node-kind branch any more: a folder is a kind, so "which apps open
 * a directory" is the same query as "which apps open a `.3d.tsx`", asked of the same table.
 */
export function appsForKind(apps: readonly AppDef[], kind: string): AppOpener[] {
  return appsForTokens(apps, [kind]);
}

/** {@link appsForKind} for a FILE — the form every host actually wants, tokens resolved for it. */
export function appsForFile(
  apps: readonly AppDef[],
  file: { type: NodeType; name: string },
): AppOpener[] {
  return appsForTokens(apps, claimTokens(file));
}

function appsForTokens(apps: readonly AppDef[], tokens: readonly string[]): AppOpener[] {
  const openers: (AppOpener & { primary: boolean })[] = [];
  const browsers: AppOpener[] = [];
  for (const app of apps) {
    const edge = tokens.map((t) => appOpensKind(app, t)).find(Boolean);
    if (edge) openers.push({ app, capability: edge.capability, primary: edge.primary === true });
    else if (app.browser) browsers.push({ app, capability: "view" });
  }
  // THREE KEYS, and the third is the one that matters. Capability first, because a native editor
  // outranks a viewer however the ownership falls. Then {@link AppOpen.primary}, which is the declared
  // owner among equals. Then the app ID, so the remaining order is a property of the apps rather than
  // of where they happen to sit in the composed array — the previous behaviour, where a row moving in
  // `apps-registry` silently changed which app every file of a kind opened in.
  openers.sort(
    (a, b) =>
      OPEN_RANK[a.capability] - OPEN_RANK[b.capability] ||
      Number(b.primary) - Number(a.primary) ||
      (a.app.id < b.app.id ? -1 : a.app.id > b.app.id ? 1 : 0),
  );
  return [...openers.map(({ app, capability }) => ({ app, capability })), ...browsers];
}

/**
 * A viewer's default-opener overrides (Settings → File types). Keyed by kind, or by a file's last extension
 * (`.md`, the workbench's `editor.default`), and valued by APP ID — a string, not a narrowed editor union,
 * because the set of apps that can open a kind is composed one layer up and core must not enumerate it.
 * An extension's preference is the more specific: it wins when that app can open the file, else the kind's
 * applies (the workbench's own resolver, packages/domain/world/editors.js, has the same rule).
 */
export type OpenerPrefMap = Partial<Record<NodeType | `.${string}`, string>>;

/** A file name's last extension, lowercase (`.tsx` for `a.3d.tsx`), or null. */
const lastExtension = (name: string): `.${string}` | null => {
  const base = name.split("/").pop()!.toLowerCase(), dot = base.lastIndexOf(".");
  return dot > 0 ? (base.slice(dot) as `.${string}`) : null;
};

/**
 * WHERE A FILE OPENS — the one resolver, replacing the hand-written join over three registries plus a
 * `switch (kind.edit.mode)` with a `download` floor.
 *
 * ```
 * app(native) → app(view) → the kind's own built-in surface → app(import) → nothing
 * ```
 *
 * Every step earns its position, and the order reproduces what the old three-way join actually did:
 *
 *  - **`native` first.** The app whose format this is.
 *  - **`view` before the built-in surface.** A `.csv` opens in Data, which queries it without rewriting
 *    it, rather than in the generic grid.
 *  - **the built-in surface before `import`.** This is the step that keeps `.md` in the text editor
 *    instead of converting it into a Docs document, and `.png` in the image viewer instead of opening
 *    Draw. An import is a lossy conversion; it must never pre-empt a reader we already have.
 *  - **`import` last, but real.** A `.step` or a `.kicad_pcb` has no built-in reader, so the importing
 *    editor IS the answer for it — which is exactly the behaviour the old `edit: {mode:"creative"}` gave
 *    those kinds, now derived instead of designated.
 *  - **`none` is a genuine outcome.** Empty edge set AND no surface: a `.pdf`. It is what the download
 *    card means, and because it is COMPUTED, "nothing opens this" is now distinguishable from "an app
 *    route exists and nobody wired it" — the state `.dashboard`, `.site` and `.snapshot` shipped in.
 */
export type DocumentSurface =
  | { surface: "app"; appId: string; capability: OpenCapability; kind: NodeType }
  | { surface: BuiltinSurface; kind: NodeType }
  | { surface: "none"; kind: NodeType };

export function resolveDocumentSurface(
  file: { type: NodeType; name: string },
  opts: {
    apps: readonly AppDef[];
    prefs?: OpenerPrefMap;
    /** An explicit "Open with…" choice. Honoured at ANY capability — the viewer asked for it by name. */
    override?: string | null;
    /** Drop an app the host cannot mount here (an unimplemented surface, a embodiment-gated editor). */
    available?: (app: AppDef) => boolean;
  },
): DocumentSurface {
  const def = nodeKindById(file.type);
  if (!def) throw new Error(`Unknown node type: ${file.type}`);
  const kind = def.id;
  const { apps, prefs, override, available } = opts;
  const openers = appsForFile(apps, file).filter((o) => (available ? available(o.app) : true));
  const asApp = (o: AppOpener): DocumentSurface => ({
    surface: "app",
    appId: o.app.id,
    capability: o.capability,
    kind,
  });

  if (override) {
    const chosen = openers.find((o) => o.app.id === override);
    if (chosen) return asApp(chosen);
  }
  const ext = lastExtension(file.name);
  for (const preferred of [ext && prefs?.[ext], prefs?.[kind]]) {
    const chosen = preferred && openers.find((o) => o.app.id === preferred);
    if (chosen) return asApp(chosen);
  }
  // The browser is the floor, never the default — it is filtered out of every step but the explicit
  // ones above, and re-enters only as the surface that RENDERS whatever the steps below decide.
  const claims = openers.filter((o) => !o.app.browser || appOpensFileKind(o.app, file));
  const native = claims.find((o) => o.capability === "own");
  if (native) return asApp(native);
  const view = claims.find((o) => o.capability === "view");
  if (view) return asApp(view);
  if (def.surface) return { surface: def.surface, kind };
  const imported = claims.find((o) => o.capability === "import");
  if (imported) return asApp(imported);
  return { surface: "none", kind };
}

/** Whether this app has a settings surface under `scope` (the Settings → Apps row + its route guard). */
export function appHasSettings(app: AppDef, scope: AppSettingsScope): boolean {
  return !!app.settings?.includes(scope);
}

/** The Admin console's folder on the home screen — its sections are grouped rather than loose tiles. */
export const ADMIN_FOLDER_ID = "admin";
export const ADMIN_FOLDER_NAME = "Admin";

/**
 * The tile captions, keyed by app id — the words {@link appLabel} resolves against.
 *
 * Handed in as a VALUE rather than read from a translator, because this module is imported by
 * `deployments/platform/cloudflare/web-app-worker`, `deployments/platform/cloudflare/api-worker` and `deployments/clients/electron-desktop-app` and has no request context to read a locale from. The web
 * layer builds one of these from `core.apps.*` (`useAppLabels()` on the client,
 * `appLabels()` in an async RSC) and passes it down; a module-scope builder that cannot call a hook
 * takes it as an argument, exactly as `artifactLabel(labels, kind)` does for artifact kinds.
 */
export type AppLabels = Readonly<Record<string, string>>;

/**
 * THE display name for an app — what a person reads in a header, a tab, an "Open in …" menu.
 *
 * Every surface used to spell this `appById(id)?.label ?? id`, which is why the Human Body app's own
 * home page introduced itself as `human-body`: the id was missing from {@link APPS}, and the fallback
 * printed the URL slug at the user. An id is an ADDRESS. It is never copy.
 *
 * Three sources, in this order, and the order is the whole design:
 *
 *   1. **`labels[id]`** — our copy for a registry tile, in the viewer's language.
 *   2. **The app's authored name** — a manifest-backed app's own `label`. Author content, never
 *      translated (§1c). It sits BELOW the catalog so that a first-party manifest which shadows a
 *      registry id (`human-body`, `files`) does not drag the caption back to English.
 *   3. **A humanized id** (`human-body` → "Human Body", `3d` → "3D") — so a missing entry degrades to
 *      something readable instead of leaking the slug.
 *
 * @param app The app id, or the {@link AppDef} itself when the caller holds one. Passing the record is
 *            the ONLY way an authored name is seen: an id alone carries no `label`, because the only
 *            defs that have one are manifest-backed (a static registry row never sets it), and those
 *            are not reachable from an id here — this module holds the model, not the catalog.
 */
export function appLabel(app: string | AppDef, labels: AppLabels): string {
  const id = typeof app === "string" ? app : app.id;
  const translated = labels[id];
  if (translated) return translated;
  const authored = typeof app === "string" ? undefined : app.label;
  if (authored) return authored;
  return humanizeAppId(id);
}

/**
 * An app id read as words — the last-resort caption, and the only one that is a DERIVATION rather than
 * a lookup. Exported because a surface that renders an id we have no entry and no manifest for (a
 * shortcut to an uninstalled app) still owes the reader something better than the slug.
 */
export function humanizeAppId(id: string): string {
  return id
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((word) =>
      // A word that starts with a digit is a designator, not a noun — "3d" is "3D", not "3d".
      /^\d/.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
}

/** The viewer context an app gate is resolved against. */
export interface AppContext {
  /** Staff admin (`users.isAdmin`) — unlocks the Admin folder + any admin-gated app. */
  isAdmin?: boolean;
  /** The viewer's feature flags (`/me` → `flags`). A flag not known to be on is off. */
  flags?: Readonly<Record<string, boolean>>;
  /**
   * What the viewer has turned ON for themselves (from `/me`) — unlocks {@link AppGate} `optIn` apps.
   *
   * Deliberately a set of keys rather than the raw account fields: this module must not learn what
   * "worker mode" is, only that a viewer has it. Absent ⇒ nothing opted in, which is the correct
   * default for a signed-out visitor and for any caller that has not resolved it.
   */
  optIns?: readonly AppOptIn[];
}

/** Whether an app is available to a viewer. */
export function appAvailable(app: AppDef, ctx: AppContext): boolean {
  switch (app.gate.kind) {
    case "always":
      return true;
    case "admin":
      return !!ctx.isAdmin;
    case "flag":
      return ctx.flags?.[app.gate.flag] === true;
    case "optIn":
      return !!ctx.optIns?.includes(app.gate.key);
  }
}

// `APPS`, `appById`, `resolveApps` and `availableAppIds` are in `@commandagi/apps-registry`, not here.
// They need every applet, and an applet is built on top of core — composing them here pointed the
// bottom of the stack at the top and made the workspace graph a cycle. This module keeps the MODEL
// (what an app is, who may see one); the registry package holds the SET.

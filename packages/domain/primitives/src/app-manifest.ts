/**
 * `app.json` — the manifest for a file-backed app (docs/architecture/platform/SERVERLESS_OS.md §2d).
 *
 * **Every app is just a VFS directory with an entrypoint.** The one thing the OS defines is *how an app
 * registers its entrypoint* — `app.json` at the dir root naming the entrypoint (and, for `ref` apps, an
 * href). Everything else under the dir is the app's own business: the platform is an OS, it does not
 * opine on what an app keeps in its dir (assets, data, sub-tools — an app decides). `/apps/<id>` in the
 * catalog is a SHORTCUT to that real dir, owned by the app's owner — a first-party app's dir lives on
 * the commandagi platform account; a user/third-party app's on its author's drive. So "install/host an
 * app" = "own a dir with an `app.json`."
 *
 * An "app" is one type with three tiers: a `ref` app is a pure route (today's system apps, no code); a
 * `worker`/`wasi`/`vm` app runs its entrypoint on the §3 execution contract. The manifest DECLARES the
 * capabilities it needs — peripherals under `dev/`, drive dirs, net — granted at install/run as Drive
 * shares / access grants (the same substrate as §2c port ACLs). PURE: shape + `/apps` projection.
 *
 * Publishing note (§2d): the rendering/hoisting/isolation contract is still open, but the dir+entrypoint
 * shape is settled — the contract is deliberately minimal and MUST be dogfooded by a first-party app
 * before third parties publish; the store is strictly downstream of a working first-party app.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import type { AppDef, AppGate, AppCategory, AppOpen } from "./apps";
import { claimTokens } from "./apps";
import { nodeKindById, resolveNodeKind, type NodeType } from "@commandagi/node-kinds";

// Re-exported from the taxonomy, which owns it because the `app` FOLDER MARKER needs the filename and
// `file-kinds.ts` deliberately imports nothing. Consumers keep importing it from here (or from the
// package root) exactly as before.
export { APP_MANIFEST_FILE } from "@commandagi/node-kinds";

/**
 * An entrypoint the PLATFORM ships, named `bundled:<name>` — resolved from a registry of binaries
 * compiled into the worker rather than read from the app's Drive dir.
 *
 * The scheme exists because that is the ONLY thing that differed between the two wasi run paths.
 * `runLintApp` and `runWasiFileBackedApp` were byte-identical except for where the `.wasm` came from
 * (a static import of `deployments/platform/cloudflare/api-worker/wasm/cagi-lint.wasm` vs. `apps/<id>/<entrypoint>` on a drive), and the
 * harness told them apart with `if (manifest.id === "lint")` — encoding "this app's binary ships with
 * the platform" as an app id, which no second app could ever share and no third party could declare.
 *
 * Returns the bundled binary's name, or `null` for an ordinary in-dir entrypoint path.
 */
export function bundledEntrypoint(entrypoint: string | undefined): string | null {
  if (!entrypoint?.startsWith(BUNDLED_ENTRYPOINT_PREFIX)) return null;
  return entrypoint.slice(BUNDLED_ENTRYPOINT_PREFIX.length) || null;
}
export const BUNDLED_ENTRYPOINT_PREFIX = "bundled:";

/**
 * HOW AN APP'S WINDOW MOUNTS — see {@link AppManifest.ui}. One of the two halves the deleted
 * `AppRuntime` was overloaded to mean, and a NAMED type rather than an inline enum because it is the
 * subject of a trust-tier policy ({@link uiAllowedForTier}) that has to spell it in a table.
 */
export const AppUiMount = lazySchema(() => z.enum(["route", "frame", "native"]));
export type AppUiMount = z.infer<typeof AppUiMount>;

export const AppCapAccess = lazySchema(() => z.enum(["read", "write", "control"]));
export type AppCapAccess = z.infer<typeof AppCapAccess>;

/** One SDK verb an app registers (docs/architecture/platform/SERVERLESS_APPS.md §3) — a named tool the app handles, callable by
 *  agents (`call_app_tool`) and developers alike, dispatched to the app's process (its entrypoint sees the
 *  `tool` name in its args). This is the collapse: a script-tool is just an app with one such entrypoint. */
/**
 * HOW ONE TOOL EXECUTES — the SURVIVING runtime enum, and the concept the dissolution moved toward.
 *
 * The deleted `AppRuntime` (`ref|worker|wasi|vm`) answered "how does this app's UI mount" AND "how
 * does an invocation execute" in one field, which is why two apps needed hardcoded id checks in the
 * run harness. Those are different questions with different answers per app, and they are now two
 * things: {@link AppUiMount} for the window, this for the invocation. Note what is NOT here: `ref`.
 *
 *  - `native` — the PLATFORM implements this verb ({@link AppToolDef.handler}); no app code runs at
 *    all. This is the common shape for a first-party app whose tools compose platform primitives.
 *  - `wasi` / `worker` / `vm` — the app's own entrypoint runs, on that tier.
 *
 * **Most apps declare no tools and no entrypoint, and therefore have no runtime of any kind** — the
 * registry composes 69 apps and 24 `tools.ts` rows, so roughly two in three are a route and nothing
 * else. An app is not a process; a TOOL CALL may be one. (No hard ratio here on purpose: this said
 * "65 of 68" while the true figures were 45 of 69.)
 */
export const AppToolRuntime = lazySchema(() => z.enum(["native", "wasi", "worker", "vm"]));
export type AppToolRuntime = z.infer<typeof AppToolRuntime>;

export const AppToolDef = lazySchema(() => z.object({
  name: z.string(),
  description: z.string().default(""),
  /** JSON Schema for the verb's args (what the agent fills in). */
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  /**
   * How this VERB executes. Absent ⇒ {@link entrypointRuntime} of the app's own entrypoint, which
   * keeps the common case — every tool runs the app — a thing you do not have to write down.
   */
  runtime: AppToolRuntime.optional(),
  /**
   * For `runtime: "native"` — the platform handler that implements this verb, named as data.
   *
   * A NAME, never an app id: the run harness looks the handler up in one registry, so adding a
   * natively-implemented verb costs a registry row instead of a branch. This is what replaced
   * `if (manifest.id === MODEL_TRAINING_APP_ID && (args.tool === "distill" || …))` — a condition that
   * had to be read to discover that two of that app's three tools never ran its bundle at all.
   */
  handler: z.string().optional(),
}));
export type AppToolDef = z.infer<typeof AppToolDef>;

/** One capability an app DECLARES it needs — granted at install/run as a Drive share / access grant. */
export const AppCapability = lazySchema(() => z.object({
  /** "peripheral" (a dev/ path), "dir" (a drive path/glob), "net" (egress), "embodiment" (a embodiment id) … */
  kind: z.string(),
  target: z.string(),
  access: AppCapAccess.default("read"),
}));
export type AppCapability = z.infer<typeof AppCapability>;

/**
 * ONE `opens` claim in a manifest — a bare string, or the same claim with its capability spelled out.
 *
 * The bare string is what a third-party author writes and knows (`".sch"`, `"stl"`, `"3d"`), and it
 * stays the common case. The object form exists because a manifest previously could not say anything
 * BUT `own`: every claim was flattened to it, so a first-party applet's declaration
 * (`{kind:"csv", capability:"import"}`) could not survive a round trip through `app.json`.
 *
 * That mattered the moment first-party apps became file-backed. `capability` is what ORDERS the
 * Open-with list (`own` → `view` → `import`, ranked by how much of the original survives), so a
 * flattened manifest does not merely lose a detail — it promises that every claimant round-trips the
 * file, and silently reorders the list so a lossy importer can be offered ahead of the app that reads
 * the format in place. `primary` rides along for the same reason: it is the tie-break WITHIN a
 * capability, and dropping it re-opens the "the default and the list disagree" split that
 * `AppDef.opens` was created to close.
 *
 * A stranger's manifest may still only ever CLAIM these; whether the claim is honoured is decided by
 * the same resolution every applet goes through, and a claim on a type the platform does not model
 * still becomes an `ext:` edge rather than extending the taxonomy.
 */
export const AppManifestOpen = lazySchema(() => z.union([
  z.string(),
  z.object({
    kind: z.string(),
    capability: z.enum(["own", "view", "import"]).default("own"),
    primary: z.boolean().optional(),
  }),
]));
export type AppManifestOpen = z.infer<typeof AppManifestOpen>;

export const APP_MANIFEST_GATES = ["always", "admin"] as const;
export const APP_MANIFEST_CATEGORIES = ["core", "environments", "build", "comms", "admin"] as const;

// ─── The frontend package — OS-native window chrome (docs/architecture/platform/SERVERLESS_APPS.md §1) ─────────────────────
//
// An app DECLARES its window as a FLAT LIST OF PANES; the OS shell renders the chrome natively (the
// house design system) and each pane names a CONTENT SOURCE. So an app is a composition of OS surfaces
// + its own sandboxed content, never a raw iframe, and never its own hand-rolled rails.
//
// The shape here is deliberately THE SAME shape the web shell's panel registry already uses
// (`deployments/platform/cloudflare/web-app-worker/src/components/regions/panels.tsx`: `Panel { id, region, scope, label, content, order }`),
// because a declared app pane and a natively-contributed panel are the SAME THING — a manifest pane is
// just a panel whose content is named by data instead of by a React node. Keeping one shape is what
// lets `AppWindow` contribute an app's panes straight into the shell registry, so a third-party app
// gets the identical rails, tab strips, collapse state, mobile bottom-bar and resize behavior as a
// first-party surface, for free. A pane is therefore `{ region, scope }` — NOT four fixed arrays:
//   - four arrays force every consumer to fan out 4×, and forbid ever moving a pane between rails;
//   - and a static array cannot express "these panes belong to the focused DOCUMENT", which is the
//     whole of the multi-document case (an IDE-style app whose inspector/outline swap per open file).

/** Which rail/area a pane docks into. `main` is not a different kind of region — it is simply the
 *  region the window designates as its FOCUS region: the active `main` tab is what `document`-scoped
 *  panes are resolved against. */
export const AppPaneRegion = lazySchema(() => z.enum(["left", "right", "bottom", "main"]));
export type AppPaneRegion = z.infer<typeof AppPaneRegion>;

/**
 * How long a pane lives and when it shows — the field that distinguishes the two real layout cases:
 *  - `app`      — pinned for the app's whole lifetime, regardless of which document is focused (an
 *                 IDE's Explorer/Search/Source-Control/Agent/terminals).
 *  - `document` — belongs to ONE open document; shown only while that document is the focused `main`
 *                 tab, and swapped out wholesale when focus moves (an editor's inspector/outline/DRC).
 * Maps onto the shell registry's `PanelScope`: `app` → the app's workspace scope, `document` → the
 * focused tab's scope.
 */
export const AppPaneScope = lazySchema(() => z.enum(["app", "document"]));
export type AppPaneScope = z.infer<typeof AppPaneScope>;

/** Where a pane's content comes from (docs/architecture/platform/SERVERLESS_APPS.md §1b). */
export const AppPaneSource = lazySchema(() => z.object({
  /** `process`/`iframe` — the app's own endpoint on its isolated origin (optionally at `route`);
   *  `scene` — a strict-CSP inline `html` scene; `drive` — a native Drive folder/file view at `path`;
   *  `editor` — a native file editor for `path`; `embodiment` — a native embodiment theater for `embodimentId`. */
  kind: z.enum(["process", "iframe", "scene", "drive", "editor", "embodiment"]),
  /** For process/iframe: a path on the app endpoint (default "/"). */
  route: z.string().optional(),
  /** For scene: the inline HTML document (strict-CSP, capped). */
  html: z.string().optional(),
  /** For drive/editor: the Drive path the pane opens. Bindings (`${cwd}`, `${document}`, …) are
   *  substituted by {@link resolvePaneSource} against the live window context — never ad-hoc by a
   *  renderer. */
  path: z.string().optional(),
  /** For embodiment: the embodiment id the theater shows. `${embodiment}` binds to the window's focused embodiment. */
  embodimentId: z.string().optional(),
  /** For embodiment: the thread the embodiment streams within — embodiment frames are thread-addressed
   *  (`embodimentId|channelId` inside a thread), so a embodiment pane needs both. `${thread}` binds it. */
  threadId: z.string().optional(),
}));
export type AppPaneSource = z.infer<typeof AppPaneSource>;

/** One tab/pane in a region — a titled surface fed by a {@link AppPaneSource}. */
export const AppPane = lazySchema(() => z.object({
  id: z.string(),
  title: z.string(),
  region: AppPaneRegion.default("main"),
  scope: AppPaneScope.default("app"),
  /** Sort within a region (lower first) — same semantics as the shell registry's `Panel.order`. */
  order: z.number().default(0),
  /** The shell icon the pane's dock tab wears (a name from the workbench's icon set); every non-main pane names one. */
  icon: z.string().optional(),
  source: AppPaneSource,
}));
export type AppPane = z.infer<typeof AppPane>;

/** An app's declared window layout — ONE flat list of panes, each carrying its own region + scope. The
 *  shell groups them; nothing here presumes a rail exists or is non-empty. */
export const AppLayout = lazySchema(() => z.object({
  panes: z.array(AppPane).default([]),
}));
export type AppLayout = z.infer<typeof AppLayout>;

/** The panes of one region, in declared order. The ONE grouping helper — no consumer re-implements it. */
export function panesInRegion(layout: AppLayout | undefined, region: AppPaneRegion): AppPane[] {
  return (layout?.panes ?? []).filter((p) => p.region === region).sort((a, b) => a.order - b.order);
}

/**
 * The live context a pane's source is resolved against — the missing parameter binding that `${cwd}`
 * string-interpolation was standing in for. A `document`-scoped pane is resolved once per focused
 * document, so its `path` names THAT document rather than a fixed manifest string.
 */
export interface AppPaneContext {
  /** The app's launch directory. */
  cwd?: string;
  /** The focused document's Drive path (for `document`-scoped panes). */
  documentPath?: string;
  /** The focused embodiment id. */
  embodimentId?: string;
  /** The thread the focused embodiment streams within. */
  threadId?: string;
}

const PANE_BINDINGS = ["cwd", "document", "embodiment", "thread"] as const;

function bind(value: string | undefined, ctx: AppPaneContext): string | undefined {
  if (!value) return value;
  return value.replace(/\$\{(\w+)\}/g, (whole, key: string) => {
    switch (key as (typeof PANE_BINDINGS)[number]) {
      case "cwd":
        return ctx.cwd ?? "";
      case "document":
        return ctx.documentPath ?? "";
      case "embodiment":
        return ctx.embodimentId ?? "";
      case "thread":
        return ctx.threadId ?? "";
      default:
        return whole; // unknown binding — leave literal rather than silently blanking it
    }
  });
}

/** Substitute a pane source's declared bindings against the live window context. Pure. */
export function resolvePaneSource(source: AppPaneSource, ctx: AppPaneContext): AppPaneSource {
  return {
    ...source,
    path: bind(source.path, ctx),
    embodimentId: bind(source.embodimentId, ctx),
    threadId: bind(source.threadId, ctx),
  };
}

/** `app.json` — the manifest of a file-backed app or a lone script. */
export const AppManifest = lazySchema(() => z.object({
  id: z.string(),
  label: z.string(),
  icon: z.string().default("app"),
  version: z.string().default("0.0.0"),
  /**
   * Where a `ui: "route"` app launches. An app with an {@link AppManifest.entrypoint} and no route of
   * its own leaves this absent — the launcher addresses it at `/app/apps/<id>`.
   *
   * There is no longer a `runtime` field beside these two. It named `ref|worker|wasi|vm`, which was
   * two facts fused: WHERE THE WINDOW MOUNTS (now `ui`, {@link appUiMount}) and WHICH TIER THE CODE
   * RUNS ON (now {@link AppToolRuntime}, derived by {@link entrypointRuntime}). Both halves are
   * already implied by `href`/`entrypoint`, so the field was a hand-maintained third spelling that was
   * free to disagree with them — and it did: `human-body` said `vm` while its window is a first-party
   * React route, and only a registry `href` override kept the launcher from sending files to the
   * sandboxed frame. scratch/RUNTIME_DISSOLUTION_AND_BODY.md §1.
   */
  href: z.string().optional(),
  entrypoint: z.string().optional(),
  capabilities: z.array(AppCapability).default([]),
  /** The SDK verbs this app registers (docs/architecture/platform/SERVERLESS_APPS.md §3) — callable by agents + developers,
   *  dispatched to the app's process. Empty for a pure-UI app. */
  tools: z.array(AppToolDef).default([]),
  gate: z.enum(APP_MANIFEST_GATES).default("always"),
  category: z.enum(APP_MANIFEST_CATEGORIES).default("build"),
  author: z.string().optional(),
  description: z.string().optional(),
  /**
   * FILE-TYPE REGISTRATION (docs/architecture/platform/SERVERLESS_APPS.md §4) — the file types this app claims, so
   * "open this file" routes to it instead of a `switch` in the web app. Each entry is either an
   * extension (`".sch"`, `"sch"`) or a file-kind id from the file-kind registry (`"3d"`, `"drawing"`).
   * Matching is by `appOpensFileKind` in `./apps`; an app claiming nothing is never offered as an opener.
   */
  opens: z.array(AppManifestOpen).default([]),
  /** The frontend package — the app's declared window layout (docs/architecture/platform/SERVERLESS_APPS.md §1). When present,
   *  the shell renders native tab-region chrome and mounts each pane's source; when absent, a code app
   *  falls back to a single full-window frame (its endpoint / the UI shim). */
  layout: AppLayout.optional(),
  /**
   * The Drive dir(s) this app's BUNDLE lives under, most-current first. Absent ⇒ `[id]`.
   *
   * The fact that needs this: a Drive path is a DEPLOYED CONSTANT that must not follow a package
   * rename — `app-model-training`'s bundle is at `apps/training/`. That was a lookup table in the
   * manifest GENERATOR; it is one entry on the app itself now.
   *
   * The list is ORDERED because a rename also strands the old deployment's bytes at the previous path,
   * and the handoff kept reading them until the new path was published. `human-body` used that for
   * `apps/makehuman/` and it is **removed** (2026-08-25) — which is the warning for the next rename
   * that reaches for it. A trailing entry is a fallback that CANNOT report having been taken: a July
   * run executed pre-rename bytes for weeks while the app launched, the VM ran and a mesh came back
   * (docs/records/findings/2026-08-25-a-seed-applied-to-dev-is-not-applied-to-prod.md). Add a second entry
   * only to bridge a live migration, and delete it the moment `driveDirs[0]` has bytes.
   */
  driveDirs: z.array(z.string()).optional(),
  /**
   * HOW THE APP'S WINDOW MOUNTS.
   *
   *  - `route`  — a first-party Next route at {@link AppManifest.href}.
   *  - `frame`  — the sandboxed isolated-origin mount (the ONLY one a third-party app may ask for).
   *  - `native` — a first-party React surface named by {@link AppManifest.nativeUi}.
   *
   * `native` is what replaced `if (id === "model-training") return <ModelTrainingApp/>` in the
   * launcher. That branch existed because the app's TOOLS run on a code tier while its UI is ordinary
   * React, and a manifest had no way to say so — so the fact lived in a condition instead of a
   * declaration. Absent ⇒ derived by {@link appUiMount} from the app's shape, so nothing that does not
   * need this has to write it.
   */
  ui: AppUiMount.optional(),
  /** For `ui: "native"` — the key the web layer resolves to a React component. A KEY, not an app id:
   *  the component map is a web concern (core cannot hold React), but which key an app wants is the
   *  app's own declaration. */
  nativeUi: z.string().optional(),
}));
export type AppManifest = z.infer<typeof AppManifest>;

export function parseAppManifest(body: string | unknown): AppManifest | null {
  try {
    const raw = typeof body === "string" ? JSON.parse(body) : body;
    if (raw == null) return null;
    return AppManifest.parse(raw);
  } catch {
    return null;
  }
}

/**
 * The manifest's `opens: string[]` normalized into {@link AppOpen} edges — the projection that makes a
 * published app's claim and a first-party applet's claim the SAME field.
 *
 * They were two mechanisms for one question, and having two meant "which app opens this?" was resolved
 * by different code depending on who wrote the app — exactly the split that lets first-party behaviour
 * drift away from the contract we ask third parties to satisfy. It is one field now: an applet writes
 * typed edges directly, a stranger writes strings and they land here.
 *
 * **The strings stay loose on purpose.** A manifest author knows `"sch"` or `"stl"`, not our internal
 * kind ids, so each entry is matched as an extension FIRST and as a kind id second. Anything that
 * resolves to no kind at all is dropped rather than invented — a claim on a type the platform does not
 * model is a claim on nothing, and silently minting a kind for it would let a stranger's manifest extend
 * the taxonomy.
 *
 * Capability is always `own`: a third-party app that registers a file type is declaring it OWNS that
 * type. There is no manifest syntax for "I can import this lossily", and adding one before a published
 * app needs it would be inventing a contract for no consumer.
 */
/** The Drive dirs an app's bundle may live under, most-current first — see {@link AppManifest.driveDirs}. */
export function appDriveDirs(m: Pick<AppManifest, "id" | "driveDirs">): string[] {
  return m.driveDirs?.length ? m.driveDirs : [m.id];
}

/**
 * How an app's window mounts — {@link AppManifest.ui}, or derived from the app's SHAPE when it is absent.
 *
 * The derivation was `runtime === "ref" ? "route" : "frame"`, spelled out at each call site before it
 * was collected here. `runtime` is gone, and the shape answers the same question without it: an app
 * that ships code of its own mounts in the sandboxed frame; an app that is only a pointer is a route.
 *
 * An app whose window is a first-party route AND which ships a bundle (`human-body`) has to say so —
 * `ui: "route"`. That is not a regression from the old field, which called it `frame` too; it is the
 * case the old field could not express at all, and the registry's `href` override was masking.
 */
export function appUiMount(m: AppManifest): AppUiMount {
  return m.ui ?? (m.entrypoint ? "frame" : "route");
}

/**
 * The tier an app's OWN ENTRYPOINT runs on, read off the entrypoint itself. `null` ⇒ not a program.
 *
 * This is the half of the deleted `runtime` field that was about execution, and deriving it is the
 * point: the field was a second, hand-maintained spelling of a fact the entrypoint already carries,
 * and two spellings of one fact are free to disagree. What the entrypoint says:
 *
 *  - `bundled:<name>` or `*.wasm` — a WASI module, so the `wasi` tier. (`bundled:` is a binary
 *    compiled into the worker rather than read from the app's Drive dir; see {@link bundledEntrypoint}.)
 *  - a JS/TS module (`.js/.mjs/.cjs/.jsx/.ts/.tsx`) — the light-isolate `worker` tier hosts modules.
 *  - anything else — a shell command (`bash run.sh`), a `.py` script, a native binary. None of those
 *    run in an isolate, so the only tier that can host them is `vm`. This is deliberately the
 *    catch-all rather than a refusal: an unrecognized entrypoint is heavy, not absent, and `vm` is
 *    first-party-only ({@link TIER_TOOL_RUNTIMES}) so guessing it grants a stranger nothing.
 */
export function entrypointRuntime(entrypoint: string | undefined): AppToolRuntime | null {
  if (!entrypoint) return null;
  if (bundledEntrypoint(entrypoint) || /\.wasm$/i.test(entrypoint)) return "wasi";
  if (/\.(?:[mc]?jsx?|tsx?)$/i.test(entrypoint)) return "worker";
  return "vm";
}

/**
 * How invoking `tool` on this app executes — the tool's own declaration, else its entrypoint's tier.
 *
 * `null` means the app cannot run at all (a route with no entrypoint and no tool-level override),
 * which is the honest answer for 65 of 68 apps and is why the run harness refuses them rather than
 * inventing a tier. A tool naming a runtime the app's own entrypoint could not reach is still that
 * tool's answer: a `native` verb runs no app code, so it is legal on an app with no entrypoint at all.
 */
export function toolRuntime(m: AppManifest, toolName: unknown): AppToolRuntime | null {
  const tool =
    typeof toolName === "string" ? m.tools.find((candidate) => candidate.name === toolName) : null;
  if (tool?.runtime) return tool.runtime;
  return entrypointRuntime(m.entrypoint);
}

/**
 * EVERY execution tier this manifest can reach — its entrypoint's own, plus every tier a tool names.
 *
 * The tier gate needs the whole set, not just the entrypoint's: `AppToolDef.runtime` is a per-verb
 * override, so an app whose entrypoint is a harmless `.wasm` can still declare a `vm` tool — or a
 * `native` one, naming a PLATFORM handler. Gating only the app-level answer (which is what the old
 * `runtime` field was) left both of those unchecked.
 */
export function manifestRuntimes(m: AppManifest): AppToolRuntime[] {
  const set = new Set<AppToolRuntime>();
  const own = entrypointRuntime(m.entrypoint);
  if (own) set.add(own);
  for (const tool of m.tools) if (tool.runtime) set.add(tool.runtime);
  return [...set];
}

/** The platform handler implementing `tool`, when it declares one. See {@link AppToolDef.handler}. */
export function toolHandler(m: AppManifest, toolName: unknown): string | null {
  if (typeof toolName !== "string") return null;
  return m.tools.find((candidate) => candidate.name === toolName)?.handler ?? null;
}

export function manifestOpens(m: AppManifest): AppOpen[] {
  const edges = new Map<string, AppOpen>();
  for (const entry of m.opens) {
    // A bare string is the third-party spelling and means `own`, the field's default. The object form is how a first-party applet's own edge survives the round trip.
    const raw = typeof entry === "string" ? entry : entry.kind;
    const capability = typeof entry === "string" ? "own" : entry.capability;
    const primary = typeof entry === "string" ? undefined : entry.primary;
    const claim = raw.replace(/^[.*]+/, "").toLowerCase();
    if (!claim) continue;
    // As an EXTENSION first (that is what a manifest author knows), then as a kind id, and finally as
    // an app-registered type: an extension the platform does not model becomes an `ext:` claim rather
    // than being dropped. Dropping it would silently break a published app whose whole purpose is a
    // format we have never heard of — the exact promise SERVERLESS_APPS.md §4 makes.
    const byExt = resolveNodeKind({ name: `x.${claim}` });
    const kind: string =
      byExt.id !== "other" ? byExt.id : (nodeKindById(claim as NodeType)?.id ?? `ext:${claim}`);
    edges.set(kind, {
      kind: kind as AppOpen["kind"],
      capability,
      ...(primary ? { primary } : {}),
    });
  }
  return [...edges.values()];
}

/**
 * `appOpensFile` lived here and is GONE — superseded, not merely unused.
 *
 * It matched a manifest's `opens` against a file name, and its one caller (`views/documentView.ts`)
 * now asks `appOpensFileKind` in `./apps`, which resolves the same claim through the FILE-KIND
 * relation every app declares. Keeping a second matcher that answers the same question a narrower way
 * is the exact duplication the `opens` model replaced, and `make check-orphan-exports` said so the
 * moment its caller left: a well-tested pure function nothing calls is a plan with green tests
 * (`docs/architecture/trust/REMEDIATION.md` §0).
 */

/**
 * Whether a brokered app-frame call is one of the two routes an app UI is allowed to invoke with its
 * scoped credential. Third-party frames run in `proxy` mode, so this predicate is the contract boundary:
 * they may start their own app and poll one of its runs, but may not use the token against install,
 * review, token-minting, endpoint, or another app's routes.
 *
 * Keep this in core beside {@link APP_UI_BRIDGE} so every host applies the same route grammar. Parsing
 * with a fixed origin canonicalizes dot segments and lets us reject absolute/cross-origin URLs.
 */
export function appProxyCallAllowed(appId: string, method: string, path: string): boolean {
  let url: URL;
  try {
    url = new URL(path, "https://app.invalid");
  } catch {
    return false;
  }
  if (url.origin !== "https://app.invalid" || !path.startsWith("/")) return false;
  const base = `/apps/${encodeURIComponent(appId)}`;
  const verb = method.toUpperCase();
  if (verb === "POST" && url.pathname === `${base}/run`) return true;
  if (verb !== "GET" || !url.pathname.startsWith(`${base}/runs/`)) return false;
  const runId = url.pathname.slice(`${base}/runs/`.length);
  return runId.length > 0 && !runId.includes("/") && runId !== "." && runId !== "..";
}

export function serializeAppManifest(m: AppManifest): string {
  return JSON.stringify(AppManifest.parse(m), null, 2) + "\n";
}

/**
 * Project a manifest into the `/apps` catalog view (docs/architecture/platform/SERVERLESS_OS.md §2d) — so a file-backed app
 * is the same `AppDef` value as a registry entry flowing through the launcher. A ROUTE-mounted app
 * carries its own href; anything else is addressed inside the launcher (`runHref`).
 *
 * The href branch asks {@link appUiMount}, not a runtime: "where does tapping this tile go" is the
 * same question as "how does this app's window mount", and it was previously asked as
 * `runtime === "ref"` here and at two more call sites in the web app.
 */
export function appDefFromManifest(m: AppManifest, runHref: (m: AppManifest) => string): AppDef {
  const gate: AppGate = m.gate === "admin" ? { kind: "admin" } : { kind: "always" };
  const ui = appUiMount(m);
  return {
    id: m.id,
    label: m.label,
    icon: m.icon,
    href: ui === "route" ? (m.href ?? "#") : runHref(m),
    gate,
    category: m.category as AppCategory,
    ui,
    // The file claim rides the tile as the SAME edges an applet declares, so every consumer asks
    // `appsForKind(...)` and never learns whether it is holding a registry applet or a stranger's
    // manifest. An empty claim stays absent rather than an empty array — "no document concept".
    opens: m.opens.length ? manifestOpens(m) : undefined,
  };
}

// ─── The app principal + its scoped credential (docs/architecture/platform/APP_CONTRACT.md §3, §4) ──────────────────────
//
// A running app is a first-class principal — an `agent`-subtype principal (SubjectType/PrincipalType
// already include "agent") holding an AgentAccess-scoped credential. Its token carries ONLY the scopes
// its DECLARED capabilities imply, minted at run after verify-by-delegation ("you can't grant what you
// don't hold"). Everything below is PURE — the mapping the API's app-run harness uses to mint the key,
// and the postMessage handshake the web host + the sandboxed app iframe agree on. No ambient authority.

/**
 * The principal id for a running app instance — an `agent`-subtype principal. `app:<id>` for the app
 * itself; `app:<id>@<installId>` for a specific install/run instance when one is supplied. This is the
 * `principalId` its minted API key carries (principalType `agent`), so audit/attribution reads cleanly.
 */
export function appPrincipalId(appId: string, installId?: string): string {
  return installId ? `app:${appId}@${installId}` : `app:${appId}`;
}

/**
 * The AgentAccess scopes a set of declared capabilities imply — the union collapsed onto the shared
 * capability ladder (`viewer` ‹ `operator` ‹ `operator`+`configure`). Default-DENY: no capabilities →
 * `[]` (the token authorizes nothing). This is the ONLY authority the app's minted credential carries;
 * run-time enforcement is then the token's scopes at `/mcp` plus the per-resource Drive/grant ACL — the
 * manifest is only the declaration that decided which scopes got minted.
 *
 *   read    → ["viewer"]                 observe-only (the `lint` dogfood: one dir/read cap)
 *   write   → ["operator"]               act on the granted resource
 *   control → ["operator","configure"]   orchestrate/configure the granted resource
 */
export function appCapabilityScopes(capabilities: AppCapability[]): string[] {
  let level = 0; // 0 none, 1 read, 2 write, 3 control
  for (const c of capabilities) {
    const l = c.access === "control" ? 3 : c.access === "write" ? 2 : 1;
    if (l > level) level = l;
  }
  switch (level) {
    case 3:
      return ["operator", "configure"];
    case 2:
      return ["operator"];
    case 1:
      return ["viewer"];
    default:
      return [];
  }
}

/**
 * The postMessage protocol between the web host (`AppFrame`) and a sandboxed app iframe (§2 "UI mount").
 * The iframe is served from an ISOLATED origin and embedded `sandbox`ed, so it can never touch the web
 * app's DOM/cookies; it talks home only over these messages + its scoped token. Handshake:
 *   1. iframe → parent:  { type: "cagi-app-ready" }              (once its script has loaded)
 *   2. parent → iframe:  { type: "cagi-app-init", apiBase, appId, capabilities, mode[, token] }
 *      — parent authenticates the SOURCE window BEFORE replying; the token (direct mode only) is the
 *        SCOPED APP credential (never the user's own), so even a leak is bounded to declared capabilities.
 *
 * How the app iframe reaches the API (docs/architecture/platform/APP_CONTRACT.md §2, Phase-3 hardening 4c):
 *  - "direct" — the parent hands the SCOPED token into the frame; the frame `fetch`es `/mcp`/`/apps`
 *    itself. Simpler; acceptable for FIRST-PARTY (and, if the operator opts in, reviewed) apps.
 *  - "proxy" — the token NEVER enters the frame. The frame posts `cagi-app-call` requests; the parent
 *    (which holds the token) performs the fetch, bounded to the app's OWN `/apps/<id>/…` surface, and
 *    posts the result back. The DEFAULT for third-party apps, so a frame compromise cannot exfiltrate a
 *    usable bearer.
 */
export type AppUiMode = "direct" | "proxy";

export const APP_UI_BRIDGE = {
  ready: "cagi-app-ready",
  init: "cagi-app-init",
  /** proxy mode — frame → parent: perform this API call under the app's token on my behalf. */
  call: "cagi-app-call",
  /** proxy mode — parent → frame: the result of a `cagi-app-call`. */
  result: "cagi-app-result",
} as const;

export interface AppUiInitMessage {
  type: typeof APP_UI_BRIDGE.init;
  /** Present ONLY in "direct" mode — the scoped app credential. Absent in "proxy" mode by design. */
  token?: string;
  apiBase: string;
  appId: string;
  capabilities: AppCapability[];
  mode: AppUiMode;
}

/** proxy mode — a call the frame asks the parent to make on its behalf (parent binds it to `/apps/<id>/`). */
export interface AppUiCallMessage {
  type: typeof APP_UI_BRIDGE.call;
  /** correlation id echoed back on the result. */
  id: string;
  method: string;
  /** a path RELATIVE to `apiBase` — the parent rejects anything outside the app's own surface. */
  path: string;
  body?: unknown;
}

export interface AppUiResultMessage {
  type: typeof APP_UI_BRIDGE.result;
  id: string;
  ok: boolean;
  status: number;
  json: unknown;
}

// ─── Trust tiers — which runtime an app is ALLOWED, and which capability kinds (docs/architecture/platform/APP_CONTRACT.md §4) ─
//
// PURE policy over the manifest. The trust DECISION (is this app first-party / reviewed / unreviewed) is
// resolved server-side from ownership + a review grant; this file only encodes what each tier MAY request.
// A manifest requesting a runtime or capability kind above its tier is rejected at install/run — the same
// "can't grant what you don't hold" rule, applied to EXECUTION rather than data.

export const AppTrustTier = lazySchema(() => z.enum(["first-party", "reviewed", "unreviewed"]));
export type AppTrustTier = z.infer<typeof AppTrustTier>;

/**
 * Which EXECUTION tiers each trust tier may reach. `wasi` is the universal floor for untrusted code.
 *
 * Keyed by {@link AppToolRuntime} rather than by the deleted `AppRuntime`, and checked against
 * {@link manifestRuntimes} — every tier the manifest can actually reach, entrypoint AND per-tool
 * override. The old table was consulted once, against the app-level field, which left a `wasi` app's
 * `{runtime:"vm"}` tool and its `{runtime:"native", handler}` tool ungated: `native` names a PLATFORM
 * handler by key, so a stranger could declare one and `runApp` would run it. `ref` is not a row here
 * at all — a route is not an execution tier, and the mount table below is what refuses it.
 *
 * **`vm` IS FIRST-PARTY-ONLY, and that is a statement about the boundary that EXISTS, not the one we
 * want.** `reviewed` held `vm` on the strength of the word "review". But the `vm` executor
 * (`deployments/platform/control/vm-provisioner/poller.mjs` `appRun`) is a `spawnSync("bash", …)` on the long-lived
 * provisioner control-plane host, as root, with the poller's ENTIRE `process.env` spread into the
 * child — which holds `PROVISIONER_SECRET` for every stack it serves and `API_SERVICE_SECRET`, the
 * HMAC that mints a service token for ANY user. The only isolation is a scratch directory, which
 * constrains no process, uid, socket or variable. So `reviewed` was not granting "a real machine"; it
 * was granting root on the control plane plus the credentials to impersonate anyone.
 *
 * A human review gate cannot substitute for an absent technical boundary — the reviewer would have to
 * out-reason every future bundle. Restore `vm` here only once the tier is a real per-run machine (or a
 * container with no metadata route) AND the env is an allowlist. Cost of this line today: zero —
 * `app_versions` and `app_installs` were both 0 in prod and dev on 2026-08-26.
 * docs/records/findings/2026-08-26-the-vm-app-tier-has-no-sandbox.md
 */
const TIER_TOOL_RUNTIMES: Record<AppTrustTier, readonly AppToolRuntime[]> = {
  "first-party": ["native", "worker", "wasi", "vm"],
  reviewed: ["worker", "wasi"],
  unreviewed: ["wasi"],
};

/**
 * Which WINDOW MOUNTS each trust tier may request — the `ui` counterpart to {@link TIER_TOOL_RUNTIMES}.
 *
 * **This table exists because the execution table was silently doing its job.** `app.json` has always
 * said `frame` is "the ONLY one a third-party app may ask for" (see {@link AppManifest.ui}), and
 * nothing read `ui` to enforce it. It appeared to hold only because {@link appUiMount} DERIVES the
 * mount when the field is absent, and the tier tables give a stranger nothing but `wasi` — which
 * derives to `frame`. A rule about UI was being enforced, by accident, by a table about EXECUTION.
 *
 * That accident is gone: `AppRuntime` was deleted in favour of `ui` + {@link AppToolRuntime}
 * (scratch/RUNTIME_DISSOLUTION_AND_BODY.md §1). Without this table an `unreviewed` manifest declaring
 * `ui: "native"` + any `nativeUi` key would mount one of OUR React components — a privilege escalation
 * with no code change anywhere else. Hence a table that states the rule directly.
 *
 * `frame` is the whole third-party allowance, for both untrusted tiers, and review does not widen it:
 *  - `native` names a first-party React component by key. A stranger must never get to name our code,
 *    and a reviewer cannot vet that — the key resolves against a map that changes without them.
 *  - `route` is an ORIGIN route: our Next app, our cookies, our DOM. `frame` is the sandboxed
 *    isolated-origin mount, and it is the only one whose isolation is structural rather than granted.
 */
const TIER_UI_MOUNTS: Record<AppTrustTier, readonly AppUiMount[]> = {
  "first-party": ["route", "frame", "native"],
  reviewed: ["frame"],
  unreviewed: ["frame"],
};

/** Which capability KINDS each trust tier may declare. `null` = any kind (first-party is trusted). An
 *  unreviewed app may only touch its own drive dir; peripherals/embodiments/net/etc. require review. */
const TIER_CAP_KINDS: Record<AppTrustTier, readonly string[] | null> = {
  "first-party": null,
  reviewed: ["dir", "peripheral", "embodiment", "net", "thread", "integration"],
  unreviewed: ["dir"],
};

export function toolRuntimeAllowedForTier(tier: AppTrustTier, runtime: AppToolRuntime): boolean {
  return TIER_TOOL_RUNTIMES[tier].includes(runtime);
}

export function uiAllowedForTier(tier: AppTrustTier, ui: AppUiMount): boolean {
  return TIER_UI_MOUNTS[tier].includes(ui);
}

export function capabilityKindAllowedForTier(tier: AppTrustTier, kind: string): boolean {
  const allowed = TIER_CAP_KINDS[tier];
  return allowed === null || allowed.includes(kind);
}

export interface TierCheck {
  ok: boolean;
  /** machine reason on failure — `runtime_<r>`, `ui_<mount>`, `native_ui_<key>` or `capability_<kind>`. */
  reason?: string;
}

/**
 * Gate a manifest by its trust tier BEFORE any credential is minted or code runs (docs/architecture/platform/APP_CONTRACT.md
 * §4): the window mount it RESOLVES to, every execution tier it can REACH, and every declared
 * `capabilities[].kind` must be within the tier's allowance. This is the execution-side companion to
 * verify-by-delegation (§3, the data side).
 */
export function assertManifestAllowedForTier(tier: AppTrustTier, m: AppManifest): TierCheck {
  // THE MOUNT IS CHECKED FIRST, and the order is load-bearing rather than stylistic. The deleted
  // `runtime` field refused a pure-route manifest as `runtime_ref` before the mount rule was ever
  // consulted; leaving that check first would have meant the machine reason for exactly that refusal
  // changing to `ui_route` on the day the field went. A boundary whose answer moves when its
  // accidental enforcer is removed is the thing this whole check exists to end.
  //
  // The RESOLVED mount, never the raw optional field. `ui` is optional and most manifests omit it, so
  // checking `m.ui` would wave through every app that declines to declare one and gate only the honest
  // ones — the check has to ask what the app will ACTUALLY be mounted as, which is what every consumer
  // asks {@link appUiMount} for.
  const ui = appUiMount(m);
  if (!uiAllowedForTier(tier, ui)) return { ok: false, reason: `ui_${ui}` };
  // `nativeUi` is a KEY into a first-party React component map, so it is authority in its own right
  // even when the mount that would use it is legal — a later reader reaching for `m.nativeUi` without
  // re-deriving the mount must not find a stranger's key sitting there. Separate reason: this is a
  // different claim from the mount, and collapsing them would make the refusal unreadable.
  if (m.nativeUi !== undefined && !uiAllowedForTier(tier, "native"))
    return { ok: false, reason: `native_ui_${m.nativeUi}` };
  // And a `native` mount naming NO component resolves to nothing. Fail loudly here rather than mount a
  // blank surface at run time — there is no fallback mount, by design.
  if (ui === "native" && !m.nativeUi) return { ok: false, reason: "native_ui_missing" };
  // EVERY tier this manifest can reach, not just its entrypoint's — a per-tool `runtime` is an
  // override, and an ungated one is a way to declare `vm` (root on the provisioner) or `native` (a
  // platform handler by key) from an app whose entrypoint looks harmless.
  for (const runtime of manifestRuntimes(m)) {
    if (!toolRuntimeAllowedForTier(tier, runtime))
      return { ok: false, reason: `runtime_${runtime}` };
  }
  for (const c of m.capabilities) {
    if (!capabilityKindAllowedForTier(tier, c.kind))
      return { ok: false, reason: `capability_${c.kind}` };
  }
  return { ok: true };
}

// ─── Content-addressed signed versions + expand/contract updates (docs/architecture/platform/APP_CONTRACT.md §5, Phase 4) ──
//
// PURE shapes + policy for the OPEN STORE. A published app version is content-addressed (a sha-256 of
// its bundle) and signed; the store records `{version, contentHash, signature, signerKeyId, manifest}`
// and re-verifies at install/run. The signing/hashing themselves live server-side (they touch the Drive
// bytes + the service secret); this file only defines the lifecycle enum + the capability-diff that makes
// an UPDATE expand/contract-safe (a contraction applies silently; an expansion needs re-consent).

/** The publish lifecycle of an app version. `draft` → author `submitted` → admin `reviewed` → the
 *  installable `published`. Only a `published` version is installable by anyone; anything below is
 *  installable only by the app's own owner (self-install), like an unaudited integration is SELF_ONLY. */
export const AppVersionStatus = lazySchema(() => z.enum(["draft", "submitted", "reviewed", "published"]));
export type AppVersionStatus = z.infer<typeof AppVersionStatus>;

/** The canonical order the review flow advances a version through (submit → review → publish). */
export const APP_VERSION_STATUS_ORDER: readonly AppVersionStatus[] = [
  "draft",
  "submitted",
  "reviewed",
  "published",
];

/** The identity of one declared capability for diffing — its kind + concrete target (access aside). */
export function capabilityKey(c: AppCapability): string {
  return `${c.kind}:${c.target}`;
}

/** The privilege rank of an access level, so an UPDATE can tell an ESCALATION (write>read) from a peer. */
export function accessRank(access: AppCapAccess): number {
  return access === "control" ? 3 : access === "write" ? 2 : 1;
}

export interface CapabilityDiff {
  /** Capabilities present in the NEW set whose (kind,target) had no counterpart in the OLD set. */
  added: AppCapability[];
  /** Capabilities whose (kind,target) existed but whose access LEVEL rose (read→write→control). */
  escalated: AppCapability[];
  /** Capabilities in the OLD set with no counterpart in the NEW set (a contraction — always safe). */
  removed: AppCapability[];
  /** True when the update EXPANDS reach (any added or escalated capability) → requires re-consent. */
  isExpansion: boolean;
}

/**
 * Diff two capability sets for an expand/contract UPDATE (docs/architecture/platform/APP_CONTRACT.md §5). A capability
 * CONTRACTION (removed, or an unchanged/narrower access) may apply silently; an EXPANSION (a new
 * (kind,target), or a higher access level on an existing one) requires re-consent — an app cannot
 * silently widen its reach across an update, the same discipline migrations use for schema.
 */
export function diffCapabilities(
  oldCaps: AppCapability[],
  newCaps: AppCapability[],
): CapabilityDiff {
  const oldByKey = new Map(oldCaps.map((c) => [capabilityKey(c), c] as const));
  const newByKey = new Map(newCaps.map((c) => [capabilityKey(c), c] as const));
  const added: AppCapability[] = [];
  const escalated: AppCapability[] = [];
  const removed: AppCapability[] = [];
  for (const c of newCaps) {
    const prev = oldByKey.get(capabilityKey(c));
    if (!prev) added.push(c);
    else if (accessRank(c.access) > accessRank(prev.access)) escalated.push(c);
  }
  for (const c of oldCaps) {
    if (!newByKey.has(capabilityKey(c))) removed.push(c);
  }
  return { added, escalated, removed, isExpansion: added.length > 0 || escalated.length > 0 };
}

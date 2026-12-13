// WHAT AN ONTOLOGY FILE IN CODE DECLARES — the half of `./documents.ts` that reads: the vocabulary (the SDK's
// `ontology.ts`), which format a file is by its name, how a document is a tree of elements (`ontologyTree`), what a
// run declared (`declaredOf`), the first comment an empty file gets and what a signed record refuses to have edited.
//
// It stays apart from the write-back (`./write-back.ts`, sucrase's parser) so a reader that never writes (the api
// worker at startup) does not load the parser; `./documents.ts` re-exports all of it.

import { ONTOLOGY } from "commandagi/src/design/ontology";
import { TASKS } from "commandagi/src/design/tasks";
import { SCRIPTS } from "commandagi/src/design/scripts";
import { AGENTS } from "commandagi/src/design/agents";
import { skillVocabulary } from "commandagi/src/design/skills";
import { FAB } from "commandagi/src/design/fab";
import { STUDY } from "commandagi/src/design/study";
import { TESTPLANS } from "commandagi/src/design/testplans";
import { FIRMWARE } from "commandagi/src/design/firmware";
import { RECORDS } from "commandagi/src/design/records";
import { SYSTEMS } from "commandagi/src/design/systems";
import { FLOWS } from "commandagi/src/design/flows";
import { POSTAL } from "commandagi/src/design/postal";
import { BRANDS } from "commandagi/src/design/brands";
import { LOGISTICS } from "commandagi/src/design/logistics";
import { PDF } from "commandagi/src/design/pdf";
import { SCOUTS } from "commandagi/src/design/scouts";
import { MARKET } from "commandagi/src/design/market";
import { OPTIMIZE } from "commandagi/src/design/optimize";
import { CONNECTORS } from "commandagi/src/design/connectors";
import { TRIGGERS } from "./triggers.js";
import { MOUNTS } from "./mounts.js";
import { PRODUCTS } from "./products.js";
import { CARTS } from "./carts.js";
import { STOREFRONTS } from "./storefronts.js";
import { MONEY } from "./money.js";
import { OPPORTUNITIES } from "./opportunities.js";
import { ATTACHMENTS } from "./attachments.js";
import { EVALS } from "./evals.js";
import { ROUTING } from "commandagi/src/design/routing";
import { treePaths, type DocTree, type Vocabulary } from "commandagi/src/design/documents";
import type { CodeTree } from "./write-back.js";
import { sourceLanguage, type ElementSource, type SourceLanguage } from "./source-map.js";
import type { CodeRunOutput } from "./bounds.js";

const VOCABULARIES = { ...ONTOLOGY, ...TASKS, ...SCRIPTS, ...TRIGGERS, ...MOUNTS, ...PRODUCTS, ...CARTS, ...STOREFRONTS, ...MONEY, ...OPPORTUNITIES, ...ATTACHMENTS, ...AGENTS, skill: skillVocabulary, ...FAB, ...STUDY, ...TESTPLANS, ...FIRMWARE, ...RECORDS, ...SYSTEMS, ...FLOWS, ...POSTAL, ...BRANDS, ...LOGISTICS, ...PDF, ...SCOUTS, ...EVALS, ...ROUTING, ...MARKET, ...CONNECTORS, ...OPTIMIZE } as const;
export type CodeFormat = keyof typeof VOCABULARIES;

/** The format a code file declares, by its name: `world.tsx`, `definition.tsx`, `<name>.dashboard.tsx`, `<name>.geo.tsx` (and a geo project's `<name>.shock.tsx`, `.scenario.tsx`, `.geomodel.tsx`, `.geoparams.tsx`, `.geolayer.tsx`, `.geoformula.tsx`, `.geoview.tsx`, `.georeport.tsx`, `.geograph.tsx`), `<name>.opgraph.tsx`, `<name>.task.tsx`, `<name>.project.tsx`, `<name>.script.tsx`, `<name>.cam.tsx`, `<name>.slice.tsx`, `<name>.study.tsx` (or `.jsx`). */
export function codeFormatOf(path: string): CodeFormat | null {
  const name = path.split("/").pop() ?? path;
  if (/^world\.(?:[jt]sx|py|rs)$/i.test(name)) return "world";
  if (/^definition\.(?:[jt]sx|py|rs)$/i.test(name)) return "device";
  if (/^firmware\.(?:[jt]sx|py|rs)$/i.test(name)) return "firmware";
  if (/\.dashboard\.(?:[jt]sx|py|rs)$/i.test(name)) return "dashboard";
  if (/\.geo\.(?:[jt]sx|py|rs)$/i.test(name)) return "geo";
  if (/\.shock\.(?:[jt]sx|py|rs)$/i.test(name)) return "shock";
  if (/\.scenario\.(?:[jt]sx|py|rs)$/i.test(name)) return "scenario";
  if (/\.geomodel\.(?:[jt]sx|py|rs)$/i.test(name)) return "geomodel";
  if (/\.geoparams\.(?:[jt]sx|py|rs)$/i.test(name)) return "geoparams";
  if (/\.geolayer\.(?:[jt]sx|py|rs)$/i.test(name)) return "geolayer";
  if (/\.geoformula\.(?:[jt]sx|py|rs)$/i.test(name)) return "geoformula";
  if (/\.geoview\.(?:[jt]sx|py|rs)$/i.test(name)) return "geoview";
  if (/\.georeport\.(?:[jt]sx|py|rs)$/i.test(name)) return "georeport";
  if (/\.geograph\.(?:[jt]sx|py|rs)$/i.test(name)) return "geograph";
  if (/\.opgraph\.(?:[jt]sx|py|rs)$/i.test(name)) return "opgraph";
  if (/\.task\.(?:[jt]sx|py|rs)$/i.test(name)) return "task";
  if (/\.project\.(?:[jt]sx|py|rs)$/i.test(name)) return "project";
  if (/\.script\.(?:[jt]sx|py|rs)$/i.test(name)) return "script";
  if (/^triggers\.(?:[jt]sx|py|rs)$/i.test(name)) return "triggers";
  if (/^mounts\.(?:[jt]sx|py|rs)$/i.test(name)) return "mounts";
  if (/^attachments\.[jt]sx$/i.test(name)) return "attachments";
  if (/^routing\.(?:[jt]sx|py|rs)$/i.test(name)) return "routing";
  if (/^agent\.(?:[jt]sx|py|rs)$/i.test(name)) return "agent";
  if (/^harness\.(?:[jt]sx|py|rs)$/i.test(name)) return "harness";
  if (/^skill\.(?:[jt]sx|py|rs)$/i.test(name)) return "skill";
  if (/\.cam\.(?:[jt]sx|py|rs)$/i.test(name)) return "cam";
  if (/\.slice\.(?:[jt]sx|py|rs)$/i.test(name)) return "slice";
  if (/\.study\.(?:[jt]sx|py|rs)$/i.test(name)) return "study";
  if (/\.testplan\.(?:[jt]sx|py|rs)$/i.test(name)) return "testplan";
  if (/\.firmware\.(?:[jt]sx|py|rs)$/i.test(name)) return "firmware";
  if (/\.rollout\.(?:[jt]sx|py|rs)$/i.test(name)) return "rollout";
  if (/\.contract\.(?:[jt]sx|py|rs)$/i.test(name)) return "contract";
  if (/\.instance\.(?:[jt]sx|py|rs)$/i.test(name)) return "instance";
  if (/\.req\.(?:[jt]sx|py|rs)$/i.test(name)) return "requirements";
  if (/\.system\.(?:[jt]sx|py|rs)$/i.test(name)) return "system";
  if (/\.interface\.(?:[jt]sx|py|rs)$/i.test(name)) return "interface";
  if (/\.flow\.(?:[jt]sx|py|rs)$/i.test(name)) return "flow";
  if (/\.release\.(?:[jt]sx|py|rs)$/i.test(name)) return "release";
  if (/\.calibration\.(?:[jt]sx|py|rs)$/i.test(name)) return "calibration";
  if (/\.letter\.(?:[jt]sx|py|rs)$/i.test(name)) return "letter";
  if (/\.postcard\.(?:[jt]sx|py|rs)$/i.test(name)) return "postcard";
  if (/\.brand\.(?:[jt]sx|py|rs)$/i.test(name)) return "brand";
  if (/\.supplier\.(?:[jt]sx|py|rs)$/i.test(name)) return "supplier";
  if (/\.logistics\.(?:[jt]sx|py|rs)$/i.test(name)) return "logistics";
  if (/\.pdf\.(?:[jt]sx|py|rs)$/i.test(name)) return "pdf";
  if (/\.scout\.(?:[jt]sx|py|rs)$/i.test(name)) return "scout";
  if (/\.replacement\.(?:[jt]sx|py|rs)$/i.test(name)) return "replacement";
  if (/\.eval\.(?:[jt]sx|py|rs)$/i.test(name)) return "eval";
  if (/\.metric\.(?:[jt]sx|py|rs)$/i.test(name)) return "metric";
  if (/\.market\.(?:tsx|py|rs)$/i.test(name)) return "market";
  if (/\.connector\.(?:[jt]sx|py|rs)$/i.test(name)) return "connector";
  if (/\.product\.(?:[jt]sx|py|rs)$/i.test(name)) return "product";
  if (/\.cart\.(?:[jt]sx|py|rs)$/i.test(name)) return "cart";
  if (/\.storefront\.(?:[jt]sx|py|rs)$/i.test(name)) return "storefront";
  if (/\.money\.(?:[jt]sx|py|rs)$/i.test(name)) return "money";
  if (/\.opportunity\.(?:[jt]sx|py|rs)$/i.test(name)) return "opportunity";
  if (/\.experiment\.(?:[jt]sx|py|rs)$/i.test(name)) return "experiment";
  if (/\.optimize\.[jt]sx$/i.test(name)) return "optimize";
  return null;
}

/** The name an empty file gives what it will declare: its folder for a world or a definition, else its stem. */
export function codeStem(path: string): string {
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  if (/^(world|definition|firmware|triggers|mounts|attachments|routing|agent|harness|skill)\.(?:[jt]sx|py|rs)$/i.test(name)) return parts.pop() || name.replace(/\.(?:[jt]sx|py|rs)$/i, "");
  return name.replace(/\.(dashboard|geo|shock|scenario|geomodel|geoparams|geolayer|geoformula|geoview|georeport|geograph|opgraph|task|project|cam|slice|study|testplan|firmware|rollout|contract|instance|req|system|interface|flow|release|letter|postcard|brand|supplier|logistics|pdf|scout|replacement|eval|metric|market|script|connector|product|cart|storefront|money|opportunity|experiment|optimize)\.(?:[jt]sx|py|rs)$/i, "");
}

/** The SDK module each format's vocabulary is in (Python `commandagi.design.<module>`, Rust `commandagi::design::<module>`). */
export const SDK_MODULE: Record<CodeFormat, string> = {
  world: "ontology",
  device: "ontology",
  dashboard: "ontology",
  geo: "ontology",
  shock: "ontology",
  scenario: "ontology",
  geomodel: "ontology",
  geoparams: "ontology",
  geolayer: "ontology",
  geoformula: "ontology",
  geoview: "ontology",
  georeport: "ontology",
  geograph: "ontology",
  opgraph: "ontology",
  task: "tasks",
  project: "tasks",
  script: "scripts",
  triggers: "triggers",
  mounts: "mounts",
  attachments: "attachments",
  routing: "routing",
  agent: "agents",
  harness: "agents",
  skill: "skills",
  cam: "fab",
  slice: "fab",
  study: "study",
  testplan: "testplans",
  firmware: "firmware",
  rollout: "firmware",
  contract: "records",
  instance: "records",
  requirements: "systems",
  system: "systems",
  interface: "systems",
  flow: "flows",
  release: "records",
  calibration: "records",
  letter: "postal",
  postcard: "postal",
  brand: "brands",
  supplier: "logistics",
  logistics: "logistics",
  pdf: "pdf",
  scout: "scouts",
  replacement: "scouts",
  eval: "evals",
  metric: "evals",
  market: "market",
  connector: "connectors",
  product: "products",
  cart: "carts",
  storefront: "storefronts",
  money: "money",
  opportunity: "opportunities",
  experiment: "opportunities",
  optimize: "optimize",
};

const vocabulary = (format: CodeFormat) => VOCABULARIES[format] as Vocabulary<unknown>;

// i18n-ignore: the text of a code file, not of the shell
const EDITOR: Record<CodeFormat, string> = {
  world: "The world editor",
  device: "The devices view",
  dashboard: "Saving a tab as this dashboard",
  geo: "The geo studio",
  shock: "The geo studio",
  scenario: "The geo studio",
  geomodel: "The geo studio",
  geoparams: "The geo studio",
  geolayer: "The geo studio",
  geoformula: "The geo studio",
  geoview: "The geo studio",
  georeport: "The geo studio",
  geograph: "The geo studio",
  opgraph: "The node-graph editor",
  task: "The tasks app",
  project: "The projects app",
  // A script opens in Code; no app edits one by its elements.
  script: "",
  triggers: "Each trigger route of the API and MCP",
  mounts: "The thread's Tasks section, the tasks app's \"mount to a thread\" and each mount route of the API and MCP",
  attachments: "The thread's skills and apps palette, its plumbing editor, its agent (perception and policy) and each attachment route of the API and MCP",
  routing: "",
  agent: "The agents page",
  // Harnesses ship with CommandAGI (cloud://home/user-commandagi/global/agents/harnesses/); no app edits one.
  harness: "",
  // No app edits a skill yet: a computer-use harness distils it (docs/computer-use.md § skills and frozen chains).
  skill: "",
  cam: "The 3D app's CAM mode",
  slice: "The 3D app's slicing mode",
  study: "The 3D app's study mode",
  testplan: "The test plan view",
  // No app edits a firmware: the build writes a release beside its image (docs/firmware-updates.md), a project its
  // declaration beside its source (docs/devices.md § firmware).
  firmware: "",
  rollout: "The rollout view",
  // No app edits a signed record: the contract rails and the instance ledger write it (api-worker record-document.ts).
  contract: "",
  instance: "",
  requirements: "The requirements editor",
  system: "The system editor",
  interface: "The interface editor",
  flow: "The process flow editor",
  // `commandagi release` writes a release once, from the empty file; nothing edits it after.
  release: "",
  // The calibration editor writes each joint's zero and gains and appends re-zeros; `commandagi calibrate` appends them too.
  calibration: "The calibration editor",
  letter: "The postal pane",
  postcard: "The postal pane",
  brand: "The company app's brands pane",
  supplier: "",
  logistics: "The logistics view",
  pdf: "The PDF app",
  // No app edits a scout's documents yet: a person or the scout agent writes them; the runner reads them (docs/scouts.md).
  scout: "",
  replacement: "",
  eval: "Each eval route of the API and MCP",
  metric: "Each metric route of the API and MCP",
  // The market view and the host write records into it (packages/domain/world/market-code.js), not an edit through
  // the write-back: its comment is its own.
  market: "",
  // A connector opens in Code; a mount names it by its address (docs/namespace.md § connectors).
  connector: "",
  product: "The product view",
  cart: "The cart view",
  // No app edits a storefront: the relisting's builder or a person writes it, and it opens in Code (docs/formats.md § a
  // storefront in code).
  storefront: "",
  money: "The Money app",
  opportunity: "The opportunity view",
  experiment: "The experiment view",
  optimize: "The optimization view",
};

/** The comment over a file its editor wrote first. */
export const firstComment = (format: CodeFormat, name: string, doc?: unknown) =>
  EDITOR[format]
    ? `${name}: ${vocabulary(format).noun} in code. ${EDITOR[format]} writes each edit to this file; edit it here as well.`
    : format === "harness"
      ? `${name}: ${vocabulary(format).noun} in code. It ships with CommandAGI; edit it here.`
      : format === "skill"
        ? `${name}: ${vocabulary(format).noun} in code. A computer-use harness replays it; edit it here.`
      : format === "firmware"
        ? `${name}: ${vocabulary(format).noun} in code. A release states what its image is; a firmware's declaration in its project, the channels a definition naming it is held to (commandagi check). Edit it here.`
      : format === "scout" || format === "replacement"
        ? `${name}: ${vocabulary(format).noun} in code. The scouts read it (docs/scouts.md); edit it here.`
      : format === "release"
        ? `${name}: ${vocabulary(format).noun} in code, written by \`commandagi release\`. Its files are frozen beside it by their digests; a new revision is a new release.`
      : format === "market"
        ? `${name}: ${vocabulary(format).noun} in code. The market view shows it, and the host writes each order, outcome and read-back into it as one element after the last.`
      : hasSignature(doc)
        ? `${name}: ${vocabulary(format).noun} in code. It is signed: what a signature covers is written as it was signed.`
        : `${name}: ${vocabulary(format).noun} in code; edit it here.`;

/** Whether a record holds a signature: a party's (contract) or an event's (instance). */
function hasSignature(doc: unknown): boolean {
  const d = doc as { parties?: { sig?: unknown }[]; events?: { sig?: unknown }[] } | null | undefined;
  return [...(d?.parties ?? []), ...(d?.events ?? [])].some((x) => typeof x?.sig === "string" && x.sig);
}

/**
 * What a signed record refuses to have edited, by name (null: the edit may be written). A contract's signatures cover
 * its terms (`canonicalContractTerms`), so a signed contract's terms stay as signed and a signed party stays as it
 * signed; a new party (a countersignature) may be added. An instance's chain is append-only and each event is signed:
 * a signed event is neither changed nor removed; a new event may be added at its end.
 *
 * `unverified`: the parties whose `sig` the caller checked and found not to verify (a `sig` is the file's bytes, and
 * whoever may write the file may write one). Their slot holds no signature, so it may be filled.
 */
export function signedRefusal(format: CodeFormat, before: unknown, after: unknown, unverified: readonly string[] = []): string | null {
  const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
  if (format === "contract") {
    const b = before as { terms?: unknown; parties?: Record<string, unknown>[] } | null;
    const a = after as { terms?: unknown; parties?: Record<string, unknown>[] };
    const signed = (b?.parties ?? []).filter((p) => typeof p.sig === "string" && p.sig && !unverified.includes(String(p.principal)));
    if (!signed.length) return null;
    if (!same(b!.terms, a.terms)) return `the terms are signed by ${signed.map((p) => String(p.principal)).join(" and ")}; changed terms would no longer verify (a new bargain is a new contract)`;
    for (const p of signed)
      if (!(a.parties ?? []).some((q) => same(q, p))) return `${String(p.principal)}'s signature is part of the record; it is not changed or removed`;
    return null;
  }
  if (format === "instance") {
    const b = (before as { events?: Record<string, unknown>[] } | null)?.events ?? [];
    const a = (after as { events?: Record<string, unknown>[] }).events ?? [];
    for (const [i, e] of b.entries())
      if (typeof e.sig === "string" && e.sig && !same(a[i], e)) return `event ${i} (${String(e.kind)}) is signed by ${String(e.by)}; the chain is append-only`;
  }
  if (format === "market") {
    // A record is what happened or what was sent (an order is recorded before it goes anywhere): appended, never
    // changed or removed.
    const b = (before as { records?: Record<string, unknown>[] } | null)?.records ?? [];
    const a = (after as { records?: Record<string, unknown>[] }).records ?? [];
    for (const [i, r] of b.entries())
      if (!same(a[i], r)) return `record ${i + 1} (${String(r.kind)} at ${String(r.t)}) is recorded; a market file's records are appended, never changed or removed`;
  }
  if (format === "calibration") {
    // A re-zero is an event of the unit (unsigned): appended, never changed or removed.
    const b = (before as { rezeros?: Record<string, unknown>[] } | null)?.rezeros ?? [];
    const a = (after as { rezeros?: Record<string, unknown>[] }).rezeros ?? [];
    for (const [i, e] of b.entries())
      if (!same(a[i], e)) return `re-zero ${i + 1} (${String(e.joint)}, by ${String(e.by)}) is an event of the unit; re-zeros are appended, never changed or removed`;
  }
  return null;
}
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]));
  return v;
}

/** What a run of an ontology file declares: the document the editor edits (null: an empty file that says nothing yet) and its tree. */
export interface Declared<D = unknown> {
  format: CodeFormat;
  doc: D | null;
  /** The tree the file declared, each element with where it was written; null for an empty file. */
  tree: CodeTree | null;
  /** The file's language, and (Python, Rust) its run's map of where each element is. */
  language: SourceLanguage;
  map?: unknown;
}

/**
 * A document as the tree of elements its code writes. A keyed record is itself by its key (`unit#arm`, `pane#a`), a
 * single one by its place (`space`); a split is matched by meaning. `sources` (a run's, by path) say where each was
 * written; a node graph's nodes carry theirs (`meta.source`, a wire's in its target's `meta.sources`).
 */
export function ontologyTree(format: CodeFormat, doc: unknown, sources: Readonly<Record<string, unknown>> = {}): CodeTree {
  const v = vocabulary(format);
  const made = new Map<DocTree, CodeTree>();
  const tree = v.toTree(doc);
  treePaths(tree, v, (t, path) => {
    const rule = v.tags[t.tag];
    const key = rule?.key && t.attrs[rule.key] !== undefined ? t.attrs[rule.key] : undefined;
    const name = key !== undefined ? `${t.tag}#${typeof key === "string" ? key : JSON.stringify(key)}` : (rule?.single || !path) ? path : undefined;
    const source = (t.source ?? sources[path]) as ElementSource | undefined;
    made.set(t, {
      ...(name ? { id: name } : {}),
      tag: t.tag,
      attrs: { ...t.attrs },
      children: [],
      ...(source ? { source } : {}),
      label: key !== undefined && rule?.key ? `<${t.tag} ${rule.key}="${String(key)}">` : `<${t.tag}>`,
    });
  });
  const link = (t: DocTree): CodeTree => {
    const c = made.get(t)!;
    c.children = t.children.map(link);
    return c;
  };
  const root = link(tree);
  if (format === "world") {
    const missing: Record<string, unknown> = Object.create(null);
    const check = (value: unknown, written: unknown, path: string) => {
      if (!value || typeof value !== "object") return;
      for (const [key, field] of Object.entries(value)) {
        if (field === undefined) continue;
        const name = path ? `${path}.${key}` : key;
        if (!written || typeof written !== "object" || !Object.hasOwn(written, key)) missing[name] = field;
        else check(field, (written as Record<string, unknown>)[key], name);
      }
    };
    // The vocabulary may omit unknown fields before the writer can see them. Keep their names for its refusal.
    check(doc, v.fromTree(tree), "");
    if (Object.keys(missing).length) root.rest = JSON.stringify(missing);
  }
  return root;
}

/** Whether a string names a known code-document format vocabulary. */
export function isCodeFormat(value: unknown): value is CodeFormat {
  return typeof value === "string" && Object.hasOwn(VOCABULARIES, value);
}

/**
 * The artifact format declared by the actual code inside a file (from its run output), independent of its filename
 * extension or whether it used `export default` versus a named export.
 */
export function codeFormatOfOutput(out: CodeRunOutput | null | undefined): CodeFormat | null {
  if (!out) return null;
  if (out.document && isCodeFormat(out.document.format)) return out.document.format;
  const firstNamed = out.documents?.find((d) => isCodeFormat(d.format));
  if (firstNamed) return firstNamed.format as CodeFormat;
  if (out.graph && Object.keys(out.graph.nodes ?? {}).length > 0) return "opgraph";
  return null;
}

/** All unique code-document formats declared by a module across its default and named exports. */
export function codeFormatsOfOutput(out: CodeRunOutput | null | undefined): CodeFormat[] {
  if (!out) return [];
  const seen = new Set<CodeFormat>();
  if (out.document && isCodeFormat(out.document.format)) seen.add(out.document.format);
  for (const d of out.documents ?? []) if (isCodeFormat(d.format)) seen.add(d.format);
  if (seen.size === 0 && out.graph && Object.keys(out.graph.nodes ?? {}).length > 0) seen.add("opgraph");
  return [...seen];
}

/** The document and tree a run declared. Resolves artifact type from the evaluated code when `path` carries no format suffix. An empty text declares the format's empty document, or nothing. */
export function declaredOf<D = unknown>(path: string, text: string, out: CodeRunOutput | null): Declared<D> {
  const pathFormat = codeFormatOf(path);
  const format = pathFormat ?? codeFormatOfOutput(out);
  if (!format) throw new Error(`${path} is not a document in code (world.tsx, definition.tsx, firmware.tsx, <name>.dashboard.tsx, <name>.geo.tsx, <name>.shock.tsx, <name>.scenario.tsx, <name>.geomodel.tsx, <name>.geoparams.tsx, <name>.geolayer.tsx, <name>.geoformula.tsx, <name>.geoview.tsx, <name>.georeport.tsx, <name>.geograph.tsx, <name>.opgraph.tsx, <name>.task.tsx, <name>.project.tsx, <name>.script.tsx, triggers.tsx, mounts.tsx, attachments.tsx, routing.tsx, agent.tsx, harness.tsx, skill.tsx, <name>.cam.tsx, <name>.slice.tsx, <name>.study.tsx, <name>.testplan.tsx, <name>.firmware.tsx, <name>.rollout.tsx, <name>.contract.tsx, <name>.instance.tsx, <name>.req.tsx, <name>.system.tsx, <name>.interface.tsx, <name>.flow.tsx, <name>.release.tsx, <name>.letter.tsx, <name>.postcard.tsx, <name>.brand.tsx, <name>.supplier.tsx, <name>.logistics.tsx, <name>.pdf.tsx, <name>.scout.tsx, <name>.replacement.tsx, <name>.eval.tsx, <name>.metric.tsx)`);
  const v = vocabulary(format);
  const language = sourceLanguage(path) ?? "tsx";
  if (!text.trim() || !out) return { format, doc: (v.empty?.(codeStem(path)) as D | undefined) ?? null, tree: null, language };
  const map = out.graph.meta?.sourceMap;
  if (format === "opgraph") {
    if (out.document) throw new Error(`the file declares ${out.document.format}, not a node graph`);
    // The map is where the elements are in this text, not part of the graph the editor edits.
    const { sourceMap: _map, ...meta } = out.graph.meta ?? {};
    const graph = { ...out.graph, ...(Object.keys(meta).length ? { meta } : { meta: undefined }) } as unknown as D;
    if (!Object.keys(meta).length) delete (graph as { meta?: unknown }).meta;
    return { format, doc: graph, tree: ontologyTree(format, graph), language, map };
  }
  const d = out.document;
  if (!d || d.format !== format) throw new Error(`the file declares ${d ? d.format : "something else"}, not ${v.noun} (<${v.root}>)`);
  return { format, doc: d.document as D, tree: ontologyTree(format, d.document, d.sources), language, map };
}

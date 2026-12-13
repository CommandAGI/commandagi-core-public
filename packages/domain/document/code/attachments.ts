// WHAT IS ATTACHED TO A THREAD, IN CODE — `attachments.tsx` in the thread's run folder, beside its `mounts.tsx` and
// `triggers.tsx` (docs/worlds-and-runs.md § a thread's configuration). The file declares one `<attachments>`:
//
//   // <runs folder>/thread-<id>/attachments.tsx
//   export default () => (
//     <attachments>
//       <skill ref="../../skills/review/SKILL.md" />
//       <app id="calendar" />
//       <file ref="../../boards/Balancer/firmware/main.cpp" />
//       <connection ref="github" />
//       <machine ref="../../worlds/bench/world.tsx#arm" />
//       <derived name="hot" op="threshold" sources={[{ embodimentId: "probe", channelId: "temp" }]} threshold={60} />
//       <fabric config={{ ears: "whisper-1" }} mindPin="claude-opus-5-5" added={["eyes"]} gates={{}} />
//       <policy limits={{ maxRate: 2 }} checkpoint={{ id: "ck_1", name: "pick", backend: "lerobot", source: "hub" }} />
//       <perception observe={{ "cam|rgb": { mode: "every" } }} cadence={{}} />
//     </attachments>
//   );
//
// `<skill>` is a skill composed into every member's prompt: `ref` is its `SKILL.md`, a path relative to the run folder
// or an absolute address. `<app>` is an installed app whose tools the room's agents are told of: `id` is the app's
// manifest id (a first-party app has no file). `<file>` is a file the members work from (a source of the thread): `ref`
// is a path relative to the run folder or an absolute address, as a skill's is. `<connection>` is a connected service
// the members may use: `ref` is the integration's id (`github`: any of the account's connections of it) or
// `<integration id>/<connection id>` (that one account; docs/services.md § connections). It names the connection,
// never a credential. `<machine>` is a machine the members work with: `ref` is a unit's address (`<world>#<uid>`, the
// world a path relative to the run folder or an absolute address), or `id` an account's machine (its embodiment id). It
// names the machine; what a member may do with it is its grants'. `<derived>` is a derived stream, its attributes the stream's spec
// verbatim (`@commandagi/core` `DerivedStreamSpec`, keyed by `name`). `<fabric>` is the thread's model fabric (its
// plumbing config, the mind's pinned model, the transducers added, the gates), `<policy>` the limits and checkpoint of
// the thread's policy controller, `<perception>` what the thread observes and at what cadence. Each of the last three
// is at most one, and holds the thread object's shapes verbatim. Writing the file applies it, as writing a
// `mounts.tsx` applies its mounts.
//
// The vocabulary is in this package and joins the SDK's registry where every run declares a file (`./declare.ts`), as
// the triggers' does: the SDK repositories (TypeScript, Python, Rust) take it in their next release
// (docs/next/state-stores.md).

import type { DocTree, Vocabulary } from "commandagi/src/design/documents";

/** A thread's attachments file: `attachments.tsx` (or `.jsx`) in its run folder. */
export const ATTACHMENTS_FILE = /^attachments\.[jt]sx$/i;

export interface AttachedSkill {
  ref: string;
}
export interface AttachedApp {
  id: string;
}
export interface AttachedFile {
  ref: string;
}
export interface AttachedConnection {
  ref: string;
}
/** A unit by its address (`ref`), or an account's machine by its id (`id`): exactly one. */
export interface AttachedMachine {
  ref?: string;
  id?: string;
}
/** A derived stream's spec as the file says it (validated against `DerivedStreamSpec` where it is applied). */
export type AttachedDerived = Record<string, unknown> & { name: string; op: string; sources: unknown[] };
export interface AttachedFabric {
  config?: Record<string, unknown>;
  mindPin?: string;
  added?: string[];
  gates?: Record<string, unknown>;
}
export interface AttachedPolicy {
  limits?: Record<string, unknown>;
  checkpoint?: Record<string, unknown>;
}
export interface AttachedPerception {
  observe?: Record<string, unknown>;
  cadence?: Record<string, unknown>;
}
export interface AttachmentsDoc {
  skills: AttachedSkill[];
  apps: AttachedApp[];
  /** Absent in a doc made before files were attached by code: read as none. */
  files?: AttachedFile[];
  connections?: AttachedConnection[];
  machines?: AttachedMachine[];
  derived: AttachedDerived[];
  fabric?: AttachedFabric;
  policy?: AttachedPolicy;
  perception?: AttachedPerception;
}

const FABRIC_FIELDS = ["config", "mindPin", "added", "gates"] as const;
const POLICY_FIELDS = ["limits", "checkpoint"] as const;
const PERCEPTION_FIELDS = ["observe", "cadence"] as const;

/** A connection by its integration's id, and optionally one connection (account) of it. */
const CONNECTION_REF = /^[a-z0-9][a-z0-9_.-]{0,63}(?:\/[A-Za-z0-9_.:@-]{1,128})?$/;
const text = (v: unknown, max = 1000): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The fields of a single element that are set, each an object (or `mindPin` a text, `added` a list of texts). */
function sectionOf<K extends string>(tag: string, t: DocTree | undefined, fields: readonly K[]): Partial<Record<K, unknown>> | undefined {
  if (!t) return undefined;
  const out: Partial<Record<K, unknown>> = {};
  for (const k of fields) {
    const v = t.attrs[k];
    if (v === undefined) continue;
    if (k === "mindPin") {
      if (!text(v, 300)) throw new Error(`<${tag}> mindPin is a model id, not ${JSON.stringify(v)}`);
    } else if (k === "added") {
      if (!Array.isArray(v) || !v.every((x) => text(x, 200))) throw new Error(`<${tag}> added is a list of texts`);
    } else if (!plainObject(v)) throw new Error(`<${tag}> ${k} is an object, not ${JSON.stringify(v)}`);
    out[k] = v;
  }
  return out;
}

function derivedOf(t: DocTree): AttachedDerived {
  const { name, op, sources } = t.attrs as Record<string, unknown>;
  if (!text(name, 48)) throw new Error(`<derived> name is the stream's slug, not ${JSON.stringify(name)}`);
  if (!text(op, 48)) throw new Error(`<derived name="${name}"> op is the stream's operation (diff, rate, threshold, join, passthrough)`);
  if (!Array.isArray(sources) || !sources.length) throw new Error(`<derived name="${name}"> sources is a list of the channels it reads`);
  return { ...(t.attrs as Record<string, unknown>) } as AttachedDerived;
}

function unique<T>(items: T[], key: (x: T) => string, noun: string): T[] {
  const seen = new Set<string>();
  for (const x of items) {
    const k = key(x);
    if (seen.has(k)) throw new Error(`two ${noun} are ${JSON.stringify(k)}: a thread attaches each once`);
    seen.add(k);
  }
  return items;
}

const attrsOf = (o: Record<string, unknown> | undefined, fields: readonly string[]) =>
  Object.fromEntries(fields.filter((k) => o?.[k] !== undefined).map((k) => [k, o![k]]));

export const attachmentsVocabulary: Vocabulary<AttachmentsDoc> = {
  format: "attachments",
  noun: "what is attached to a thread",
  root: "attachments",
  tags: {
    attachments: { parents: [], attrs: [] },
    skill: { parents: ["attachments"], key: "ref", required: ["ref"], attrs: ["ref"] },
    app: { parents: ["attachments"], key: "id", required: ["id"], attrs: ["id"] },
    file: { parents: ["attachments"], key: "ref", required: ["ref"], attrs: ["ref"] },
    connection: { parents: ["attachments"], key: "ref", required: ["ref"], attrs: ["ref"] },
    machine: { parents: ["attachments"], attrs: ["ref", "id"] },
    derived: { parents: ["attachments"], key: "name", required: ["name", "op", "sources"] },
    fabric: { parents: ["attachments"], single: true, attrs: FABRIC_FIELDS },
    policy: { parents: ["attachments"], single: true, attrs: POLICY_FIELDS },
    perception: { parents: ["attachments"], single: true, attrs: PERCEPTION_FIELDS },
  },
  fromTree(t) {
    const of = (tag: string) => t.children.filter((c) => c.tag === tag);
    const skills = unique(
      of("skill").map((c) => {
        if (!text(c.attrs.ref)) throw new Error(`<skill> ref is the skill's SKILL.md (a path or an address), not ${JSON.stringify(c.attrs.ref)}`);
        return { ref: c.attrs.ref as string };
      }),
      (s) => s.ref,
      "skills",
    );
    const apps = unique(
      of("app").map((c) => {
        if (!text(c.attrs.id, 200)) throw new Error(`<app> id is the app's manifest id, not ${JSON.stringify(c.attrs.id)}`);
        return { id: c.attrs.id as string };
      }),
      (a) => a.id,
      "apps",
    );
    const files = unique(
      of("file").map((c) => {
        if (!text(c.attrs.ref)) throw new Error(`<file> ref is the file (a path or an address), not ${JSON.stringify(c.attrs.ref)}`);
        return { ref: c.attrs.ref as string };
      }),
      (f) => f.ref,
      "files",
    );
    const connections = unique(
      of("connection").map((c) => {
        if (!text(c.attrs.ref, 200) || !CONNECTION_REF.test(c.attrs.ref as string))
          throw new Error(`<connection> ref is an integration's id or <integration id>/<connection id>, not ${JSON.stringify(c.attrs.ref)}`);
        return { ref: c.attrs.ref as string };
      }),
      (c) => c.ref,
      "connections",
    );
    const machines = unique(
      of("machine").map((c): AttachedMachine => {
        const { ref, id } = c.attrs;
        if ((ref === undefined) === (id === undefined)) throw new Error("<machine> names a unit's address (ref) or an account's machine (id): one of them");
        if (ref !== undefined && (!text(ref) || !/#[a-z0-9][a-z0-9-]{0,79}$/.test(ref as string)))
          throw new Error(`<machine> ref is a unit's address (<world>#<uid>), not ${JSON.stringify(ref)}`);
        if (id !== undefined && !text(id, 200)) throw new Error(`<machine> id is an account's machine id, not ${JSON.stringify(id)}`);
        return ref !== undefined ? { ref: ref as string } : { id: id as string };
      }),
      (m) => m.ref ?? `id:${m.id}`,
      "machines",
    );
    const derived = unique(of("derived").map(derivedOf), (d) => d.name, "derived streams");
    const doc: AttachmentsDoc = { skills, apps, files, connections, machines, derived };
    const fabric = sectionOf("fabric", of("fabric")[0], FABRIC_FIELDS);
    const policy = sectionOf("policy", of("policy")[0], POLICY_FIELDS);
    const perception = sectionOf("perception", of("perception")[0], PERCEPTION_FIELDS);
    if (fabric) doc.fabric = fabric as AttachedFabric;
    if (policy) doc.policy = policy as AttachedPolicy;
    if (perception) doc.perception = perception as AttachedPerception;
    return doc;
  },
  toTree(d) {
    const el = (tag: string, attrs: Record<string, unknown>): DocTree => ({ tag, attrs, children: [] });
    const children: DocTree[] = [
      ...(d.skills ?? []).map((s) => el("skill", { ref: s.ref })),
      ...(d.apps ?? []).map((a) => el("app", { id: a.id })),
      ...(d.files ?? []).map((f) => el("file", { ref: f.ref })),
      ...(d.connections ?? []).map((c) => el("connection", { ref: c.ref })),
      ...(d.machines ?? []).map((m) => el("machine", m.ref !== undefined ? { ref: m.ref } : { id: m.id })),
      ...(d.derived ?? []).map((x) => el("derived", { ...x })),
    ];
    if (d.fabric) children.push(el("fabric", attrsOf(d.fabric as Record<string, unknown>, FABRIC_FIELDS)));
    if (d.policy) children.push(el("policy", attrsOf(d.policy as Record<string, unknown>, POLICY_FIELDS)));
    if (d.perception) children.push(el("perception", attrsOf(d.perception as Record<string, unknown>, PERCEPTION_FIELDS)));
    return { tag: "attachments", attrs: {}, children };
  },
  empty: () => ({ skills: [], apps: [], files: [], connections: [], machines: [], derived: [] }),
};

/** The vocabulary of a thread's attachments, by format. */
export const ATTACHMENTS = { attachments: attachmentsVocabulary } as const;

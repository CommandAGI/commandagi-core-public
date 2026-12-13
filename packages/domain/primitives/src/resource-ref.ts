import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import type { Capability } from "./resource-class.js";

/**
 * A RESOURCE IS THE DURABLE THING AUTHORITY AND ECONOMICS REFER TO — and it is not a path.
 *
 * ## The bug this type exists to make unspellable
 *
 * A grant, an offer, a market and a purchase all have to name *the same thing* and keep naming it
 * after somebody drags the file into another folder. Today they name it as a `(resourceType,
 * resourceId)` PAIR OF LOOSE COLUMNS — `grants.resource_type`/`resource_id` (untyped `text`),
 * `listings.resource_type`/`resource_id`, `ContractTerms.subject.resourceType`/`resourceId` — three
 * spellings of one concept with no shared parser, no shared vocabulary and no way to carry a
 * revision. Nothing stops `"embodiment"` in one place and `"device"` in another, and nothing catches
 * it, because both are strings that compare unequal for the same reason a typo does.
 *
 * A `ResourceRef` is that pair, named once, with a canonical string form (`res:<kind>:<id>`) that
 * mirrors the account principal (`acct:user:<id>`) already in `account.ts`.
 *
 * ## A resource is not a VFS node, and the distinction is the whole point
 *
 * One resource may be reachable through SEVERAL nodes — the owner's home, `/explore`,
 * `/marketplace`, a search hit, a `.ref` shortcut, a thread attachment, an external mount. A path is
 * presentation and navigation. **Renaming or moving a node must not invalidate a grant, a
 * publication, an offer, a contract, a market or a historical trade**, and the only way to guarantee
 * that is for none of them to have stored a path in the first place.
 *
 * ## The kind vocabulary is OPEN, and the registry is what is known
 *
 * `grants.resource_type` has no CHECK constraint and `EmbodimentKind` is already an open string for
 * the same reason: a kind the platform has not registered yet must still be *addressable* rather
 * than rejected at the wire. {@link RESOURCE_KINDS} is what the platform knows how to reason about;
 * an unregistered kind resolves to the conservative default — pinnable: false, no declared
 * operations — which means an operator grant over it can do nothing until somebody declares what it
 * can do. Unknown is inert, never permissive.
 */

/** The kinds the platform knows about. Open at the wire — see {@link resourceKindDef}. */
export const KNOWN_RESOURCE_KINDS = [
  "org",
  "thread",
  "world",
  "embodiment",
  "agent",
  "skill",
  "snapshot",
  "drive_file",
  "dashboard",
  "product",
  "product_variant",
  "supplier_product",
  "resource_class",
  "market",
  "publication",
  "catalog",
  "discussion",
  "secret",
] as const;
export type KnownResourceKind = (typeof KNOWN_RESOURCE_KINDS)[number];

/** A resource kind. Open string — the registry says what is *known*, not what is *legal*. */
export const ResourceKind = lazySchema(() => z.string().min(1));
export type ResourceKind = string;

/**
 * WHICH REVISION of the subject an authority or a bargain refers to.
 *
 * `live` follows the resource. `pinned` names an exact content digest and never moves — which is
 * what a paid artifact needs, and what `listings.frozen_resource_json`/`frozen_content_hash` is
 * doing today from beside the index instead of from inside the signed terms.
 */
export const ResourceRevision = lazySchema(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("live") }),
  z.object({ kind: z.literal("pinned"), digest: z.string().min(1) }),
]));
export type ResourceRevision = z.infer<typeof ResourceRevision>;

export const REVISION_LIVE: ResourceRevision = { kind: "live" };

export const ResourceRef = lazySchema(() => z.object({
  kind: ResourceKind,
  id: z.string().min(1),
  /**
   * Absent means LIVE. Optional rather than defaulted, because this type is embedded in signed
   * contract terms: a key that materializes as `revision:{kind:"live"}` on documents that omit it
   * would move the pin of every already-signed document (the same argument
   * `ContractTerms.acceptWindowMs` makes at its own field).
   */
  revision: ResourceRevision.optional(),
}));
export type ResourceRef = z.infer<typeof ResourceRef>;

/** The canonical string form: `res:<kind>:<id>`, or `res:<kind>:<id>@<digest>` when pinned. */
export function formatResourceRef(ref: ResourceRef): string {
  const base = `res:${ref.kind}:${ref.id}`;
  return ref.revision?.kind === "pinned" ? `${base}@${ref.revision.digest}` : base;
}

/**
 * Parse the canonical form, or null when it is not one.
 *
 * The id may itself contain colons (only the first two segments are structural), matching
 * `parseAccountPrincipal`'s tolerance for the same reason: ids are opaque and we do not get to
 * decide what is in them.
 */
export function parseResourceRef(s: string | null | undefined): ResourceRef | null {
  if (!s) return null;
  const m = /^res:([a-z0-9_]+):(.+)$/i.exec(s);
  if (!m) return null;
  const kind = m[1]!;
  const rest = m[2]!;
  const at = rest.lastIndexOf("@");
  if (at > 0) {
    const digest = rest.slice(at + 1);
    if (digest.length > 0 && !digest.includes(":")) {
      return { kind, id: rest.slice(0, at), revision: { kind: "pinned", digest } };
    }
  }
  return { kind, id: rest };
}

/**
 * Do two refs name the same RESOURCE, ignoring which revision each asks for?
 *
 * The distinction matters at exactly one place and it is a real one: a grant on the live resource
 * covers a pinned read of it, but a purchase pinned to digest X was not a purchase of digest Y.
 * Callers say which question they are asking; there is no single `equals`.
 */
export function sameResource(a: ResourceRef, b: ResourceRef): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** Do two refs name the same resource AND the same revision? */
export function sameRevision(a: ResourceRef, b: ResourceRef): boolean {
  if (!sameResource(a, b)) return false;
  const ra = a.revision ?? REVISION_LIVE;
  const rb = b.revision ?? REVISION_LIVE;
  if (ra.kind !== rb.kind) return false;
  return ra.kind !== "pinned" || rb.kind !== "pinned" || ra.digest === rb.digest;
}

/** Build a ref from the loose `(type, id)` pair a row carries. */
export function refOf(kind: string, id: string, revision?: ResourceRevision): ResourceRef {
  return revision ? { kind, id, revision } : { kind, id };
}

// ─── Containment: the resource IS the scope ──────────────────────────────────

/**
 * THE CONTROL SURFACE IS ITS OWN RESOURCE.
 *
 * An earlier design answered "taxi is allowed, flight is denied" with an operation ALLOWLIST on the
 * grant — a second authorization vocabulary beside the one the VFS already has. It is deleted, and
 * the reason is worth keeping: the platform already has a mechanism for "a thing you may write to",
 * and it is **a writable stream at an address**. A parallel verb ontology on the grant meant every
 * access check consulted two models that could disagree, and neither the VFS nor an agent could see
 * the second one.
 *
 * So a controllable surface is a CHILD RESOURCE with its own {@link ResourceRef}:
 *
 * ```
 * aircraft/                     res:embodiment:ac-1
 *   controls/taxi.jsonl         res:command_stream:embodiment:ac-1/controls/taxi.jsonl
 *   controls/flight.jsonl       res:command_stream:embodiment:ac-1/controls/flight.jsonl
 * ```
 *
 * Taxi-but-not-flight is `operator` on the taxi stream, and nothing else. **You do not grant
 * operator on the aircraft and then subtract flight** — a negative rule composes catastrophically
 * (two grants that each deny a different thing produce, under union, a subject who may do both), and
 * a positive allowlist over verbs is a vocabulary nothing else in the system speaks.
 *
 * ## The id encodes the parent, so containment is decidable without a lookup
 *
 * A child's id is `<parentKind>:<parentId>/<path>`. That is not decoration: containment has to be
 * answerable from two refs alone, in a pure function, and a bare path prefix would make
 * `res:thread:abc/x` a descendant of `res:drive_file:abc` — two unrelated resources whose ids happen
 * to share a prefix.
 *
 * ## Safety policy is NOT here
 *
 * Geofences, speed limits, altitude ceilings, order limits, collision avoidance: these are
 * state-dependent and belong to the CONTROLLER that receives the command, not to the ACL. A rule
 * that depends on where the aircraft currently is cannot be a property of a grant, because a grant
 * does not change when the aircraft moves. When a contract needs a bespoke constrained surface, the
 * answer is to materialize a **gated command stream** whose validator implements the pinned policy
 * and grant `operator` on that — a new resource, not a new kind of permission.
 */

/** The kind every writable command surface has. Its id names its parent. */
export const COMMAND_STREAM_KIND = "command_stream";

/** A child resource a kind declares by default. An INSTANCE may declare more (an embodiment's channels). */
export interface ChildResourceDef {
  /** The path beneath the parent (`controls/taxi.jsonl`, `administration/halt.jsonl`). */
  path: string;
  kind: string;
  label: string;
  /**
   * Is this a surface an OPERATOR drives, or a structural child?
   *
   * Only operational descendants receive an inherited `operator`. A structural child — a preview, a
   * transcript — is readable with the parent and is not something a parent-level operator authority
   * should be able to write.
   */
  operational: boolean;
}

/** The ref for a child resource of `parent`. */
export function childRef(parent: ResourceRef, path: string, kind = COMMAND_STREAM_KIND): ResourceRef {
  return { kind, id: `${parent.kind}:${parent.id}/${path}` };
}

/** The parent a child ref names, and the path beneath it. Null when the ref is not a child. */
export function parentOfChild(ref: ResourceRef): { parent: ResourceRef; path: string } | null {
  const m = /^([a-z0-9_]+):(.+)$/i.exec(ref.id);
  if (!m) return null;
  const rest = m[2]!;
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  return { parent: { kind: m[1]!, id: rest.slice(0, slash) }, path: rest.slice(slash + 1) };
}

/**
 * Is `child` contained by `ancestor`?
 *
 * Direct children, and children of children by path prefix. **A resource is not its own descendant** —
 * the caller distinguishes "the grant is ON this resource" from "the grant is on something that
 * contains it", because only the second is subject to an inheritance declaration.
 */
export function isDescendantOf(child: ResourceRef, ancestor: ResourceRef): boolean {
  const cp = parentOfChild(child);
  if (!cp) return false;
  if (sameResource(cp.parent, ancestor)) return true;
  const ap = parentOfChild(ancestor);
  if (!ap) return false;
  return sameResource(cp.parent, ap.parent) && cp.path.startsWith(`${ap.path}/`);
}

// ─── Secrets ─────────────────────────────────────────────────────────────────

/**
 * THE KIND A NAMED SECRET HAS, so that "may this agent read this credential" is asked in the same
 * vocabulary as every other authority question on the platform.
 *
 * Before this kind existed there was no way to ask it at all. A run of code declared the names it
 * wanted and the declaration was HONOURED — an agent that knew a key's name got the key, because
 * nothing in the system could name the key as a thing an authority could be held over. Ambient
 * authority became declared authority and stopped there.
 *
 * ## The id names the DRIVE that holds the value, not "the environment"
 *
 * The env cascade is org-drive ‹ user-drive ‹ project-drive, and each layer is a real `.env` /
 * `.env.enc` file on a real drive with a real manager. A secret's ref is therefore
 * `res:secret:<scopeKind>:<scopeId>/<KEY>` — the child-resource spelling ({@link childRef}), so its
 * parent parses out as `res:user:<id>` / `res:org:<id>` with no extra machinery.
 *
 * That choice buys one property that "a secret belongs to the environment" would have thrown away:
 * **a member cannot delegate an ORG credential to their own agent.** The grant has to be minted on
 * the org drive, and only an owner/admin of the org may write to it. Collapsing every layer into
 * "the caller's effective environment" would have let anyone who merely *inherits* an org key hand
 * it to a program.
 */
export const SECRET_KIND = "secret";

/** The scope a secret lives on: one drive. Mirrors the data layer's `DriveOwner`. */
export interface SecretScope {
  kind: "user" | "org";
  id: string;
}

/** `res:secret:<scopeKind>:<scopeId>/<KEY>` — the ref for one named secret on one drive. */
export function secretRef(scope: SecretScope, key: string): ResourceRef {
  return { kind: SECRET_KIND, id: `${scope.kind}:${scope.id}/${key}` };
}

/**
 * The scope and key a secret ref names, or null when it is not one.
 *
 * The key half is validated against the env-var grammar (`[A-Za-z_][A-Za-z0-9_]*`) rather than taken
 * as "whatever followed the slash": an id is opaque and may contain slashes, so without the check a
 * ref like `res:secret:user:u1/a/b` would parse as a secret named `a/b` that no cascade can ever
 * produce, and a grant on it would be a grant nobody can exercise and nobody can see is dead.
 */
export function parseSecretRef(ref: ResourceRef): { scope: SecretScope; key: string } | null {
  if (ref.kind !== SECRET_KIND) return null;
  const m = /^(user|org):(.+)$/.exec(ref.id);
  if (!m) return null;
  const rest = m[2]!;
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const key = rest.slice(slash + 1);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return null;
  return { scope: { kind: m[1] as "user" | "org", id: rest.slice(0, slash) }, key };
}

// ─── The kind registry ───────────────────────────────────────────────────────

/**
 * WHAT A KIND DECLARES: whether it can be pinned, what it contains, and which capabilities reach
 * into what it contains.
 *
 * `inherits` is **opt-in and per capability**, and the default is nothing. A kind that says nothing
 * contains nothing an ancestor grant can reach, which is the safe direction: an authority that
 * silently spread to a child surface nobody meant to expose is exactly the failure the
 * resource-as-scope model exists to prevent.
 *
 * There is deliberately NO operation vocabulary here any more. What an operator may do to a resource
 * is decided by the resource: a writable stream accepts writes, a read-only node does not, and the
 * VFS node's own affordances are what say so.
 */
export interface ResourceKindDef {
  id: string;
  label: string;
  /** May a revision of this kind be pinned by content digest? */
  pinnable: boolean;
  /** Child resources every instance has. Instances may declare more. */
  children: readonly ChildResourceDef[];
  /** Which capabilities on THIS resource reach its declared descendants. Default: none. */
  inherits: readonly Capability[];
}

const cmd = (path: string, label: string): ChildResourceDef => ({
  path,
  kind: COMMAND_STREAM_KIND,
  label,
  operational: true,
});

function kindDef(
  id: string,
  label: string,
  pinnable: boolean,
  children: readonly ChildResourceDef[] = [],
  inherits: readonly Capability[] = [],
): ResourceKindDef {
  return { id, label, pinnable, children, inherits };
}

/** Every capability reaches a contained resource — the ordinary case for a thing with sub-surfaces. */
const FULL_INHERIT: readonly Capability[] = ["viewer", "operator", "manager"];

export const RESOURCE_KINDS: Readonly<Record<string, ResourceKindDef>> = Object.freeze({
  org: kindDef("org", "Organization", false),
  thread: kindDef("thread", "Thread", false, [cmd("chat.jsonl", "Post a message")], FULL_INHERIT),
  world: kindDef("world", "World", true, [cmd("commands.jsonl", "Issue a command")], FULL_INHERIT),
  /**
   * An embodiment's controllable surfaces are its OUT-CHANNELS, which vary per instance (a host
   * announces them through `OutputSpec`). So the static list is empty and the instance declares
   * them — `outputChannelsFor(kind)` in `ontology.ts` is where the defaults live.
   */
  embodiment: kindDef("embodiment", "Embodiment", false, [], FULL_INHERIT),
  agent: kindDef("agent", "Agent", true, [cmd("run.jsonl", "Run")], FULL_INHERIT),
  skill: kindDef("skill", "Skill", true),
  snapshot: kindDef("snapshot", "Snapshot", true),
  drive_file: kindDef("drive_file", "File", true),
  dashboard: kindDef("dashboard", "Dashboard", false),
  product: kindDef("product", "Product", false),
  product_variant: kindDef("product_variant", "Variant", false),
  /**
   * A SUPPLIER'S IMPORTED SKU — and a DIFFERENT KIND from `product` on purpose.
   *
   * `product` names a row in the first-party commerce catalog, which is hand-authored in the admin
   * console. A supplier product is the fold of an append-only observation stream
   * (`deployments/platform/cloudflare/api-worker/src/data/supplier-product.ts`), every column of it derived, verifiable by rebuilding
   * it. Those are two different things and they cannot share one resource kind: `res:product:<id>`
   * would then resolve into one table or the other depending on the shape of the id, so a grant, an
   * offer, a contract subject or a market instrument naming one could silently reach the other.
   *
   * The same argument already rejected merging them one layer down — see
   * `docs/records/decisions/2026-08-30-a-supplier-product-is-a-projection-not-a-write-target.md`, which
   * refused supplier provenance columns on `products` because "a table that is both hand-authored
   * and derived cannot be verified". Reusing the KIND would re-create exactly that collapse at the
   * identity layer instead of in the schema.
   *
   * NOT pinnable: what a supplier currently sells is a live fold that moves whenever the upstream
   * publishes. A pinned digest of it would name a revision the supplier has no way to honour. What
   * IS pinned is the market fill's contract, which is a different artifact.
   */
  supplier_product: kindDef("supplier_product", "Supplier product", false),
  resource_class: kindDef("resource_class", "Resource class", false),
  /**
   * A market's surfaces split along exactly the line the capability lattice already draws:
   * placing and cancelling are OPERATOR acts on the command streams, halting and resuming are
   * MANAGER acts on the administration streams. `inherits` carries both, so a market manager reaches
   * everything and a market operator reaches only the order streams — because `administration/*`
   * is reached by `manager` alone, which the resolver enforces from the capability, not from a list.
   */
  market: kindDef(
    "market",
    "Market",
    false,
    [
      cmd("commands/order-place.jsonl", "Place an order"),
      cmd("commands/order-cancel.jsonl", "Cancel an order"),
      cmd("commands/order-amend.jsonl", "Amend an order"),
      { path: "administration/halt.jsonl", kind: COMMAND_STREAM_KIND, label: "Halt", operational: false },
      { path: "administration/resume.jsonl", kind: COMMAND_STREAM_KIND, label: "Resume", operational: false },
    ],
    FULL_INHERIT,
  ),
  publication: kindDef("publication", "Publication", false),
  catalog: kindDef("catalog", "Catalog", false, [cmd("import.jsonl", "Run an import")], FULL_INHERIT),
  /**
   * A DISCUSSION IS ITS OWN RESOURCE, and that is what makes "anyone may comment, nobody may edit"
   * expressible with three rungs. A public `viewer` grant on the subject plus a public `operator`
   * grant on its discussion is exactly that sentence.
   */
  discussion: kindDef("discussion", "Discussion", false),
  /**
   * A NAMED SECRET on one drive — see {@link secretRef}.
   *
   * NOT pinnable, and that is a security property rather than an omission: a pinned revision is a
   * content digest, and a digest of a credential is an offline oracle for the credential. There is
   * nothing to pin here that would not be worse than useless.
   *
   * No `children` and no `inherits`, and — the half that matters — **nothing that CONTAINS a secret
   * declares that it inherits toward one**. `org` declares no inheritance at all, so `manager` on an
   * organization does not reach the organization's secrets, and there is no path by which an
   * authority over a container becomes an authority over a credential inside it. Every secret
   * authority is an explicit grant on the secret itself.
   */
  secret: kindDef("secret", "Secret", false),
  /** A writable command surface. Its id names its parent; see {@link childRef}. */
  [COMMAND_STREAM_KIND]: kindDef(COMMAND_STREAM_KIND, "Command stream", false),
});

/**
 * The registered definition for a kind, or the conservative default for one nobody has declared.
 *
 * The default contains nothing and inherits nothing, so an unknown kind is inert: a grant on it
 * reaches it and no further.
 */
export function resourceKindDef(kind: string): ResourceKindDef {
  return RESOURCE_KINDS[kind] ?? kindDef(kind, kind, false);
}

/** Can a revision of this kind be pinned by content digest? */
export function isPinnableKind(kind: string): boolean {
  return resourceKindDef(kind).pinnable;
}

/** The child resources an instance of `parent` has, from its kind plus anything it declares itself. */
export function childrenOf(
  parent: ResourceRef,
  declared: readonly ChildResourceDef[] = [],
): { ref: ResourceRef; def: ChildResourceDef }[] {
  const all = [...resourceKindDef(parent.kind).children, ...declared];
  return all.map((def) => ({ ref: childRef(parent, def.path, def.kind), def }));
}

/**
 * Does a grant of `capability` on `ancestor` reach `target`?
 *
 * Three conditions, and each one deletes real authority if dropped:
 *
 *  - the ancestor's kind must DECLARE that this capability inherits. Silence means no.
 *  - the target must be a declared descendant — a path nobody declared is not a surface an ancestor
 *    grant reaches, which is what stops an instance inventing a channel and inheriting authority
 *    over it.
 *  - a non-operational descendant is reached by `manager` only. `administration/halt.jsonl` is a
 *    market's stop button, and a market operator is somebody who may place orders.
 */
export function inheritsTo(
  ancestor: ResourceRef,
  capability: Capability,
  target: ResourceRef,
  declared: readonly ChildResourceDef[] = [],
): boolean {
  const def = resourceKindDef(ancestor.kind);
  if (!def.inherits.includes(capability)) return false;
  if (!isDescendantOf(target, ancestor)) return false;

  const match = childrenOf(ancestor, declared).find((c) => sameResource(c.ref, target));
  // A descendant nobody declared: reachable only through an explicit grant on itself.
  if (!match) return false;
  if (!match.def.operational && capability !== "manager") return false;
  return true;
}

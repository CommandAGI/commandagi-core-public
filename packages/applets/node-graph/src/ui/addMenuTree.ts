// ─────────────────────────────────────────────────────────────────────────────
// THE ADD MENU'S HIERARCHY — DERIVED from what a node type already says about itself.
//
// The palette used to be one flat list with a section header per `category`. That is fine for the 3D
// stage registry (16 types, 5 categories) and useless for the one the 3D editor actually publishes
// (~90 types once the feature ops, the 28 generative models and the stage ops are all in one registry),
// where "Generate" alone is 28 rows of `Gen Text To Image Flux Schnell`.
//
// The dock is DOMAIN-NEUTRAL and stays so: no per-domain tree, no type name is ever special-cased. The
// pattern to follow is `adapters/containment.ts`'s `inferContainment`, which derives nesting from port
// topology rather than from a list of types. Here the two facts a type already carries are:
//
//   1. `OpDef.category` — the domain's own grouping ("solid", "raster", "Parts", "Generate"). Read as a
//      "/"-separated PATH, so a domain that wants a second declared level writes `"Solid/Boolean"` and
//      nothing in this file changes. Today every domain writes a single segment.
//   2. THE TYPE KEY'S OWN NAMESPACE. Node type keys are already namespaced by their authors — `fx.gain`,
//      `music.instance`, `eda.part.3`, `gen:text-to-image.flux-schnell` — and the segments before the
//      last one are exactly the sub-grouping the author had in mind when they named it. Splitting on
//      `.`/`:` reads that back out; it invents nothing.
//
//   path(type) = segments(category) ++ segments(typeKey minus its last segment)
//
// A type key's LAST segment is the node itself, so it is also the row's LABEL — but only when the title
// is one the domain did not author (i.e. it is exactly `prettify(type)`, which is what the registry
// catalog produces when a def has no title of its own). A domain that wrote "Speech → Text" keeps it.
// Without this a nested row reads "Gen Text To Image Flux Schnell" under "Generate › Text To Image",
// which is the thing that makes a hierarchy look worse than the flat list it replaced.
//
// TWO COLLAPSE RULES keep a SMALL registry from getting a silly-deep tree. They are not thresholds —
// they are the same statement twice:
//
//   • A LEVEL YOU ALWAYS PASS STRAIGHT THROUGH IS NOT A LEVEL. A group with exactly one child is merged
//     into it — keeping the OUTER (declared) title, because that is the name the reader is looking for.
//     So `Generate › Gen › {Text To Image, …}` becomes `Generate › {Text To Image, …}`, and Video's
//     one-node "composite" category becomes a plain row rather than a branch holding a single leaf.
//   • ONE BRANCH IS NOT A TREE. A root holding a single group is that group's contents. The agent
//     plumbing catalog (5 transducers, all `category: "transducer"`) therefore stays a flat list.
//
// Applied to the registries that exist today: stage → 5 root entries, depth 1. Draw → 4, depth 1.
// Video → 4, depth ≤1. Music → 6, depth 1. Agent → flat. The full 3D registry → ~17 root entries,
// depth 2 (only under Generate). Nothing gets a three-level tree over 15 items, and nothing collapses
// into a 90-row list.
//
// AN UNCATEGORISED TYPE NEEDS NO SPECIAL CASE, and that is the point: its path is EMPTY, and the empty
// path is the ROOT. It is a top-level row, in its registration position, reachable in exactly one tap.
// It is deliberately NOT swept into an invented "Other" bucket — that is a grouping the domain never
// declared, and it would bury the one type nobody has classified one level deeper than everything else.
// (`nothingIsDropped` in the tests is the must-fail control for this.)
//
// IF DERIVING WERE NOT ENOUGH: the declaration to add would be `menuPath?: string[]` on `OpDef`, beside
// `inputOptions` — which is already precisely this shape of thing (a domain telling the editor what a
// field really is). It is not needed yet: `category` is a string, so the "/" reading above gives a
// domain arbitrary declared depth with no schema change at all.
// ─────────────────────────────────────────────────────────────────────────────

import type { NGNodeTypeDef } from "./types";

/**
 * A human label for a type key or a path segment (`fx.gain` → `Fx Gain`, `raster-layer` → `Raster
 * Layer`). Shared with `adapters/opgraph.ts`, which titles both nodes and catalog entries with it —
 * the menu's label rule below depends on being able to recognise a title it produced.
 */
export function prettify(type: string): string {
  return type
    .replace(/[._-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/** Separators INSIDE a type key that denote a namespace rather than a word break. */
const NAMESPACE_SEP = /[.:]/;
/** Separator inside a declared `category` that denotes a deeper declared level. */
const CATEGORY_SEP = "/";

/** The namespace segments of a type key, leaf last (`gen:text-to-image.flux` → 3 segments). */
export function typeSegments(type: string): string[] {
  return type
    .split(NAMESPACE_SEP)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The declared category read as a path (`"Solid/Boolean"` → two levels; absent/blank → none). */
export function categorySegments(category: string | undefined): string[] {
  return (category ?? "")
    .split(CATEGORY_SEP)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Where this type lives, outermost first. Empty ⇒ it lives at the root (see the header note). */
export function menuSegments(def: NGNodeTypeDef): string[] {
  return [...categorySegments(def.category), ...typeSegments(def.type).slice(0, -1)]
    .map(prettify)
    .filter(Boolean);
}

/** Did the DOMAIN author this title, or is it the one `registryCatalog` derived from the key? */
function authored(def: NGNodeTypeDef): boolean {
  return def.title !== prettify(def.type);
}

/**
 * The row's words when every namespace segment above it is a group on screen: the type key's LAST
 * segment. A title the domain authored is information the key does not carry, so it survives verbatim.
 */
export function leafLabel(def: NGNodeTypeDef): string {
  const segs = typeSegments(def.type);
  const last = segs[segs.length - 1] ?? def.type;
  return authored(def) ? def.title : prettify(last);
}

/**
 * The label for a leaf that was LIFTED OUT of the branches in `carried` (see the collapse rules).
 *
 * The base label above is only honest while its namespace is visible above it. Inline
 * `gen:mesh-to-splat.trellis` and `gen:texture-mesh.meshy` out of their one-node branches without this
 * and the palette shows two rows reading "Trellis" and two reading "Meshy" — the collapse would have
 * eaten the one segment that told them apart. So a lifted leaf takes its branch names with it, and
 * repeated words are dropped so `Datum` + `Datum Plane` stays "Datum Plane" rather than doubling up.
 */
function liftedLabel(def: NGNodeTypeDef, carried: readonly string[]): string {
  const base = leafLabel(def);
  if (!carried.length || authored(def)) return base;
  const words: string[] = [];
  const seen = new Set<string>();
  for (const word of [...carried, base].join(" ").split(/\s+/).filter(Boolean)) {
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    words.push(word);
  }
  return words.join(" ");
}

// ── The tree ────────────────────────────────────────────────────────────────────────────────────

export interface AddMenuLeaf {
  kind: "leaf";
  /** the registry type key — what `NodeGraphBinding.addNode` is called with. */
  type: string;
  label: string;
  description?: string;
  /** the group titles above it in the FINAL (collapsed) tree, outermost first. A search row prints it. */
  path: string[];
  /** lowercased label + type + title + description + path, so search crosses every branch at once. */
  haystack: string;
}

export interface AddMenuGroup {
  kind: "group";
  title: string;
  /** the path to this group INCLUDING its own title — the navigation key. */
  path: string[];
  children: AddMenuNode[];
  /** leaves beneath it at ANY depth (what the row's count says). */
  count: number;
}

export type AddMenuNode = AddMenuGroup | AddMenuLeaf;

type GroupDraft = { kind: "group"; title: string; children: Draft[] };
/** `carried` = the titles of the one-node branches this leaf was lifted out of, outermost first. */
type LeafDraft = { kind: "leaf"; def: NGNodeTypeDef; carried: string[] };
type Draft = GroupDraft | LeafDraft;

/**
 * Build the palette tree from a binding's `nodeTypes()` catalog.
 *
 * ORDER IS THE REGISTRY'S. A domain registers its ops in a considered order (Draw's is the pipeline:
 * source → vector → composite → raster) and sorting alphabetically throws that away. A group takes the
 * position of its first member.
 */
export function buildAddMenuTree(types: readonly NGNodeTypeDef[]): AddMenuNode[] {
  const root: Draft[] = [];
  const seen = new Set<string>();

  for (const def of types) {
    if (seen.has(def.type)) continue; // a catalog that lists a type twice is one node type, not two
    seen.add(def.type);
    let level = root;
    for (const seg of menuSegments(def)) {
      let group = level.find((n): n is GroupDraft => n.kind === "group" && n.title === seg);
      if (!group) {
        group = { kind: "group", title: seg, children: [] };
        level.push(group);
      }
      level = group.children;
    }
    level.push({ kind: "leaf", def, carried: [] });
  }

  return finalize(flattenSingleRoot(collapse(root)), []);
}

/** A level you always pass straight through is not a level — see the header note. */
function collapse(nodes: Draft[]): Draft[] {
  const out: Draft[] = [];
  for (const node of nodes) {
    if (node.kind === "leaf") {
      out.push(node);
      continue;
    }
    let children = collapse(node.children);
    // Merge every chain of one-child groups into this one, keeping THIS title (the outermost name is
    // the one the reader is looking for — "Generate", not the "gen" that happens to prefix its keys).
    // A segment every one of a branch's leaves shares distinguishes nothing, so dropping it loses
    // nothing either — which is exactly why this one is dropped and the one below is carried.
    while (children.length === 1 && children[0]!.kind === "group") {
      children = (children[0] as GroupDraft).children;
    }
    const only = children.length === 1 ? children[0]! : null;
    if (only && only.kind === "leaf") {
      // A branch holding one node IS that node — but it leaves wearing the branch's name, or the one
      // segment that told it apart from its cousins goes with the branch (see `liftedLabel`).
      out.push({ ...only, carried: [node.title, ...only.carried] });
      continue;
    }
    if (children.length === 0) continue; // unreachable: a group exists only because a leaf made it
    out.push({ kind: "group", title: node.title, children });
  }
  return out;
}

/** One branch is not a tree. */
function flattenSingleRoot(nodes: Draft[]): Draft[] {
  const only = nodes.length === 1 ? nodes[0]! : null;
  return only && only.kind === "group" ? only.children : nodes;
}

function finalize(nodes: Draft[], parentPath: string[]): AddMenuNode[] {
  return nodes.map<AddMenuNode>((node) => {
    if (node.kind === "leaf") {
      const label = liftedLabel(node.def, node.carried);
      return {
        kind: "leaf",
        type: node.def.type,
        label,
        ...(node.def.description ? { description: node.def.description } : {}),
        path: [...parentPath],
        haystack: [label, node.def.type, node.def.title, node.def.description ?? "", ...parentPath]
          .join(" ")
          .toLowerCase(),
      };
    }
    const path = [...parentPath, node.title];
    const children = finalize(node.children, path);
    return { kind: "group", title: node.title, path, children, count: countLeaves(children) };
  });
}

function countLeaves(nodes: readonly AddMenuNode[]): number {
  let n = 0;
  for (const node of nodes) n += node.kind === "leaf" ? 1 : node.count;
  return n;
}

// ── Reading it ──────────────────────────────────────────────────────────────────────────────────

/** Every leaf in the tree, depth-first — the reachability set. */
export function collectLeaves(nodes: readonly AddMenuNode[]): AddMenuLeaf[] {
  const out: AddMenuLeaf[] = [];
  for (const node of nodes) {
    if (node.kind === "leaf") out.push(node);
    else out.push(...collectLeaves(node.children));
  }
  return out;
}

/** How many levels of grouping the tree has. 0 = a flat list. */
export function treeDepth(nodes: readonly AddMenuNode[]): number {
  let deepest = 0;
  for (const node of nodes) {
    if (node.kind === "group") deepest = Math.max(deepest, 1 + treeDepth(node.children));
  }
  return deepest;
}

/** The entries shown at `path` (`[]` = the root). A path that no longer exists yields nothing. */
export function nodesAt(nodes: readonly AddMenuNode[], path: readonly string[]): AddMenuNode[] {
  let level = nodes as AddMenuNode[];
  for (const title of path) {
    const group = level.find((n): n is AddMenuGroup => n.kind === "group" && n.title === title);
    if (!group) return [];
    level = group.children;
  }
  return level;
}

/** The group AT `path`, or null at the root / for a path that no longer exists. */
export function groupAt(
  nodes: readonly AddMenuNode[],
  path: readonly string[],
): AddMenuGroup | null {
  let group: AddMenuGroup | null = null;
  let level = nodes as AddMenuNode[];
  for (const title of path) {
    const hit = level.find((n): n is AddMenuGroup => n.kind === "group" && n.title === title);
    if (!hit) return null;
    group = hit;
    level = hit.children;
  }
  return group;
}

/**
 * Filter ACROSS THE WHOLE TREE, not the open branch — searching is how anyone who knows the node's name
 * uses this menu, and a search that only saw the branch you happened to be standing in would make the
 * hierarchy a cost with no benefit. Every token must match somewhere in the leaf's haystack (so "gen
 * image" narrows), and the ranking is by how well the FIRST token matches the label, because that is
 * the word the person is typing.
 */
export function searchAddMenu(nodes: readonly AddMenuNode[], query: string): AddMenuLeaf[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const first = tokens[0]!;
  const hits: { leaf: AddMenuLeaf; score: number; order: number }[] = [];
  let order = 0;
  for (const leaf of collectLeaves(nodes)) {
    if (!tokens.every((t) => leaf.haystack.includes(t))) continue;
    hits.push({ leaf, score: rank(leaf, first), order: order++ });
  }
  hits.sort((a, b) => a.score - b.score || a.order - b.order);
  return hits.map((h) => h.leaf);
}

function rank(leaf: AddMenuLeaf, token: string): number {
  const label = leaf.label.toLowerCase();
  if (label === token) return 0;
  if (label.startsWith(token)) return 1;
  if (label.includes(token)) return 2;
  if (leaf.type.toLowerCase().includes(token)) return 3;
  return 4;
}

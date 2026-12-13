/**
 * GROUPS — elements of a slide (or the master) that select and move as one, nested as the code nests them
 * (`<group name>` holds elements and groups). Each element names the groups around it, outermost first (`groups`);
 * the owner's paint order keeps a group's members together, so the order is the order of the code's tree.
 *
 * A LEVEL is how deep a selection is: 0 for the slide's own units (an element, or a group at the top), 1 inside one
 * group, and so on. Grouping wraps the selected units of a level in a new group at that level; ungrouping takes that
 * level's group away. A click on the slide selects a unit of level 0.
 *
 * PURE: graphs in, graphs out.
 */

import { literals } from "@commandagi/document/graph";
import { elementIds, setElementOrder, setElementParams } from "./document";
import type { DeckGraph, ElementCommon } from "./types";

/** One node of an owner's element tree: an element, or a group of nodes. */
export type GroupNode = { kind: "element"; id: string } | { kind: "group"; name: string; children: GroupNode[] };

/** The groups an element is in, outermost first. */
export function groupsOf(graph: DeckGraph, id: string): string[] {
  const n = graph.nodes[id];
  return n ? [...((literals(n) as ElementCommon).groups ?? [])] : [];
}

/** An owner's elements as a tree, back to front. A group stands where its backmost member is. */
export function groupTree(graph: DeckGraph, ownerId: string): GroupNode[] {
  const root: GroupNode[] = [];
  const at = new Map<string, GroupNode[]>();
  for (const id of elementIds(graph, ownerId)) {
    let level = root;
    for (const name of groupsOf(graph, id)) {
      let kids = at.get(name);
      if (!kids) {
        const g: GroupNode = { kind: "group", name, children: [] };
        level.push(g);
        at.set(name, (kids = g.children));
      }
      level = kids;
    }
    level.push({ kind: "element", id });
  }
  return root;
}

/** The element ids of a tree, back to front. */
export function flatten(nodes: readonly GroupNode[]): string[] {
  return nodes.flatMap((n) => (n.kind === "element" ? [n.id] : flatten(n.children)));
}

/** The owner's paint order made the tree's: each group's members together. */
export function normalizeGroups(graph: DeckGraph, ownerId: string): DeckGraph {
  const now = elementIds(graph, ownerId);
  const order = flatten(groupTree(graph, ownerId));
  return order.every((id, i) => now[i] === id) ? graph : setElementOrder(graph, ownerId, order);
}

/** The key of the unit an element is at `level`: the group it is in there, or itself. */
export function unitKey(graph: DeckGraph, id: string, level = 0): string {
  const g = groupsOf(graph, id)[level];
  return g !== undefined ? `group:${g}` : id;
}

/** The members of the unit `key` at `level` that are in `ids` (all the owner's when `ids` is absent). */
export function membersOf(graph: DeckGraph, ownerId: string, key: string, level = 0): string[] {
  return elementIds(graph, ownerId).filter((id) => unitKey(graph, id, level) === key && (level === 0 || groupsOf(graph, id).length >= level));
}

/**
 * The level of a selection: the groups all its elements share, less any group the selection fills (selecting all
 * of a group is selecting the group, a unit of the level above).
 */
export function selectionLevel(graph: DeckGraph, ownerId: string, ids: readonly string[]): number {
  if (!ids.length) return 0;
  const paths = ids.map((id) => groupsOf(graph, id));
  let level = 0;
  while (paths.every((p) => p.length > level && p[level] === paths[0]![level])) level++;
  const all = elementIds(graph, ownerId);
  while (level > 0) {
    const prefix = paths[0]!.slice(0, level);
    const inside = all.filter((id) => prefix.every((g, i) => groupsOf(graph, id)[i] === g));
    if (!inside.every((id) => ids.includes(id))) break;
    level--;
  }
  return level;
}

/** The selection's units at its level: each a list of element ids (a group's members, or one element). */
export function unitsOf(graph: DeckGraph, ownerId: string, ids: readonly string[]): string[][] {
  const level = selectionLevel(graph, ownerId, ids);
  const units = new Map<string, string[]>();
  for (const id of elementIds(graph, ownerId)) {
    if (!ids.includes(id)) continue;
    const key = unitKey(graph, id, level);
    units.set(key, [...(units.get(key) ?? []), id]);
  }
  return [...units.values()];
}

/** The ids a click on `id` selects: its unit at level 0 (its outermost group's members), or itself. */
export function clickUnit(graph: DeckGraph, ownerId: string, id: string): string[] {
  const g = groupsOf(graph, id)[0];
  return g === undefined ? [id] : elementIds(graph, ownerId).filter((x) => groupsOf(graph, x)[0] === g);
}

/** The name of the group a selection is exactly (all of it, at its level), or null. */
export function selectedGroup(graph: DeckGraph, ownerId: string, ids: readonly string[]): string | null {
  const units = unitsOf(graph, ownerId, ids);
  if (units.length !== 1) return null;
  const level = selectionLevel(graph, ownerId, ids);
  const g = groupsOf(graph, ids[0]!)[level];
  return g !== undefined && membersOf(graph, ownerId, `group:${g}`, level).every((id) => ids.includes(id)) ? g : null;
}

/** Every group name used on an owner. */
export function groupNames(graph: DeckGraph, ownerId: string): Set<string> {
  return new Set(elementIds(graph, ownerId).flatMap((id) => groupsOf(graph, id)));
}

/**
 * The selection's units wrapped in a new group `name` at their level, standing where the frontmost of them was (as
 * Illustrator does). A group of groups when the units are groups.
 */
export function groupElements(graph: DeckGraph, ownerId: string, ids: readonly string[], name: string): DeckGraph {
  const units = unitsOf(graph, ownerId, ids);
  if (units.length < 2) return graph;
  const level = selectionLevel(graph, ownerId, ids);
  const moving = units.flat();
  let g = graph;
  for (const id of moving) {
    const path = groupsOf(g, id);
    g = setElementParams(g, id, { groups: [...path.slice(0, level), name, ...path.slice(level)] });
  }
  const order = elementIds(g, ownerId);
  const front = Math.max(...moving.map((id) => order.indexOf(id)));
  const next = [...order.slice(0, front + 1).filter((id) => !moving.includes(id)), ...moving, ...order.slice(front + 1)];
  return normalizeGroups(setElementOrder(g, ownerId, next), ownerId);
}

/** The selection's groups at its level taken away: their members are the units of that level now. */
export function ungroupElements(graph: DeckGraph, ownerId: string, ids: readonly string[]): DeckGraph {
  const level = selectionLevel(graph, ownerId, ids);
  let g = graph;
  for (const id of ids) {
    const path = groupsOf(g, id);
    if (path.length <= level) continue;
    const next = [...path.slice(0, level), ...path.slice(level + 1)];
    g = setElementParams(g, id, { groups: next.length ? next : undefined });
  }
  return g;
}

/** The units holding any of `ids` (at level 0) moved to the front or the back of the owner, each kept together. */
export function restackUnits(graph: DeckGraph, ownerId: string, ids: readonly string[], to: "front" | "back"): DeckGraph {
  const keys = new Set(ids.map((id) => unitKey(graph, id, 0)));
  const order = elementIds(graph, ownerId);
  const moving = order.filter((id) => keys.has(unitKey(graph, id, 0)));
  const rest = order.filter((id) => !moving.includes(id));
  return setElementOrder(graph, ownerId, to === "front" ? [...rest, ...moving] : [...moving, ...rest]);
}

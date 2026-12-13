"use client";

/**
 * LAYERS — the slide's elements, top first (the kit's LayerList): the eye, the lock, the name over its kind; a group
 * is a row with its members under it, and a group of groups nests. Click selects (a group row selects its members), drag or Alt+↑/↓ restacks, a
 * double-click renames (the element's `label`, or the group's name). What is locked on the slide is still picked here.
 */

import { LayerList, type LayerItem } from "@commandagi/appkit-ui/studio/creative";
import { plainText, type RichText } from "../richtext";
import { DECK_NODE, type DeckShapeParams } from "../types";
import type { GroupNode } from "../groups";

/** One element of the slide as its node says it (a hidden one too: the slide does not draw it, the panel lists it). */
export interface LayerElement {
  id: string;
  type: string;
  params: Record<string, unknown>;
}
import { useTranslations } from "../messages";
import { DeckGlyph } from "./glyphs";

const GROUP = "group:";

function glyphOf(el: LayerElement) {
  if (el.type === DECK_NODE.text) return <DeckGlyph.Text />;
  if (el.type === DECK_NODE.image) return <DeckGlyph.Image />;
  const shape = (el.params as unknown as DeckShapeParams).shape;
  return shape === "ellipse" ? <DeckGlyph.Ellipse /> : shape === "triangle" ? <DeckGlyph.Triangle /> : shape === "line" ? <DeckGlyph.Line /> : <DeckGlyph.Rect />;
}

export function Layers({
  elements,
  selected,
  onSelect,
  onPatch,
  onOrder,
  onRenameGroup,
}: {
  /** The slide's elements, back to front. */
  elements: readonly LayerElement[];
  selected: readonly string[];
  onSelect: (ids: string[]) => void;
  onPatch: (ids: readonly string[], patch: { visible?: boolean; locked?: boolean; label?: string }) => void;
  /** The slide's elements in this paint order, back to front. */
  onOrder: (ids: string[]) => void;
  /** A group renamed (its members' `groups` follow). */
  onRenameGroup: (from: string, to: string) => void;
}) {
  const t = useTranslations("editors.decks.layers");
  const kindLabel = (el: LayerElement) =>
    el.type === DECK_NODE.text
      ? t("kinds.text")
      : el.type === DECK_NODE.image
        ? t("kinds.image")
        : ({ rect: t("kinds.rect"), ellipse: t("kinds.ellipse"), triangle: t("kinds.triangle"), line: t("kinds.line") } as const)[(el.params as unknown as DeckShapeParams).shape] ?? t("kinds.shape");
  const nameOf = (el: LayerElement) => {
    if (typeof el.params.label === "string" && el.params.label) return el.params.label;
    if (el.type === DECK_NODE.text) return plainText((el.params as { text: RichText }).text).trim().slice(0, 40) || kindLabel(el);
    return kindLabel(el);
  };
  const byId = new Map(elements.map((e) => [e.id, e]));
  const item = (el: LayerElement): LayerItem => ({
    id: el.id,
    name: nameOf(el),
    kind: el.type.replace("deck.", ""),
    kindLabel: kindLabel(el),
    thumb: <span className="text-text-soft grid h-full w-full place-items-center">{glyphOf(el)}</span>,
    visible: (el.params as { visible?: boolean }).visible !== false,
    locked: !!(el.params as { locked?: boolean }).locked,
  });

  // The tree of groups, top first at every level: a group's row stands where its topmost member is.
  const tree: GroupNode[] = [];
  const at = new Map<string, GroupNode[]>();
  for (const el of elements) {
    let level = tree;
    for (const name of (el.params as { groups?: string[] }).groups ?? []) {
      let kids = at.get(name);
      if (!kids) {
        const g: GroupNode = { kind: "group", name, children: [] };
        level.push(g);
        at.set(name, (kids = g.children));
      }
      level = kids;
    }
    level.push({ kind: "element", id: el.id });
  }
  const leaves = (n: GroupNode): string[] => (n.kind === "element" ? [n.id] : n.children.flatMap(leaves));
  const row = (n: GroupNode): LayerItem => {
    if (n.kind === "element") return item(byId.get(n.id)!);
    const kids = [...n.children].reverse().map(row);
    const members = leaves(n).map((id) => item(byId.get(id)!));
    return { id: GROUP + n.name, name: n.name, kind: "group", kindLabel: t("kinds.group"), visible: members.some((m) => m.visible), locked: members.every((m) => m.locked), children: kids };
  };
  const rows = [...tree].reverse().map(row);
  const nodeOf = (id: string, nodes: readonly GroupNode[] = tree): GroupNode | undefined => {
    for (const n of nodes) {
      if ((n.kind === "element" ? n.id : GROUP + n.name) === id) return n;
      if (n.kind === "group") {
        const found = nodeOf(id, n.children);
        if (found) return found;
      }
    }
    return undefined;
  };
  const membersOf = (id: string) => {
    const n = nodeOf(id);
    return n ? leaves(n) : [id];
  };
  // A group row shows selected when all its members are; then its members show as part of it.
  const shown = (r: LayerItem): string[] => (r.children ? (membersOf(r.id).every((m) => selected.includes(m)) ? [r.id] : r.children.flatMap(shown)) : selected.includes(r.id) ? [r.id] : []);
  const shownSelection = rows.flatMap(shown);

  /** Move a row among its siblings (`index` top first), then write the paint order back to front. */
  const move = (id: string, index: number) => {
    const siblingsOf = (nodes: GroupNode[]): GroupNode[] | null => {
      if (nodes.some((n) => (n.kind === "element" ? n.id : GROUP + n.name) === id)) return nodes;
      for (const n of nodes) if (n.kind === "group") {
        const found = siblingsOf(n.children);
        if (found) return found;
      }
      return null;
    };
    const list = siblingsOf(tree);
    if (!list) return;
    const top = [...list].reverse();
    const from = top.findIndex((n) => (n.kind === "element" ? n.id : GROUP + n.name) === id);
    const [moved] = top.splice(from, 1);
    top.splice(index, 0, moved!);
    list.splice(0, list.length, ...top.reverse());
    onOrder(tree.flatMap(leaves));
  };

  return (
    <LayerList
      label={t("title")}
      layers={rows}
      selected={shownSelection}
      onSelect={(ids) => onSelect([...new Set(ids.flatMap(membersOf))])}
      onVisibleChange={(id, visible) => onPatch(membersOf(id), { visible: visible ? undefined : false })}
      onLockedChange={(id, locked) => onPatch(membersOf(id), { locked: locked || undefined })}
      onRename={(id, name) => (id.startsWith(GROUP) ? name.trim() && onRenameGroup(id.slice(GROUP.length), name.trim()) : onPatch([id], { label: name.trim() || undefined }))}
      onMove={move}
    />
  );
}

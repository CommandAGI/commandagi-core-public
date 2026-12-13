/**
 * MASTER VIEW — the master and its layouts drawn as slides, so the one stage, sorter and surface edit them
 * (PowerPoint's Slide Master view). The master shows its background, its own elements and a sample of each text
 * style; a layout shows the master's elements under its placeholders, each drawn as a text box with its prompt.
 * A placeholder on the stage has the id `ph:<name>`: moving it moves the layout's placeholder.
 *
 * PURE: a graph in, resolved slides out.
 */

import { literals } from "@commandagi/document/graph";
import { deckSize, layoutNodes, masterNode, placeholderWithStyle, resolveElements, resolvedTheme, resolveThemeColor } from "./document";
import { richTextFromPlain } from "./richtext";
import {
  DECK_NODE,
  NO_TRANSITION,
  type DeckGraph,
  type DeckLayoutParams,
  type DeckMasterParams,
  type DeckTextParams,
  type PlaceholderDef,
  type PlaceholderRole,
  type ResolvedElement,
  type ResolvedSlide,
} from "./types";

/** A placeholder's id on the master view's stage. */
export const PLACEHOLDER_ID = "ph:";
/** The roles whose text style the master shows and edits, in its order. */
export const STYLE_ROLES: readonly PlaceholderRole[] = ["title", "subtitle", "body"];

/** What the master view draws with words: a placeholder's prompt by role, a style sample's text by role. */
export interface MasterWords {
  prompt: (ph: PlaceholderDef) => string;
  sample: (role: PlaceholderRole) => string;
}

/** Where a role's sample sits on the master (the stock Title and body layout's boxes; the subtitle under the title). */
const SAMPLE_BOX: Record<string, { x: number; y: number; w: number; h: number }> = {
  title: { x: 96, y: 72, w: 1088, h: 120 },
  subtitle: { x: 96, y: 200, w: 1088, h: 60 },
  body: { x: 96, y: 290, w: 1088, h: 300 },
};

const textElement = (id: string, ph: PlaceholderDef, text: string): ResolvedElement => ({
  id,
  type: DECK_NODE.text,
  box: { ...ph.box },
  z: 0,
  opacity: 1,
  placeholder: ph,
  params: { placeholder: ph.name, text: richTextFromPlain(text) } as DeckTextParams,
});

/**
 * The master (`target` its node id) or a layout (`target` a layout node id) as a slide. On the master, its own
 * elements are the slide's, and the style samples are drawn under them; on a layout, the placeholders are the slide's
 * and the master's elements are drawn under them.
 */
export function masterViewSlide(graph: DeckGraph, target: string, words: MasterWords): ResolvedSlide {
  const master = masterNode(graph);
  const theme = resolvedTheme(graph, master);
  const p = literals(master) as unknown as DeckMasterParams;
  const background = resolveThemeColor(p.background, theme) ?? theme.background;
  const own = resolveElements(graph, master.id, undefined, master);
  const base = { index: 0, hidden: false, transition: NO_TRANSITION, background, theme, size: deckSize(graph) };
  if (target === master.id) {
    const samples = STYLE_ROLES.map((role) => textElement(`style:${role}`, placeholderWithStyle({ name: role, role, box: SAMPLE_BOX[role]!, ...(role === "title" ? {} : { color: "theme:body" }) }, master), words.sample(role)));
    return { ...base, id: master.id, masterElements: samples, elements: own };
  }
  const layout = graph.nodes[target];
  const phs = ((literals(layout) as unknown as DeckLayoutParams | undefined)?.placeholders ?? []) as PlaceholderDef[];
  return { ...base, id: target, masterElements: own, elements: phs.map((ph) => textElement(PLACEHOLDER_ID + ph.name, placeholderWithStyle(ph, master), words.prompt(ph))) };
}

/** The master view's cards: the master, then each layout. */
export function masterCards(graph: DeckGraph): { id: string; layout: string | null }[] {
  return [{ id: masterNode(graph).id, layout: null }, ...layoutNodes(graph).map((l) => ({ id: l.id, layout: (literals(l) as unknown as DeckLayoutParams).name }))];
}

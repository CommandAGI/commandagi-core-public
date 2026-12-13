/**
 * THE OP REGISTRY — what a deck node IS, for everything that reads the graph generically.
 *
 * A deck is not evaluated through `evaluateGraph`: its wires are INHERITANCE (a slide points at its
 * layout, a layout at its master, a master at its theme), not dataflow, so the document resolves
 * through `./document.ts` and compiles through `./scene.ts`. This registry exists for the other
 * consumers, and they are real ones: the node dock draws a node's ports and its category from here,
 * the agent's graph tools enumerate types from here, and a generic diff labels a node from here.
 *
 * So every `evaluate` below DELEGATES to the same resolver + compiler rather than reimplementing
 * anything. There is one interpretation of a deck, and this is a second door onto it, not a second
 * implementation. An ELEMENT cannot be evaluated node-locally at all — what its box and its type
 * ramp ARE depends on the layout of the slide it sits on — so it resolves its owning slide and takes
 * its own node out of that scene, which is the honest answer rather than a plausible one.
 */

import { createOpRegistry, type OpRegistry } from "@commandagi/document/graph/registry";
import type { OpGraph, Port } from "@commandagi/document/graph/types";
import type { Scene2D, SceneNode } from "@commandagi/2d-core/2d/scene";
import {
  DECK_NODE,
  ELEMENTS_PORT,
  LAYOUT_PORT,
  MASTER_PORT,
  SCENE_PORT_TYPE,
  THEME_PORT,
} from "./types";
import {
  DEFAULT_THEME,
  ELEMENT_SET,
  SLIDE_SET,
  elementIds,
  makeElement,
  slideIds,
} from "./document";
import { compileDeck, compileSlideScene, sceneForSlide } from "./scene";
import { resolveSlide } from "./document";

/** What a deck node needs to evaluate: the document it belongs to. */
export interface DeckEvalContext {
  graph: OpGraph;
}

const scenePort = (id: string, name: string): Port => ({ id, name, type: SCENE_PORT_TYPE });

/** The slide that owns an element node, or undefined when the element is loose in the graph. */
export function ownerSlideId(graph: OpGraph, elementNodeId: string): string | undefined {
  return slideIds(graph).find((sid) => elementIds(graph, sid).includes(elementNodeId));
}

function elementScene(ctx: DeckEvalContext, id: string): SceneNode | null {
  const sid = ownerSlideId(ctx.graph, id);
  if (!sid) return null;
  const { scene } = sceneForSlide(ctx.graph, sid);
  return findNode(scene.nodes, id);
}

function findNode(nodes: readonly SceneNode[], id: string): SceneNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === "group") {
      const hit = findNode(n.children, id);
      if (hit) return hit;
    }
  }
  return null;
}

export function createDeckRegistry(): OpRegistry<DeckEvalContext> {
  const reg = createOpRegistry<DeckEvalContext>();

  reg.register({
    type: DECK_NODE.doc,
    category: "document",
    inputs: [scenePort(THEME_PORT, "Theme")],
    variadic: [SLIDE_SET],
    outputs: [scenePort("out", "Deck")],
    defaultInputs: () => ({ name: "Untitled", width: 1280, height: 720, dpi: 96 }),
    evaluate: (_node, _inputs, ctx) => ({
      out: compileDeck(ctx.graph).map((c): Scene2D => c.scene),
    }),
  });

  reg.register({
    type: DECK_NODE.theme,
    category: "style",
    inputs: [],
    outputs: [scenePort("out", "Theme")],
    defaultInputs: () => ({ ...DEFAULT_THEME }),
    // A theme produces no pixels of its own; it is read by resolution. Saying so beats returning a
    // plausible empty scene that a caller might try to draw.
    evaluate: () => ({ out: null }),
  });

  reg.register({
    type: DECK_NODE.master,
    category: "document",
    inputs: [scenePort(THEME_PORT, "Theme")],
    variadic: [ELEMENT_SET],
    outputs: [scenePort("out", "Master")],
    defaultInputs: () => ({ name: "Default" }),
    evaluate: () => ({ out: null }),
  });

  reg.register({
    type: DECK_NODE.layout,
    category: "document",
    inputs: [scenePort(MASTER_PORT, "Master")],
    outputs: [scenePort("out", "Layout")],
    defaultInputs: () => ({ name: "Blank", placeholders: [] }),
    evaluate: () => ({ out: null }),
  });

  reg.register({
    type: DECK_NODE.slide,
    category: "document",
    inputs: [scenePort(LAYOUT_PORT, "Layout")],
    variadic: [ELEMENT_SET],
    outputs: [scenePort("out", "Slide")],
    defaultInputs: () => ({}),
    evaluate: (node, _inputs, ctx) => ({
      out: compileSlideScene(resolveSlide(ctx.graph, node.id)).scene,
    }),
  });

  for (const type of [DECK_NODE.text, DECK_NODE.image, DECK_NODE.shape, DECK_NODE.embed] as const) {
    reg.register({
      type,
      category: "element",
      inputs: [],
      outputs: [scenePort("out", "Element")],
      defaultInputs: () => makeElement(type) as unknown as Record<string, unknown>,
      evaluate: (node, _inputs, ctx) => ({ out: elementScene(ctx, node.id) }),
    });
  }

  return reg;
}

export { ELEMENTS_PORT };

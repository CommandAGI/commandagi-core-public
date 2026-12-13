/**
 * THE APP'S OWN AGENT INTERFACE — the tools Paint offers an agent, owned by Paint.
 *
 * Same shape as `AppToolDef` in @commandagi/core (what a third-party `app.json` declares), so a
 * first-party applet and a published app register their agent surface identically. The DECLARATION is
 * here; the I/O half — loading the file from Drive, writing it back, minting scopes — stays in the api
 * Worker, because none of that is portable. See docs/architecture/platform/APPLET_SPEC.md §5.
 *
 * `paint_add_stroke` is the one verb with no Photo/Draw equivalent: it lets an agent literally paint,
 * by tracing a path a human would drag a mouse along, through the exact same `renderStroke` brush engine
 * (`./brush.ts`) the browser editor uses — what an agent paints is what the editor would have painted.
 * Every other verb is the same non-destructive graph-editing shape Photo and Draw already offer: add a
 * node, remove a node, describe the structure, render a flattened copy.
 *
 * The painting's operations (canvas size, the adjustment layers, export) are declared once in
 * `./operations.ts`; their tools (`paint_canvas_size`, `paint_add_levels`, `paint_export` …) are made from those
 * declarations here, never written out (docs/operations-and-tools.md). `action` travels with each tool because a
 * verb's permission is part of what the verb IS; a parallel map keyed by name is a thing that drifts.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { PAINT_AGENT, PAINT_OPERATIONS } from "./operations";

const STRUCTURE = [
  {
    name: "paint_list_nodes",
    action: "view",
    description:
      "List a .paint.tsx document's structure headless: canvas size, and every layer/stroke bottom-to-top with its id, type (paint.layer/paint.fill/paint.group/paint.stroke), name, visibility and opacity. A returned id is what paint_add_stroke's chainParentId, paint_remove_node's nodeId, and every other paint verb take. Read-only.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .paint.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "paint_add_layer",
    action: "configure",
    description:
      "Add a blank, transparent paint.layer to a .paint.tsx document, on top of the stack (or at a given index, counted from the bottom) — the base an agent (or a user) can then paint real strokes onto with paint_add_stroke. Returns the new layer's id.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .paint.tsx file" },
        name: { type: "string", description: "Layer name shown in the layers panel" },
        index: {
          type: "number",
          description: "Position in the stack counted from the BOTTOM. Omit to place on top.",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "paint_add_stroke",
    action: "configure",
    description:
      "Paint ONE real brush stroke onto a .paint.tsx document — a literal, undoable graph node, not a pixel edit: it chains onto chainParentId (a paint.layer/paint.fill/paint.group id from paint_list_nodes to start a fresh chain, or an existing paint.stroke id to keep painting on top of a prior stroke) and, if that parent was the stack's current top, becomes the new top itself. `points` is the path in DOCUMENT pixel coordinates — give at least two for a visible stroke, more for a smooth curve. Brush kinds: round, soft, flat, dryInk, texture (all deposit colour), eraser (subtracts alpha instead), smudge (drags existing pixels — ignores `color`). This is how an agent literally paints: trace a shape, a line, a fill pass, exactly as a human would drag a stylus. Writes the file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .paint.tsx file" },
        chainParentId: {
          type: "string",
          description: "Node id to paint onto (from paint_list_nodes)",
        },
        points: {
          type: "array",
          description: "The stroke path, in document pixel space. At least 2 points.",
          items: {
            type: "object",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              pressure: { type: "number", description: "0..1, default 0.5" },
            },
            required: ["x", "y"],
            additionalProperties: false,
          },
        },
        brush: {
          type: "object",
          description:
            "Brush settings: {kind: 'round'|'soft'|'flat'|'dryInk'|'texture'|'eraser'|'smudge', size, opacity, flow, spacing, jitter}. Omitted fields fall back to a reasonable round-brush default.",
          additionalProperties: true,
        },
        color: {
          type: "array",
          description: "Straight-alpha sRGB [r,g,b,a], each 0..1. Ignored for the 'smudge' kind.",
          items: { type: "number" },
          minItems: 4,
          maxItems: 4,
        },
        name: { type: "string", description: "Stroke name shown in the layers panel" },
      },
      required: ["fileId", "chainParentId", "points"],
      additionalProperties: false,
    },
  },
  {
    name: "paint_remove_node",
    action: "configure",
    description:
      "Remove a layer, group or stroke from a .paint.tsx document by id (a group takes everything inside it with it; removing a stroke takes every later stroke chained on top of it, since those read it as their own source). Writes the file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .paint.tsx file" },
        nodeId: { type: "string", description: "Node id to remove (from paint_list_nodes)" },
      },
      required: ["fileId", "nodeId"],
      additionalProperties: false,
    },
  },
] as const;

export const TOOLS = [...STRUCTURE, ...PAINT_OPERATIONS.map((op) => operationAppTool(op, PAINT_AGENT))];

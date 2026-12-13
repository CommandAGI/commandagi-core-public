/**
 * THE APP'S OWN AGENT INTERFACE — the tools Photo offers an agent, owned by Photo.
 *
 * Same shape as `AppToolDef` in @commandagi/core (what a third-party `app.json` declares), so a
 * first-party applet and a published app register their agent surface identically. The DECLARATION is
 * here; the I/O half — loading the file from Drive, writing it back, minting scopes — stays in the api
 * Worker, because none of that is portable. See docs/architecture/platform/APPLET_SPEC.md §5.
 *
 * ## What an agent should be able to do to a photograph, and what it should not
 *
 * The verbs below are the NON-DESTRUCTIVE ones: add an adjustment layer, set its parameters, reorder
 * the stack, read the histogram, render a flattened copy. That is not a hedge about capability — it is
 * the shape of the document. Every one of these is a `graph → graph` edit that the user can see as a
 * layer, disable, re-order or delete, which is exactly what makes an agent safe to point at someone's
 * photographs: it cannot silently change pixels, because it has no verb that changes pixels. The
 * flattened EXPORT returns BYTES rather than writing a file, so even that leaves the Drive alone.
 *
 * Adding an adjustment layer or a filter, the canvas size and the export are operations, declared once in
 * `../operations.ts`; their tools (`photo_add_levels`, `photo_add_gaussian_blur`, `photo_export` …) are made from
 * those declarations here, never written out (docs/operations-and-tools.md). `action` travels with each tool because
 * a verb's permission is part of what the verb IS; a parallel map keyed by name is a thing that drifts.
 */

import { BLEND_MODES } from "@commandagi/2d-core/color";
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { PHOTO_AGENT, PHOTO_OPERATIONS } from "../operations";

const LAYERS = [
  {
    name: "photo_set_layer",
    action: "configure",
    description:
      "Set a layer's blend mode, opacity, visibility, name, clipping, or — for an adjustment layer — its parameters, in a .img.tsx photo document. One call per layer; every field is optional and only what is given changes.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .img.tsx file" },
        layerId: { type: "string", description: "Layer node id (from photo_describe)" },
        name: { type: "string" },
        visible: { type: "boolean" },
        opacity: { type: "number", description: "0..1" },
        // Derived, not transcribed: the set of blend modes is the W3C compositing list, declared once
        // in @commandagi/2d-core/color. A hand-written enum here would be a second table that goes
        // stale the first time the canonical one grows.
        blend: { type: "string", enum: [...BLEND_MODES] },
        clip: {
          type: "boolean",
          description:
            "Clip to the layer directly below — the layer is masked by that layer's alpha.",
        },
        adjustment: {
          type: "object",
          description: "For an adjustment layer: the settings to merge into its current ones.",
          additionalProperties: true,
        },
      },
      required: ["fileId", "layerId"],
      additionalProperties: false,
    },
  },
  {
    name: "photo_move_layer",
    action: "configure",
    description:
      "Move a layer to a new position in its stack in a .img.tsx photo document. Positions are counted from the BOTTOM, which is compositing order: index 0 is the backmost layer. Reordering never touches the layer's pixels, its filters or its mask.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .img.tsx file" },
        layerId: { type: "string" },
        to: { type: "number", description: "Target index, counted from the bottom." },
      },
      required: ["fileId", "layerId", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "photo_describe",
    action: "view",
    description:
      "Describe a .img.tsx photo document for an agent: canvas size, and every layer bottom-to-top with its id, kind, name, blend mode, opacity, visibility, mask and (for adjustment layers) its settings. This is how an agent learns the layer ids every other photo verb takes. Read-only.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .img.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "photo_histogram",
    action: "view",
    description:
      "The rendered document's 256-bin histogram per channel plus luma, over the opaque pixels only. This is how an agent MEASURES an edit rather than guessing at it — check whether the shadows are clipped, whether an exposure change reached the highlights, whether a white balance actually neutralised. Read-only.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .img.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
] as const;

export const TOOLS = [...LAYERS, ...PHOTO_OPERATIONS.map((op) => operationAppTool(op, PHOTO_AGENT))];

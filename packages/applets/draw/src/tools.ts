/**
 * THE APP'S OWN AGENT INTERFACE — the tools this app offers an agent, owned by the app.
 *
 * Same shape as `AppToolDef` in @commandagi/core (what a third-party `app.json` declares), so a
 * first-party applet and a published app register their agent surface identically. Before this file
 * the platform had two mechanisms for the same sentence: a declarative one for strangers, and a
 * 12.5k-line catalog inside the api Worker for our own applets. There is one now.
 *
 * The DECLARATION moved; the I/O did not. Each verb's handler still runs in the api Worker, because
 * it needs the Worker's env, its Drive bytes and its per-request auth — none of which is portable.
 * So the split is deliberate: the app says what it offers, the Worker performs it. See the splice
 * site in `deployments/platform/cloudflare/api-worker/src/routes/mcp.ts`.
 *
 * Draw's agent surface is the 2D op-graph itself — read the nodes, mutate them, render the result —
 * which is exactly the model this package owns.
 *
 * `computer_annotate` (a drawing shown on a DEVICE's real screen) belongs to the peripheral surface, not to
 * this editor.
 *
 * These are surfaced to the model only when a file of the matching kind is in the agent's context
 * (gated in the worker via `editorKindsForContext`, exactly as robot tools appear only when a robot
 * is connected). Declaring a tool is not the same as offering it on every turn.
 *
 * The drawing's parameterized operations (Offset path, Simplify, Distribute, Export) are one tool
 * each, `draw_<id>`, made from the operations that declare them (`./operations.ts`,
 * docs/operations-and-tools.md § draw). The tools below are the drawing's other verbs; `as const`
 * gives their literal types, and `@commandagi/apps-registry` types the array at the composition
 * site. `action` travels with each tool for the same reason its schema does: a verb's permission is
 * part of what the verb IS, and a parallel map keyed by name is a thing that drifts.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { DRAW_AGENT, DRAW_OPERATIONS } from "./operations.js";

const DRAWING_TOOLS = [
  {
    name: "draw_list_nodes",
    action: "view",
    description:
      "List a drawing's (.draw.tsx) structure headless: pages and every drawable node (id/type/name/position) feeding each page's composite — the 2D op-graph you edit with draw_add_node / draw_update_node / draw_remove_node. Read-only, no service required.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .draw.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "draw_add_node",
    action: "configure",
    description:
      "Add a drawable node to a drawing (.draw.tsx) (the same 2D op-graph the browser Draw editor orgs — each node is a layer wired into the page's composite). `node` is a shape spec: {type:'rect', x, y, w, h, rx?, fill?, stroke?}, {type:'ellipse', cx, cy, rx, ry, fill?, stroke?}, {type:'text', x, y, text, fontSize?, fontFamily?, align?, w?, fill?}, {type:'line', points:[{x,y},…], stroke?}, or {type:'connector', from, to, label?, routing?, startCap?, endCap?} where an endpoint is {nodeId, anchor?} or {point:{x,y}}. `fill` is a #rrggbb[aa] color or null (no fill); `stroke` is {color, width}; coords are document px. Appends on top of the first (or given) page. Then draw_export to see it. Writes the file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .draw.tsx file" },
        node: {
          type: "object",
          description: "Shape spec (see description): a rect/ellipse/text/line/connector",
        },
        pageId: { type: "string", description: "Target page id (default: first page)" },
        layerId: {
          type: "string",
          description: "Target vector layer id (default: first vector layer)",
        },
      },
      required: ["fileId", "node"],
      additionalProperties: false,
    },
  },
  {
    name: "draw_update_node",
    action: "configure",
    description:
      "Update a drawable node in a drawing's (.draw.tsx) op-graph by id — shallow-merge a `patch` of node params (position x/y or cx/cy, opacity, fill, stroke:{color,width}, name, and type-specific w/h/rx/ry/text/size/family/align/label/routing/startCap/endCap/points). `fill` accepts a #rrggbb color or null. Writes the file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .draw.tsx file" },
        nodeId: { type: "string", description: "Id of the node to update (from draw_list_nodes)" },
        patch: { type: "object", description: "Fields to merge into the node" },
      },
      required: ["fileId", "nodeId", "patch"],
      additionalProperties: false,
    },
  },
  {
    name: "draw_remove_node",
    action: "configure",
    description:
      "Remove a drawable node from a drawing's (.draw.tsx) op-graph by id (unwires it from its composite/group too). Writes the file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .draw.tsx file" },
        nodeId: { type: "string", description: "Id of the node to remove (from draw_list_nodes)" },
      },
      required: ["fileId", "nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "draw_add_page",
    action: "configure",
    description:
      "Append a new blank page to a drawing's (.draw.tsx) op-graph (a fresh terminal composite node, sized to the doc default or the given width/height). Writes the file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .draw.tsx file" },
        name: { type: "string", description: "Page name (default: Page N)" },
        width: { type: "number", description: "Page width in px (default: doc default)" },
        height: { type: "number", description: "Page height in px (default: doc default)" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "draw_sketch_describe",
    action: "view",
    description:
      "Read a drawing's (.draw.tsx) CONSTRAINED SKETCHES headless: for each `sketch` node (or the one named), its placement (the sketch origin in page px, its unit and drawing scale), its points, segments and constraints (angles in degrees), the last solve's status and remaining degrees of freedom, and any structural problems. Use it before draw_sketch_edit to learn entity ids. Read-only, no service required.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .draw.tsx file" },
        nodeId: { type: "string", description: "One sketch node (default: every sketch in the drawing)" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "draw_sketch_edit",
    action: "configure",
    description:
      "Create or edit a CONSTRAINED SKETCH in a drawing (.draw.tsx): precise 2D geometry held by constraints and dimensions (the same sketch model 3D Design uses), solved by the PlaneGCS constraint solver on the draw-eval service. Omit `nodeId` to create a sketch node (placed by `create`: {x, y (page px of the sketch origin), unit: mm|cm|in|pt|px, drawingScale, strokeColor, strokeWidth, fill, name}); pass `nodeId` to edit one (ids from draw_sketch_describe). Sketch coordinates are in the sketch's unit with Y pointing UP. `add` entities: {kind:'point', x, y, fixed?}, {kind:'line', from, to}, {kind:'polyline', points, closed?}, {kind:'rect', x, y, w, h} (four lines held horizontal/vertical), {kind:'circle', center, radius}, {kind:'arc', center, start, end} (counter-clockwise), {kind:'spline', points}; a point operand is an existing id or ref, or [x, y]; any entity may carry a `ref` later items can name (rect and polyline also define `<ref>.p0..` points and `<ref>.l0..` lines) and `construction:true`. `constrain`: {kind, entities, value?, reference?, ref?} with kind coincident | horizontal | vertical | parallel | perpendicular | tangent | equal | pointOnLine | midpoint | pointOnCircle | symmetric | distance | horizontalDistance | verticalDistance | angle | radius | diameter | concentric | collinear | pointLineDistance | arcLength | conicRho | ordinateX | ordinateY (a point, then its datum) | axisAngle (one line, from the x axis) | chamferDistance (the chamfer line, then a line it joins); entities in any order (one line for a distance dimensions its endpoints); lengths in sketch units, ANGLES IN DEGREES; omit value to dimension the current geometry; reference:true is a driven, measured dimension. `set`: [{id, value?, reference?, construction?, fixed?, x?, y?}]. `remove`: ids. An item that does not fit is refused and listed; the rest is applied, solved, and written only if the solve ran. Returns the node id, each ref's id, and the verdict: fullyDefined, dof, and the conflicting and redundant constraint ids. Requires the draw-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .draw.tsx file" },
        nodeId: { type: "string", description: "The sketch node to edit (omit to create one)" },
        pageId: { type: "string", description: "Page for a NEW sketch (default: first page)" },
        create: { type: "object", description: "Placement of a new sketch node (see description)" },
        add: { type: "array", items: { type: "object" }, description: "Entities to add" },
        constrain: { type: "array", items: { type: "object" }, description: "Constraints to add" },
        set: { type: "array", items: { type: "object" }, description: "Values and flags to change" },
        remove: { type: "array", items: { type: "string" }, description: "Entity or constraint ids to delete" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
] as const;

export const TOOLS = [...DRAWING_TOOLS, ...DRAW_OPERATIONS.map((op) => operationAppTool(op, DRAW_AGENT))];

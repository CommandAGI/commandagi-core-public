/**
 * THE DECK EDITOR'S OPERATIONS AND TOOLS, declared once (docs/operations-and-tools.md).
 *
 * An operation takes its options type from `./deck-operations.ts` (its schema is generated from it,
 * `deck-operations.schemas.json`). The op panel's form, the palette entry, the agent tool (`deck_<id>`, tools.ts) and
 * the Worker's handler all read the declaration. `run` is the same function in the editor and in the Worker; only the
 * context differs: the editor gives its deck, its undo history and its download, the Worker the deck it loaded and
 * its reply.
 *
 * The tools are the stage's modes (select, text, the shapes, line, image): a click places an element of its default
 * size, a drag draws its box. They have no options, so they show no options strip.
 *
 * Pure: no React.
 */
import { defineOperation, defineTool, operationMessages, rootSchema, type AgentSurface, type JsonSchema, type MessageTreeLike, type Operation, type Params, type SchemaDocument } from "@commandagi/appkit-ui/operations/define";
import schemas from "./deck-operations.schemas.json";
import { insertImage, type DeckExportFormat, type DeckExportOptions, type DeckFile, type DeckInsertImageOptions } from "./deck-operations";
import type { DeckGraph } from "./types";
import en from "../messages/en/editors.decks.json";

const OPTIONS = schemas as unknown as SchemaDocument;
const ROOT = "editors.decks";

/** What a deck operation needs from where it runs: the editor's deck and history, or the Worker's loaded deck. */
export interface DeckOperationContext {
  /** The deck now. */
  graph(): DeckGraph;
  /** Change the deck as one step (the editor's undo history; the Worker writes it back into the code). */
  edit(label: string, change: (graph: DeckGraph) => DeckGraph): void;
  /** The element owner slide `n` (from 1) stands for: that slide's id; the editor in master view gives the master. */
  owner(slide: number): string | null;
  /** The file of the deck in a format, and what the format could not carry (the same run in the editor and the Worker). */
  exportFile(format: DeckExportFormat): Promise<DeckFile>;
  /** Hand a made file over (every part of it, for one file per slide): the editor downloads it, the Worker returns it. */
  deliver(file: DeckFile): Promise<Record<string, unknown>> | Record<string, unknown>;
  /** The slide shown, from 1 (the panel opens on it). */
  slide?: number;
  /** The box the image tool drew or clicked, in slide units (the panel opens with it). */
  placement?: { x: number; y: number; width: number; height: number } | null;
  /** Select what an operation made. */
  select?(ids: string[]): void;
  /** False: the deck is not editable here. */
  canEdit?: boolean;
}

export type DeckOperation = Operation<Params, DeckOperationContext, unknown>;

const group = (g: "file" | "tools") => `${ROOT}.editor.groups.${g}`;

function op<P extends object>(o: Omit<Operation<P, DeckOperationContext, unknown>, "label">): DeckOperation {
  return defineOperation({ ...o, label: `${ROOT}.operations.${o.id}.label` }) as unknown as DeckOperation;
}

export const DECK_OPERATIONS: readonly DeckOperation[] = [
  op<DeckExportOptions>({
    id: "export",
    icon: "Download",
    group: group("file"),
    readOnly: true,
    params: rootSchema(OPTIONS, "DeckExportOptions"),
    run: async (p, ctx) => ctx.deliver(await ctx.exportFile(p.format)),
  }),
  op<DeckInsertImageOptions>({
    id: "insertImage",
    icon: "Image",
    group: group("tools"),
    params: rootSchema(OPTIONS, "DeckInsertImageOptions"),
    when: (ctx) => ctx.canEdit !== false,
    defaults: (ctx) => ({ ...(ctx.slide ? { slide: ctx.slide } : {}), ...(ctx.placement ?? {}) }),
    run: (p, ctx) => {
      const owner = ctx.owner(p.slide);
      if (!owner) throw new Error(`The deck has no slide ${p.slide}.`);
      let elementId = "";
      ctx.edit("Insert image", (graph) => {
        const out = insertImage(graph, owner, p);
        elementId = out.elementId;
        return out.graph;
      });
      ctx.select?.([elementId]);
      return { elementId };
    },
  }),
];

export const deckOperation = (id: string): DeckOperation | undefined => DECK_OPERATIONS.find((o) => o.id === id);

/** How an agent runs a deck operation: `deck_<id> { fileId, …its options }`. */
export const DECKS_AGENT: AgentSurface = {
  prefix: "deck",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: {
    properties: { fileId: { type: "string", description: "Drive id of the .deck.tsx file" } },
    required: ["fileId"],
  },
  note: "Runs on the server over the deck its code declares. An export returns { base64, format, bytes, slides, degradations } and writes nothing; every loss of the format is named in degradations. An insert writes the element into the code.",
};

const tool = (id: string, shortcut?: string) =>
  defineTool({ app: "decks", id, label: `${ROOT}.tools.${id}.label`, ...(shortcut ? { shortcut } : {}), options: { type: "object", properties: {} } });

/** The stage's modes. `id` is the stage's own tool name (SlideStage `StageTool`). */
export const DECK_TOOLS = [tool("select", "V"), tool("text", "T"), tool("rect", "R"), tool("ellipse", "O"), tool("triangle"), tool("line", "L"), tool("image", "I")];

/** What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations). */
export const DECLARED = { operations: DECK_OPERATIONS, tools: DECK_TOOLS, agent: DECKS_AGENT };

/**
 * The Image section of the inspector of a picture on a slide: Insert image's fields that the picture keeps (its source,
 * how it fills its box, its alt text), with that operation's names, bounds and chooser. Its box is the Transform
 * section's; its slide is where it is.
 */
export function imageInspector(): { schema: JsonSchema; labels: { root: string; prefix: string } } {
  const operation = DECK_OPERATIONS.find((o) => o.id === "insertImage")!;
  const keep = ["src", "fit", "alt"];
  const properties = Object.fromEntries(Object.entries(operation.params.properties ?? {}).filter(([k]) => keep.includes(k)));
  return {
    schema: { ...operation.params, properties, required: (operation.params.required ?? []).filter((k) => keep.includes(k)) },
    labels: operationMessages(operation),
  };
}

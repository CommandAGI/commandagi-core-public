/**
 * THE DOCS EDITOR'S OPERATIONS, declared once (docs/operations-and-tools.md § docs).
 *
 * Link, Insert image and Find and replace are the page's parameterized operations. What each takes is a type in
 * `document.ts`, the module that performs it (`LinkOptions` and `linkText`, `InsertImageOptions` and
 * `insertImageBlock`, `FindReplaceOptions` and `replaceAll`); the JSON Schemas are generated from those types
 * (`operations.schemas.json`, scripts/workbench/schemas.mjs). The op panel's form, the palette entry, the agent tool
 * (`doc_link`, `doc_insert_image`, `doc_find_replace`; tools.ts) and the Worker's handler all read these declarations.
 *
 * The format bar's marks, styles, alignment and lists take no parameters: they stay one-click commands. Export
 * (PDF, HTML, Markdown) has no parameters in the editor either.
 *
 * Pure: no React.
 */
import { defineOperation, rootSchema, type AgentSurface, type MessageTreeLike, type Operation, type SchemaDocument } from "@commandagi/appkit-ui/operations/define";
import schemas from "./operations.schemas.json";
import { countMatches, insertImageBlock, linkText, replaceAll, type FindReplaceOptions, type InsertImageOptions, type LinkOptions } from "./document";
import type { DocDocument } from "./types";
import en from "../messages/en/editors.docs.json";

const ROOT = "editors.docs";
const OPTIONS = schemas as unknown as SchemaDocument;

/** What a docs operation needs from where it runs: the editor's page and its selection, or the Worker's loaded page. */
export interface DocsOperationContext {
  /** The page now. */
  doc(): DocDocument;
  /** Change the page as one edit (the editor's autosave writes it; the Worker writes it back into the code). */
  edit(change: (doc: DocDocument) => DocDocument): void;
  /** The editor: link its selection when it holds exactly `text` (true), else nothing (false). */
  linkSelection?(p: LinkOptions): boolean;
  /** The editor: the block that holds the caret, counted from 1 (a new image goes after it). */
  activeBlock?(): number | undefined;
}

export type DocsOperation = Operation<any, DocsOperationContext, unknown, any>;

const op = <P extends object, R = unknown, Q = unknown>(o: Omit<Operation<P, DocsOperationContext, R, Q>, "label" | "params"> & { params: string }): DocsOperation =>
  defineOperation<P, DocsOperationContext, R, Q>({ ...o, label: `${ROOT}.operations.${o.id}.label`, params: rootSchema(OPTIONS, o.params) }) as DocsOperation;

export const DOCS_OPERATIONS: readonly DocsOperation[] = [
  op<LinkOptions, void>({
    id: "link",
    icon: "Link",
    group: `${ROOT}.editor.groups.format`,
    params: "LinkOptions",
    run: (p, ctx) => {
      if (ctx.linkSelection?.(p)) return;
      // Checked before the edit: a refusal reaches the panel, and the editor's page is not touched.
      linkText(ctx.doc(), p);
      ctx.edit((doc) => linkText(doc, p));
    },
  }),
  op<InsertImageOptions, void>({
    id: "insertImage",
    icon: "Image",
    group: `${ROOT}.editor.groups.insert`,
    params: "InsertImageOptions",
    defaults: (ctx) => {
      const after = ctx.activeBlock?.();
      return after === undefined ? {} : { after };
    },
    run: (p, ctx) => {
      insertImageBlock(ctx.doc(), p);
      ctx.edit((doc) => insertImageBlock(doc, p));
    },
  }),
  op<FindReplaceOptions, { replaced: number }, { matches: number }>({
    id: "findReplace",
    icon: "Find",
    group: `${ROOT}.editor.groups.edit`,
    params: "FindReplaceOptions",
    // The person replaces, reads the count, and replaces the next word.
    keepOpen: true,
    preview: (p, ctx) => ({ matches: countMatches(ctx.doc(), p) }),
    run: (p, ctx) => {
      const { replaced } = replaceAll(ctx.doc(), p);
      ctx.edit((doc) => replaceAll(doc, p).doc);
      return { replaced };
    },
  }),
];

export const docsOperation = (id: string): DocsOperation | undefined => DOCS_OPERATIONS.find((o) => o.id === id);

/** How an agent runs a docs operation: `doc_<id> { fileId, …its params }`. */
export const DOCS_AGENT: AgentSurface = {
  prefix: "doc",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: {
    properties: { fileId: { type: "string", description: "Drive id of the page in code (.page.tsx)" } },
    required: ["fileId"],
  },
  note: "Writes the change into the page's code.",
};

/** What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations). */
export const DECLARED = { operations: DOCS_OPERATIONS, tools: [], agent: DOCS_AGENT };

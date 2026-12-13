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
 * Its verbs: flatten a page (`.page.tsx`) through the same render-model core this package exports, and each operation
 * of the editor, made from its declaration (`./operations.ts`, docs/operations-and-tools.md).
 *
 * These are surfaced to the model only when a file of the matching kind is in the agent's context
 * (gated in the worker via `editorKindsForContext`, exactly as robot tools appear only when a robot
 * is connected). Declaring a tool is not the same as offering it on every turn.
 *
 * `@commandagi/apps-registry` types the array at the composition site. `action` travels with each
 * tool for the same reason its schema does: a verb's permission is part of what the verb IS, and a
 * parallel map keyed by name is a thing that drifts.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { DOCS_AGENT, DOCS_OPERATIONS } from "./operations";

const EXPORT_TOOLS = [
  {
    name: "doc_export",
    action: "view",
    description:
      "Export a page in code (.page.tsx) to a PDF or DOCX file via the HEADLESS docs-eval service. The PDF is the editor's own: the same print layout (PrintSheets) and the same composer as the editor's Export, so its page breaks and text positions equal a person's, with the fonts embedded as subsets. DOCX is a real editable Word document. Returns { fileBase64, format, mime, bytes }. Read-only. Requires the docs-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .page.tsx file" },
        format: {
          type: "string",
          enum: ["pdf", "docx"],
          description: "Output format (default pdf)",
        },
        pageSize: {
          type: "string",
          enum: ["letter", "a4"],
          description: "Page size (default: the page's own paper, else letter)",
        },
        title: {
          type: "string",
          description: "Override the document title in the file's information (defaults to the doc's own title)",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
] as const;

export const TOOLS = [...EXPORT_TOOLS, ...DOCS_OPERATIONS.map((op) => operationAppTool(op, DOCS_AGENT))];

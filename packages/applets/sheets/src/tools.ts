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
 * The spreadsheet's headless verbs — recalculation and import — evaluated by the same engine this
 * package exports; then one `sheet_<id>` per workbook operation (sort, pivot table, export), made from
 * the operations that declare them (`./operations.ts`, docs/operations-and-tools.md).
 *
 * These are surfaced to the model only when a file of the matching kind is in the agent's context
 * (gated in the worker via `editorKindsForContext`, exactly as robot tools appear only when a robot
 * is connected). Declaring a tool is not the same as offering it on every turn.
 *
 * `as const` gives the literal types of the verbs below, and `@commandagi/apps-registry` types the
 * array at the composition site. `action` travels with each tool for the same reason its schema
 * does: a verb's permission is part of what the verb IS, and a parallel map keyed by name is a
 * thing that drifts.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { SHEETS_AGENT, SHEETS_OPERATIONS } from "./operations";

const WORKBOOK_TOOLS = [
  {
    name: "sheet_recalc",
    action: "view",
    description:
      "Recompute every formula cell of a workbook in code (.sheet.tsx) HEADLESS via the sheets-eval service — the SAME first-party formula engine (@commandagi/app-sheets) the browser Sheet editor runs, so values match the app exactly. Returns per-sheet resolved values + Excel error codes (non-destructive: formulas stay intact). Read-only. Requires the sheets-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .sheet.tsx file" },
        now: {
          type: "string",
          description: "Optional ISO date to make TODAY()/NOW() deterministic",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "sheet_import",
    action: "configure",
    description:
      "Import an .xlsx (Excel) file into a NEW workbook in code (.sheet.tsx) HEADLESS via the sheets-eval service (exceljs): formulas, values, number formats, and basic styles are preserved. Writes the resulting .sheet.tsx to Drive and returns the new file. Requires the sheets-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the source .xlsx file" },
        name: {
          type: "string",
          description: "Name for the new .sheet.tsx file (default: derived from the source)",
        },
        path: { type: "string", description: "Optional Drive folder path for the new file" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
] as const;

/** The workbook's verbs, then one `sheet_<id>` per operation. */
export const TOOLS = [...WORKBOOK_TOOLS, ...SHEETS_OPERATIONS.map((op) => operationAppTool(op, SHEETS_AGENT))];

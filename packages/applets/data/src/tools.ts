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
 * One verb: SQL over named sources, run headless by the data-eval service against the same DuckDB
 * dialect the editor uses.
 *
 * These are surfaced to the model only when a file of the matching kind is in the agent's context
 * (gated in the worker via `editorKindsForContext`, exactly as robot tools appear only when a robot
 * is connected). Declaring a tool is not the same as offering it on every turn.
 *
 * No imports on purpose — `as const` gives the literal types, and `@commandagi/apps-registry` types
 * the array at the composition site. That is what keeps this a zero-dependency module, exactly like
 * the app declaration beside it. `action` travels with each tool for the same reason its schema
 * does: a verb's permission is part of what the verb IS, and a parallel map keyed by name is a
 * thing that drifts.
 */
export const TOOLS = [
  {
    name: "data_query",
    action: "view",
    description:
      "Run a SQL query (DuckDB dialect) over data sources HEADLESS via the data-eval service. `sources` names the tables the SQL selects FROM — each is one of: a Drive data file by id {name, format, fileId} (resolved to bytes server-side — the easy way to query a saved .csv/.parquet/… file), a data file inline {name, format, bytesBase64}, or inline rows {name, columns, rows}. `format` is csv|parquet|json|ndjson|arrow. Returns typed columns + capped rows. Read-only. Requires the data-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "SQL to run (DuckDB dialect)" },
        sources: {
          type: "array",
          description: "Named sources the SQL can select FROM",
          items: { type: "object" },
        },
        maxRows: { type: "number", description: "Row cap (default/max 10000)" },
      },
      required: ["sql"],
      additionalProperties: false,
    },
  },
] as const;

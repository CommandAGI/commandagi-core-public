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
 * The address book's four verbs — ADMIN-ONLY at the worker (a non-admin caller gets a forbidden
 * error), which is a property of the I/O half and not of the declaration. Like calendar beside it,
 * this package was a pure declaration until it had an agent surface to declare.
 *
 * No imports on purpose — `as const` gives the literal types, and `@commandagi/apps-registry` types
 * the array at the composition site. That is what keeps this a zero-dependency module, exactly like
 * the app declaration beside it. `action` travels with each tool for the same reason its schema
 * does: a verb's permission is part of what the verb IS, and a parallel map keyed by name is a
 * thing that drifts.
 */
export const TOOLS = [
  {
    name: "contacts_list",
    action: "configure",
    description:
      "List contacts from YOUR address book (a per-user contact list, auto-filled from email + manually edited). ADMIN-ONLY — non-admin callers get a forbidden error. Search with `q` or filter by `source`.",
    inputSchema: {
      type: "object",
      properties: {
        q: {
          type: "string",
          description: "Case-insensitive search over email / name / organization",
        },
        source: {
          type: "string",
          enum: ["inbound", "outbound", "manual", "agent"],
          description: "Filter by how the contact was captured",
        },
        limit: { type: "number", description: "Max results (default 200, max 500)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "contacts_get",
    action: "configure",
    description: "Fetch one contact by id. ADMIN-ONLY.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "contacts_save",
    action: "configure",
    description:
      "Create or update a contact in YOUR address book. ADMIN-ONLY. Keyed by email — saving an existing email edits it in place (no duplicate).",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string", description: "The contact's email — the dedupe key" },
        name: { type: "string" },
        organization: { type: "string" },
        phone: { type: "string" },
        notes: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["email"],
      additionalProperties: false,
    },
  },
  {
    name: "contacts_delete",
    action: "configure",
    description: "Delete a contact by id. ADMIN-ONLY.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
] as const;

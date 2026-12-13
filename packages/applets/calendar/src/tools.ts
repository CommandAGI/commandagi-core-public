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
 * A thin declaration-only applet gaining a real agent interface — which is the point of the
 * mechanism, not an exception to it. The calendar's verbs are CalDAV-backed and the worker holds
 * the I/O; what the app owns is WHICH verbs exist and what they take.
 *
 * No imports on purpose — `as const` gives the literal types, and `@commandagi/apps-registry` types
 * the array at the composition site. That is what keeps this a zero-dependency module, exactly like
 * the app declaration beside it. `action` travels with each tool for the same reason its schema
 * does: a verb's permission is part of what the verb IS, and a parallel map keyed by name is a
 * thing that drifts.
 */
export const TOOLS = [
  {
    name: "calendar_list_calendars",
    action: "configure",
    description: "List your calendars and calendars shared with you.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "calendar_list_events",
    action: "configure",
    description: "List accessible calendar events in an optional time range (epoch ms).",
    inputSchema: {
      type: "object",
      properties: {
        start: { type: "number" },
        end: { type: "number" },
        calendarId: { type: "string" },
        limit: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "calendar_get_event",
    action: "configure",
    description: "Fetch one accessible calendar event by id.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "calendar_save_event",
    action: "configure",
    description:
      "Create (omit id) or update (with id) an event in a writable calendar. Times are epoch ms.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        calendarId: { type: "string" },
        title: { type: "string" },
        start: { type: "number" },
        end: { type: "number" },
        allDay: { type: "boolean" },
        location: { type: "string" },
        description: { type: "string" },
        rrule: { type: "string" },
        status: { type: "string", enum: ["confirmed", "tentative", "cancelled"] },
        url: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "calendar_delete_event",
    action: "configure",
    description: "Delete an event from a calendar you own or can edit.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "calendar_import_ics",
    action: "configure",
    description: "Import events from raw ICS text into a writable calendar.",
    inputSchema: {
      type: "object",
      properties: {
        ics: { type: "string" },
        calendarId: { type: "string" },
        name: { type: "string" },
      },
      required: ["ics"],
      additionalProperties: false,
    },
  },
] as const;

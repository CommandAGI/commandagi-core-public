/**
 * THE WORLDVIEW APP'S OWN AGENT INTERFACE — the live world, as feeds rather than as a picture.
 *
 * Same shape as `AppToolDef` in @commandagi/core, zero imports, `as const`. The declaration is the
 * applet's; the I/O half lives in `deployments/platform/cloudflare/api-worker/src/routes/mcp.ts`.
 *
 * `/app/worldview` renders a map by assembling OBSERVATIONS from open sources — USGS, NASA FIRMS,
 * adsb.lol, NOAA's METARs, and the platform's own economic layer. The browser draws it; the server
 * serves the feeds. So the agent surface is the feeds, not a rendering: a model asking "what is
 * happening at this place right now" wants the observations and their licences, and a PNG would be
 * the one form of that answer it cannot reason over.
 *
 * Every observation carries its own licence, because a public projection is a redistribution and that
 * is the case where attribution matters most. Pass them on.
 */
export const TOOLS = [
  {
    name: "world_layers",
    action: "view",
    description:
      "Which layers the worldview can serve, what each one observes, who publishes it, its licence, how often it may refresh, and whether it needs an account or a credential the platform holds. Read this before `world_view`: asking for a layer that is not listed is a refusal, not an empty result, and the difference is whether you spelled it wrong.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "world_view",
    action: "view",
    description:
      "The live feeds for a geographic view: pass a CENTRE (lat/lon, WGS84 degrees) and a zoom, plus the layers you want, and get back each source's current observations with its licence. `trails: true` also returns recorded history per observation — it costs a listing plus a read per segment, so it is asked for rather than assumed, and a view that did not ask says trails-off, never `this aircraft never moved`. Sources are shared and rate-limited per interval, so asking more often than a source's own cadence returns the same tail rather than a fresher one. `accountPresent: false` in the reply is why an economic layer can be empty: it is ACCOUNT REQUIRED, not `there are no asks anywhere`.",
    inputSchema: {
      type: "object",
      properties: {
        lat: { type: "number", description: "Centre latitude, WGS84 degrees" },
        lon: { type: "number", description: "Centre longitude, WGS84 degrees" },
        zoom: { type: "number", description: "0 = the whole globe; higher is closer" },
        layers: {
          type: "array",
          items: { type: "string" },
          description: "Layer ids from `world_layers`. Omit for the default set.",
        },
        trails: { type: "boolean", description: "Also return recorded history per observation" },
      },
      additionalProperties: false,
    },
  },
] as const;

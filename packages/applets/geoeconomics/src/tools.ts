/**
 * THE APP'S OWN AGENT INTERFACE — the tools this app offers an agent, owned by the app.
 *
 * Same shape as `AppToolDef` in @commandagi/core (what a third-party `app.json` declares), so a
 * first-party applet and a published app register their agent surface identically.
 *
 * The project's operations, one tool each (`geo_<id>`), are made from the operations that declare them
 * (`./operations.ts`, docs/operations-and-tools.md § geoeconomics): they write a scenario, a run, an imported dataset
 * or a model's fit as files in the project's folder, which the person's studio shows on its next read. The api Worker
 * performs them with the same functions the studio runs (`./project-operations.ts`).
 *
 * `geo_list_entities` is written here: it reads the built-in world (countries and named points), not a project, so it
 * is no operation of the editor and takes no project.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { GEO_AGENT, GEO_OPERATIONS } from "./operations";

export const TOOLS = [
  {
    name: "geo_list_entities",
    action: "view",
    description:
      "List the places a scenario's event can target: countries (ISO alpha-2 and name) and named points (ports, chokepoints, facilities, mines). " +
      "Read-only; use it to get the exact ids for geo_create_scenario's event targets.",
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["all", "country", "port", "chokepoint", "facility", "mine"], description: "The kind of place (default all)" } },
      required: [],
      additionalProperties: false,
    },
  } as const,
  ...GEO_OPERATIONS.map((op) => operationAppTool(op, GEO_AGENT)),
];

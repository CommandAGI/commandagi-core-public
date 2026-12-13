/**
 * **Geo template experiments** (docs/product/EXPERIMENT_STUDIOS.md → templates).
 *
 * Geo's trials are FILES — a scenario lives in the project folder — so a geo template seeds files rather
 * than building a document. It writes through the same adapter and schemas user content uses, which is
 * the applet's own rule: a demo is not fake frontend state, it is real files you can open and edit.
 *
 * Two packs, and the difference between them is the point:
 *
 *  - **Shock panel** — four *different* shocks against one baseline. Good for seeing the machinery.
 *  - **Chokepoint severity** — the *same* shock at four magnitudes. This is the actual experiment shape:
 *    one variable, four trials, and a cohort you can read a dose-response off. It is also the thing the
 *    old impact-overlay toggle could not show, because it displayed one scenario at a time.
 *
 * Both build on `seedDemoProject` for the substrate (datasets, layers, models), because a scenario with
 * no model to run is a file, not an experiment.
 */
import type { StudioTemplate } from "@commandagi/primitives";
import {
  makeGeoFile,
  serializeGeoFile,
  type DataForKey,
  type GeoFileTypeKey,
} from "@commandagi/app-geoeconomics/schemas";
import { seedDemoProject, type DemoProjectTranslations } from "./demo";
import { geoFileName } from "@commandagi/app-geoeconomics/code-files";
import type { GeoeconomicsHostAdapter } from "./host";

/** Translations for geo template generation. */
export interface GeoTemplateTranslations extends DemoProjectTranslations {
  /** Severity pack note template with {percent} placeholder */
  severityPackNote: string;
}

/**
 * The magnitudes the severity pack sweeps — share of transiting supply removed.
 *
 * `key` is the scenario FOLDER name and, through it, the trial's name in the grid, so a second
 * display label here would be a copy of the trial name that nothing reads and nothing keeps in step.
 */
const SEVERITIES = [
  { key: "30pct", magnitude: 0.3 },
  { key: "50pct", magnitude: 0.5 },
  { key: "70pct", magnitude: 0.7 },
  { key: "90pct", magnitude: 0.9 },
] as const;

let seq = 0;

async function put<K extends GeoFileTypeKey>(
  host: GeoeconomicsHostAdapter,
  key: K,
  path: string,
  data: DataForKey<K>,
  now: string,
  extra?: { role?: string },
): Promise<void> {
  const file = makeGeoFile(key, geoFileName(path), `tpl_${key}_${++seq}`, data, now);
  if (extra?.role) file.metadata = { role: extra.role };
  await host.writeFile(path, serializeGeoFile(file));
}

/**
 * The chokepoint-severity pack: one event, four magnitudes, everything else held constant. Each scenario
 * gets its own folder because that folder name IS the trial's name in the grid.
 */
async function seedSeverityPack(
  host: GeoeconomicsHostAdapter,
  root: string,
  now: string,
  translations: GeoTemplateTranslations,
): Promise<void> {
  const R = root ? `${root}/` : "";
  const severityNoteTemplate = translations.severityPackNote;

  for (const level of SEVERITIES) {
    const dir = `${R}scenarios/hormuz-${level.key}`;
    const percent = Math.round(level.magnitude * 100);
    const notes = severityNoteTemplate.replace("{percent}", percent.toString());

    await put(
      host,
      "event",
      `${dir}/shocks/closure.shock.tsx`,
      {
        eventType: "route-disruption",
        targets: ["cp-hormuz"],
        start: "2028-03",
        durationMonths: 6,
        magnitude: level.magnitude,
        probability: 0.4,
        implementationLagMonths: 1,
        enabled: true,
        affectedVariables: ["oil-supply", "oil-price"],
        transmissionChannels: ["shipping", "insurance premia"],
        notes,
      },
      now,
    );
    await put(
      host,
      "scenario",
      `${dir}/hormuz-${level.key}.scenario.tsx`,
      {
        baselineDate: "2028-03",
        timeHorizon: { start: "2028-03", end: "2030-03" },
        parentScenario: null,
        events: ["./shocks/closure.shock.tsx"],
        models: [`${R}models/commodity-shock.geomodel.tsx`],
        parameterSets: [`${R}model-presets/severe-disruption.geoparams.tsx`],
        tags: ["energy", "shipping", "chokepoint", "dose-response"],
      },
      now,
    );
  }
  await host.writeFile(
    `${R}scenarios/README.md`,
    "# Chokepoint severity\n\nFour trials that differ in ONE variable: the share of transiting supply the closure removes " +
      "(30 / 50 / 70 / 90 %). Everything else — the model, the horizon, the rerouting assumptions — is held constant, so the " +
      "spread across the cohort is a dose-response and not a mixture of causes.\n\nRun each trial and open Compare.\n",
  );
}

export type GeoTemplateId = "geo-shock-panel" | "geo-chokepoint-severity";

/**
 * Registry entries. `trials` is empty because a geo trial is a file the seeder writes — the grid derives
 * the cohort from the project folder, so declaring trials here would be a second, drifting copy of them.
 */
export const GEO_TEMPLATES: StudioTemplate[] = [
  {
    id: "geo-shock-panel" as const,
    studio: "geo" as const,
    seed: "geo-project" as const,
    trials: [],
  },
  {
    id: "geo-chokepoint-severity" as const,
    studio: "geo" as const,
    seed: "geo-project" as const,
    trials: [],
  },
];

/** Write a template's files into the open project's folder. */
export async function seedGeoTemplate(
  host: GeoeconomicsHostAdapter,
  root: string,
  id: GeoTemplateId,
  translations: GeoTemplateTranslations,
  now = new Date().toISOString(),
): Promise<void> {
  // Both packs need the substrate: datasets to draw, layers to render them, models to run against.
  await seedDemoProject(host, root, now, translations);
  if (id === "geo-chokepoint-severity") await seedSeverityPack(host, root, now, translations);
}

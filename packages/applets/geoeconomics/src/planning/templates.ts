// THE PLANNING QUESTIONS OF THE SEGMENTS, AS TEMPLATES: which model answers each, the shock it writes, and the data
// it needs. A template is no file and no second ontology: `planWhatIf` (project-operations.ts) writes an ordinary
// scenario of the project from it (its `.scenario.tsx`, its `.shock.tsx`, the model's `.geomodel.tsx`), imports the
// data it lacks, runs it, and reads the run as a comparison (`compare.ts`). docs/matrix/planning.md lists them.
//
// Pure.

import type { EventType } from "../schemas";

export type PlanningTemplateId = "chokepoint-closure" | "site-catchment" | "plant-outage" | "hazard-exposure" | "infrastructure-link";

/** The data a template needs, each the import that brings it (project-operations.ts `importPlanningData`). */
export type PlanningData = "chokepoint-transits" | "population-centers" | "power-plants";

export interface PlanningTemplate {
  id: PlanningTemplateId;
  /** Who asks it. */
  segment: "logistics" | "retail and real estate" | "energy" | "insurance" | "government";
  /** The question, in words. */
  question: string;
  runtime: string;
  eventType: EventType;
  /** What a target is: a built-in chokepoint's id, or a place (an RFC 5870 `geo:` URI). */
  targets: string;
  /** What the magnitude means here, and its usual value. */
  magnitude: { means: string; usual: number };
  durationMonths: number;
  /** The radius a `geo:` target stands for when its URI has no `u=`, in metres. */
  radiusM?: number;
  needs: readonly PlanningData[];
  /** The model's file names the role each dataset plays. */
  example: { targets: string[]; magnitude: number };
}

export const PLANNING_TEMPLATES: readonly PlanningTemplate[] = [
  {
    id: "chokepoint-closure",
    segment: "logistics",
    question: "A strait or a canal closes: which voyages go round, how much longer, at what cost, and what is stranded?",
    runtime: "chokepoint-reroute",
    eventType: "route-disruption",
    targets: "a chokepoint: cp-suez, cp-babelmandeb, cp-hormuz, cp-malacca, cp-panama, cp-bosphorus or cp-taiwan",
    magnitude: { means: "the share of its daily transits that stop passing it (1 closes it)", usual: 1 },
    durationMonths: 3,
    needs: ["chokepoint-transits"],
    example: { targets: ["cp-suez"], magnitude: 1 },
  },
  {
    id: "site-catchment",
    segment: "retail and real estate",
    question: "A store, a warehouse or a clinic opens here: how many people live in its catchment, and what may they spend there?",
    runtime: "site-catchment",
    eventType: "capacity-expansion",
    targets: "the site, a geo: URI; its u= is the catchment's radius in metres",
    magnitude: { means: "the site's draw against a typical one of its kind (1 is typical)", usual: 1 },
    durationMonths: 0,
    radiusM: 10000,
    needs: ["population-centers"],
    example: { targets: ["geo:30.2672,-97.7431;u=8000"], magnitude: 1 },
  },
  {
    id: "plant-outage",
    segment: "energy",
    question: "A power plant here is lost: how much capacity and energy go, what share of its country's fleet, and what does it cost to replace?",
    runtime: "plant-outage",
    eventType: "production-shock",
    targets: "the plant's place, a geo: URI; every plant within its u= (else 2 km) is lost",
    magnitude: { means: "the share of the plants' capacity lost (1 is all of it)", usual: 1 },
    durationMonths: 6,
    radiusM: 2000,
    needs: ["power-plants"],
    example: { targets: ["geo:33.3881,-112.8617;u=3000"], magnitude: 1 },
  },
  {
    id: "hazard-exposure",
    segment: "insurance",
    question: "A flood, a storm or a quake strikes here: how many people and how much generating capacity are in its footprint, and how many may it harm?",
    runtime: "hazard-exposure",
    eventType: "natural-disaster",
    targets: "the footprint's centre, a geo: URI; its u= is the footprint's radius in metres",
    magnitude: { means: "the hazard's severity, 0 to 1", usual: 0.6 },
    durationMonths: 1,
    radiusM: 25000,
    needs: ["population-centers", "power-plants"],
    example: { targets: ["geo:29.7604,-95.3698;u=30000"], magnitude: 0.6 },
  },
  {
    id: "infrastructure-link",
    segment: "government",
    question: "A road or a rail line is built between two places: how many people does it serve, and how much time does it save them?",
    runtime: "infrastructure-access",
    eventType: "infrastructure",
    targets: "the link's two ends, two geo: URIs",
    magnitude: { means: "the link's speed in km/h (100 a road, 160 a fast rail line)", usual: 160 },
    durationMonths: 0,
    needs: ["population-centers"],
    example: { targets: ["geo:30.2672,-97.7431", "geo:29.4241,-98.4936"], magnitude: 160 },
  },
];

export function planningTemplate(id: string): PlanningTemplate | undefined {
  return PLANNING_TEMPLATES.find((t) => t.id === id);
}

/** The role each kind of data plays in the project's datasets (`metadata.role`), as its import writes it. */
export const PLANNING_DATA_ROLES: Readonly<Record<PlanningData, readonly string[]>> = {
  "chokepoint-transits": ["portwatch-transits", "portwatch-capacity"],
  "population-centers": ["census-population-centers"],
  "power-plants": ["gppd-power-plants"],
};

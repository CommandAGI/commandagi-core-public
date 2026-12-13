// Planning: a what-if at a place against its baseline (docs/matrix/planning.md). What the other packages import.
export { comparisonMarkdown, comparisonOf, formatNumber, QUANTITY_WORDS, quantityWords, type Comparison, type ComparisonRow, type ComparisonSource } from "./compare";
export { CENPOP_TRACTS_URL, GPPD_CSV_URL, portwatchQueryUrl, type PlanningGet } from "./ingest";
export { LANES, pathNm, PORTWATCH_CHOKEPOINT, type Lane } from "./lanes";
export { geoUri, parseGeoUri, type GeoUri } from "./places";
export { PLANNING_MODELS } from "./runtimes";
export { PLANNING_TEMPLATES, planningTemplate, type PlanningTemplate, type PlanningTemplateId } from "./templates";

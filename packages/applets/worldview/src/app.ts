// THE APP'S OWN DECLARATION — this app's row in the platform catalog, owned by the app.
//
// No imports on purpose: `as const` gives the literal types `AppDef` needs, and core types the object
// at the composition site. That is what keeps this a ZERO-dependency declaration and core → app-* a
// clean DAG rather than a cycle. The ENGINE beside it does have a dependency (`@commandagi/geo-core`),
// which is exactly the split `REPO_LAYOUT.md` asks for.
/** worldview — the live geospatial situational surface. See docs/architecture/platform/GEO_PARITY.md §2. */
export const APP = {
  id: "worldview",
  icon: "globe",
  href: "/app/worldview",
  gate: { kind: "always" },
  category: "environments",
} as const;

// app-trading — the trade_* agent tools, and nothing else.
//
// The trading web page (`/app/trading`) and its catalog row were removed: its job is the workbench's
// market view. What remains is the tools declaration (`./tools`): orders at a venue from a market file
// of the account's files, under a standing market grant, recorded first — registered through
// `@commandagi/apps-registry`'s `APP_TOOLS`; the I/O half is
// deployments/platform/cloudflare/api-worker/src/routes/mcp/trading.ts (→ routes/venue-orders.ts).
export { TOOLS } from "./tools";

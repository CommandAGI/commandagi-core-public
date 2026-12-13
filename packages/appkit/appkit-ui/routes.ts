/**
 * The web app's href builders (`@/lib/appRoutes`), for old commandagi pages that now mount in workbench panes.
 *
 * The copied pages keep spelling their links the way they did — `appNode("draw", id)`, `appHome("graph")` —
 * and the workbench decides what an href means: a node href (`/app/<app>/<path…>`) opens that project file in a
 * pane, an app home opens the app, anything else is reported (never silently dropped). The routing itself is
 * the host's (`host.navigate`, set by packages/appkit/workbench/react/host.jsx); these builders are only the
 * vocabulary, copied from the web app so an href means the same thing on both sides.
 *
 * In the workbench a node id IS the file's project path, so `appNode(app, path)` round-trips through
 * {@link routeOf}.
 */

const MACHINE_SEGMENT = "machine";

/** Split a node id into URL path segments (`:` left readable). The reserved `machine` segment is refused. */
export function encodeNodeSegments(id: string): string[] {
  const segments = id.split("/").map((seg) => encodeURIComponent(seg).replace(/%3A/gi, ":"));
  if (segments[0] === MACHINE_SEGMENT) {
    throw new Error(
      `Node id ${JSON.stringify(id)} would occupy the reserved machine segment "${MACHINE_SEGMENT}".`,
    );
  }
  return segments;
}

/** Rejoin catch-all route segments into the node id they address. The dual of {@link encodeNodeSegments}. */
export function decodeNodeSegments(segments: readonly string[]): string {
  return segments.map((seg) => decodeURIComponent(seg)).join("/");
}

/** An app's home — the splash/launcher surface. Never a document. */
export function appHome(appId: string): string {
  return `/app/${appId}`;
}

/** One node open in one app. This is the shareable form. */
export function appNode(appId: string, nodeId: string): string {
  return `${appHome(appId)}/${encodeNodeSegments(nodeId).join("/")}`;
}

/** One RECORD open in an app that addresses records rather than nodes (`/app/evals/<slug>`). */
export function appEntity(appId: string, id: string): string {
  return `${appHome(appId)}/${encodeURIComponent(id)}`;
}

/** What an in-app href means in the workbench (pure). */
export type WorkbenchRoute =
  | { kind: "file"; app: string; path: string }
  | { kind: "app"; app: string }
  | { kind: "machine"; app: string; id: string };

/** Parses `/app/<app>[/<node…>]` (query and hash ignored); null for anything else (external, `/login`, …). */
export function routeOf(href: string): WorkbenchRoute | null {
  const clean = String(href).split(/[?#]/)[0] ?? "";
  const m = /^\/app\/([a-z0-9][a-z0-9-]*)(?:\/(.*))?$/.exec(clean);
  if (!m) return null;
  const app = m[1]!;
  const rest = (m[2] ?? "").replace(/\/+$/, "");
  if (!rest) return { kind: "app", app };
  const segments = rest.split("/");
  if (segments[0] === MACHINE_SEGMENT && segments[1]) return { kind: "machine", app, id: decodeURIComponent(segments[1]) };
  return { kind: "file", app, path: decodeNodeSegments(segments) };
}

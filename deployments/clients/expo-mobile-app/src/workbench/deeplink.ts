/**
 * Links the operating system hands the phone app (`commandagi://run/abc`, `commandagi://open/app/marketplace`, a
 * tapped notification's link, an https link the site claims as a universal link / App Link): what expo-router does
 * with them. expo-router would match the URL's path against the app's own screens and show "unmatched route" for a
 * workbench route, so `app/+native-intent.ts` rewrites the system path first (redirectSystemPath):
 *
 *   - the phone's own native screens (`commandagi://jobs`, `commandagi://settings`, …) stay what they are;
 *   - a sign-in callback (`commandagi://oauth…`) is left alone: the auth session takes it before the router matters;
 *   - any other link that names a workbench route becomes the home screen with `to=<route>`, which the home screen
 *     loads as the WebView's `?open=` on a cold start and injects as `commandagi:open` while it runs
 *     (app/index.tsx, bridge.ts openLinkUrl / openLinkScript) — the shell opens the app showing that page in a pane;
 *   - an https link on one of the app's own hosts (`https://commandagi.com/?open=run/abc`, what a universal link
 *     hands over) is the workbench's address, so it names a page exactly as `commandagi://` does; a path of the site
 *     itself (a marketing, docs or legal page) opens the home screen and nothing else;
 *   - anything else (another host, another scheme, a malformed path) lands on the home screen and opens nothing.
 *
 * The page is read by the workbench's own openTarget (packages/appkit/workbench/page-links.js), so the phone, the desktop
 * app and the browser agree on what a link means. Pure.
 */
import { openTarget } from "../../../../../packages/appkit/workbench/page-links.js";

/** The screens under app/ that are the phone's own (app/_layout.tsx); the first path segment names one. */
export const NATIVE_SCREENS: readonly string[] = ["available", "captures", "fumbl", "jobs", "nearby-hardware", "rent", "robot", "settings", "worker-onboarding"];

/** The hosts the app claims https links on: iOS universal links and Android App Links, from the site's association
 *  files (sites/commandagi.site.json appLinks → /.well-known/*, sites/build/build.mjs). A link on any other host is a
 *  web page, not a page of this app. */
export const APP_LINK_HOSTS: readonly string[] = ["commandagi.com", "www.commandagi.com", "app.commandagi.com"];

/** An https link: its host and its path with the query, no hash (`https://commandagi.com/?open=x` → host, "/?open=x"). */
const HTTPS_LINK = /^https?:\/\/([^/?#]+)([^#]*)/i;

/** expo-router's system path (a full `commandagi://…` URL, an https link the app claims, or a path) → the path it
 *  should open. */
export function systemPathToHome(path: string): string {
  const s = String(path ?? "").trim();
  const link = HTTPS_LINK.exec(s);
  if (link) {
    if (!APP_LINK_HOSTS.includes(link[1].toLowerCase().replace(/:\d+$/, ""))) return "/";
    // The workbench's address carries the page in `?open=`, which the shell's openTarget reads; any other path of the
    // site (a marketing, docs or legal page) stays a web page and opens nothing.
    const route = /^\/(?:[?#]|$)/.test(link[2]) ? openTarget(link[2]) : null;
    return route ? `/?to=${encodeURIComponent(route)}` : "/";
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^commandagi:\/\//i.test(s)) return "/"; // another scheme (javascript:, file:, …)
  const withoutScheme = s.replace(/^commandagi:\/\//i, "");
  const first = /^\/*([^/?#]*)/.exec(withoutScheme)?.[1]?.toLowerCase() ?? "";
  if (!first) return "/";
  if (first === "oauth") return s;
  if (NATIVE_SCREENS.includes(first)) return `/${withoutScheme.replace(/^\/+/, "")}`;
  const route = openTarget(/^commandagi:\/\//i.test(s) ? s : `/${withoutScheme.replace(/^\/+/, "")}`);
  return route ? `/?to=${encodeURIComponent(route)}` : "/";
}

// Where Cloud Architect sends you when it hands off to another surface. Both destinations are spelled
// through the app URL vocabulary (`@/lib/appRoutes`) rather than by hand — docs/product/APP_URLS.md §7
// makes that a checked invariant, and it is the reason a route rename can never rot a link from here.

import { appHome } from "@commandagi/appkit-ui/routes";

/** Deep-link the canonical Connections surface to one provider's connection sheet. */
export function cloudProviderConnectionHref(providerId: string): string {
  return `${appHome("integrations")}?i=${encodeURIComponent(providerId)}`;
}

/**
 * Start a real agent thread with the current architecture already supplied as its intent.
 *
 * The two strings arrive as arguments rather than living here. This is a pure URL helper with no
 * viewer to resolve, and taking a translator as a parameter would make both keys invisible to
 * `check-catalog-freshness` (reported as orphans) — the trap `routes/_i18n.ts` documents. The
 * caller has the translator; it passes the words.
 */
export function architectureReviewHref(
  addresses: string[],
  copy: { intent: (resources: string) => string; noResources: string },
): string {
  const resources = addresses.length ? addresses.join(", ") : copy.noResources;
  return `${appHome("new")}?intent=${encodeURIComponent(copy.intent(resources))}`;
}

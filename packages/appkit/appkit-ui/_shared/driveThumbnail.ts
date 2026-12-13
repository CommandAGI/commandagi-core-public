import { previewTheme } from "../../../domain/world/previews.js";

/** The viewer's theme: the shell sets it as `<html data-theme>` (dark when unset). */
const viewerTheme = () => previewTheme(typeof document === "undefined" ? null : document.documentElement.dataset.theme);

/**
 * A stored-picture URL (`…/drive/:id/thumbnail`) for the viewer's theme (docs/suggestions.md § the hosted renderer):
 * the Drive stores one picture per theme.
 */
export function inViewerTheme(thumbnailUrl: string): string {
  const [path, query = ""] = thumbnailUrl.split("?");
  const params = new URLSearchParams(query);
  params.set("theme", viewerTheme());
  return `${path}?${params}`;
}

/** A Drive file's stored picture in the viewer's theme; `query` adds cache-busting parameters. */
export const driveThumbnailUrl = (fileId: string, query: Record<string, string | number> = {}): string =>
  inViewerTheme(
    `/platform/v1/app/drive/${encodeURIComponent(fileId)}/thumbnail?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`,
  );

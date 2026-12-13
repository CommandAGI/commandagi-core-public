/**
 * The native padding around the full-screen WebView. The web shell pads itself with env(safe-area-inset-*)
 * (`packages/appkit/workbench/style.css` `.shell`), so the native view pads only what the WebView does not
 * report:
 * - iOS and Android before 15: the WebView reports nothing at the top, so the native view reserves the
 *   status bar; the page handles the bottom.
 * - Android 15+ (API 35, an app targeting 35+ is edge-to-edge): the WebView reports the camera cutout as
 *   the top inset but not the gesture bar, so the native view pads the bottom only. Padding the top as well
 *   left a second status-bar-high band (moto g, Android 16, 2026-10-12).
 */
export function webviewPadding(
  os: string,
  version: string | number,
  insets: { top: number; bottom: number },
  chromeless: boolean,
): { top: number; bottom: number } {
  if (os === "android" && Number(version) >= 35) return { top: 0, bottom: insets.bottom };
  return { top: chromeless ? 0 : insets.top, bottom: 0 };
}

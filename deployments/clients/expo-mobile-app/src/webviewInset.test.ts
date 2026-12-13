import { webviewPadding } from "./webviewInset";

// Seen on a moto g (Android 16, build 21, targetSdk 36): a dark band one status bar tall above the tab
// bar, and the editor's status line under the gesture handle. The edge-to-edge WebView reports the
// camera cutout as env(safe-area-inset-top) but reports no bottom inset.
test("Android 15 and later: the WebView reports the top, the native view pads the bottom", () => {
  expect(webviewPadding("android", 35, { top: 70, bottom: 42 }, false)).toEqual({ top: 0, bottom: 42 });
  expect(webviewPadding("android", 36, { top: 70, bottom: 42 }, false)).toEqual({ top: 0, bottom: 42 });
});

test("older Android and iOS: the native view reserves the status bar; the page pads its own bottom", () => {
  expect(webviewPadding("android", 34, { top: 48, bottom: 0 }, false)).toEqual({ top: 48, bottom: 0 });
  expect(webviewPadding("ios", "17.4", { top: 59, bottom: 34 }, false)).toEqual({ top: 59, bottom: 0 });
});

test("cinema hides the status bar everywhere", () => {
  expect(webviewPadding("android", 34, { top: 48, bottom: 0 }, true).top).toBe(0);
  expect(webviewPadding("ios", "17.4", { top: 59, bottom: 34 }, true).top).toBe(0);
});

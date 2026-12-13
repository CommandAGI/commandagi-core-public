// A tiny, dependency-free helper split out of GridView.tsx on purpose: `mobile.test.ts` unit-tests it
// under a bare `node --import tsx --test` process, and GridView.tsx now imports `SelectionPalette` from
// the `@commandagi/appkit-ui` BARREL (the selection-palette wiring) — the same barrel
// `packages/appkit/appkit-ui/i18n.ts`'s own header comment warns pulls in a `.module.css` import nothing in
// this repo has proven safe under that runner (`ERR_UNKNOWN_FILE_EXTENSION ".css"`). Keeping this
// function in its own file with no React/DOM/appkit-ui imports means `mobile.test.ts` never walks that
// import graph at all, regardless of what GridView.tsx pulls in for its own (browser-bundled) purposes.

/** A selected cell opens on a deliberate second touch/pen tap, but never after a scroll gesture. */
export function shouldBeginTouchEdit(
  pointerType: string,
  isFocus: boolean,
  deltaX: number,
  deltaY: number,
): boolean {
  return pointerType !== "mouse" && isFocus && Math.hypot(deltaX, deltaY) <= 8;
}

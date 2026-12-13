// Bridge so the ModeBanner ✓ commits all in-progress surface paint (which lives in PaintMode's local
// scene) into the document in one write — avoiding a full OCC rebuild on every brush stroke.

let commit: (() => void) | null = null;
let clear: (() => void) | null = null;

export function setPaintCommit(fn: (() => void) | null): void {
  commit = fn;
}

export function runPaintCommit(): void {
  commit?.();
}

// Same bridge for "Clear paint", so the control can live in the tool row's options bar (PaintOptions) while the
// paint canvas that owns the live ops lives in PaintMode.
export function setPaintClear(fn: (() => void) | null): void {
  clear = fn;
}

export function runPaintClear(): void {
  clear?.();
}

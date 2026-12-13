// Bridge so the ModeBanner ✓ (in App.tsx) can commit the in-progress sculpt — whose mesh lives inside
// SculptMode — and then exit to the Object workspace. SculptMode registers a commit fn on mount.

let commit: (() => void) | null = null;

export function setSculptCommit(fn: (() => void) | null): void {
  commit = fn;
}

export function runSculptCommit(): void {
  commit?.();
}

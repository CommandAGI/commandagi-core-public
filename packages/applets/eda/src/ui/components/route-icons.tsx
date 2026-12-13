import type { RouteAngle } from "../render/pcb-render";

// The track-angle glyphs, drawn in lucide's grid and stroke so they sit in the ribbon beside its icons: each is the
// path a track takes from a pad at the lower left to the cursor at the upper right.
const PATHS: Record<RouteAngle, string> = {
  "90": "M4 19h15V6",
  "45": "M4 19h7l8-8V6",
  free: "M4 19 19 6",
  arc: "M4 19h7a8 8 0 0 0 8-8V6",
};

export function TrackAngleIcon({ angle, size = 15 }: { angle: RouteAngle; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[angle]} />
      <circle cx="4" cy="19" r="1.5" fill="currentColor" />
    </svg>
  );
}

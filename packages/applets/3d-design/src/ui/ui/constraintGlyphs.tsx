// The sketch ribbon's constraint glyphs: the drafting symbols a CAD user knows (⊥, ∥, =, a dimension's arrows), 16 px
// line drawings in the house style, so the constraints group is glyphs with their names in the tooltip
// (docs/regions.md § toolbars are icons). Presentation only.
import type { ReactNode } from "react";
import type { ConstraintKind } from "@commandagi/3d-core/sketch/types";

const svg = (body: ReactNode) => (
  <svg viewBox="0 0 16 16" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {body}
  </svg>
);
const dot = (cx: number, cy: number, r = 1.4) => <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />;

export const CONSTRAINT_GLYPHS: Partial<Record<ConstraintKind, ReactNode>> = {
  coincident: svg(
    <>
      <circle cx="8" cy="8" r="4" />
      {dot(8, 8)}
    </>,
  ),
  horizontal: svg(<path d="M2.5 8h11M2.5 6v4M13.5 6v4" />),
  vertical: svg(<path d="M8 2.5v11M6 2.5h4M6 13.5h4" />),
  parallel: svg(<path d="M3.5 12.5 8.5 3.5M7.5 12.5l5-9" />),
  perpendicular: svg(<path d="M2.5 13h11M8 13V3" />),
  tangent: svg(
    <>
      <circle cx="8" cy="9.5" r="4" />
      <path d="M2 5.5h12" />
    </>,
  ),
  equal: svg(<path d="M3.5 6h9M3.5 10h9" />),
  midpoint: svg(
    <>
      <path d="M2 11h12" />
      <path d="M6.2 8.5 8 5l1.8 3.5z" fill="currentColor" />
    </>,
  ),
  pointOnLine: svg(
    <>
      <path d="M2.5 12.5 13.5 3.5" />
      {dot(8, 8, 1.8)}
    </>,
  ),
  pointOnCircle: svg(
    <>
      <circle cx="8" cy="8.5" r="5" />
      {dot(8, 3.5, 1.8)}
    </>,
  ),
  symmetric: svg(
    <>
      <path d="M8 2v12" strokeDasharray="1.6 1.6" />
      {dot(4, 8, 1.6)}
      {dot(12, 8, 1.6)}
    </>,
  ),
  distance: svg(<path d="M3 12.5 12.5 3M2 10l3 3M10 2l3 3M4.5 11l-.3-2.2M4.5 11l2.2.3M11 4.5l.3 2.2M11 4.5l-2.2-.3" />),
  horizontalDistance: svg(<path d="M2.5 4.5v7M13.5 4.5v7M3 8h10M3 8l2-1.5M3 8l2 1.5M13 8l-2-1.5M13 8l-2 1.5" />),
  verticalDistance: svg(<path d="M4.5 2.5h7M4.5 13.5h7M8 3v10M8 3 6.5 5M8 3l1.5 2M8 13l-1.5-2M8 13l1.5-2" />),
  angle: svg(<path d="M2.5 13h11M2.5 13 11 4.5M8 13a5.5 5.5 0 0 0-1.6-3.9" />),
  radius: svg(
    <>
      <circle cx="7" cy="9" r="5" />
      {dot(7, 9, 1)}
      <path d="M7 9 13.5 2.5M13.5 2.5l-.4 2.4M13.5 2.5l-2.4.4" />
    </>,
  ),
  diameter: svg(
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M3.5 12.5 12.5 3.5" />
    </>,
  ),
  concentric: svg(
    <>
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="2.5" />
    </>,
  ),
  collinear: svg(<path d="M1.5 8h5M9.5 8h5" />),
  pointLineDistance: svg(
    <>
      <path d="M2 13.5h12M8 4.5v8M8 12.5l-1.5-2M8 12.5l1.5-2M8 4.5 6.5 6.5M8 4.5l1.5 2" />
      {dot(8, 3, 1)}
    </>,
  ),
  conicRho: svg(<path d="M2 13Q8 1 14 13M8 13V7" />),
  arcLength: svg(<path d="M2.5 12a6.5 6.5 0 0 1 11 0M3 7.5 1.5 5M13 7.5 14.5 5" />),
};

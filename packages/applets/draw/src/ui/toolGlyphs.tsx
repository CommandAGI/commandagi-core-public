// The tool rail's icons: 16 px line drawings in the house style (1.5 stroke, round joins), one per tool, so each
// tool reads as what it does (a hollow arrow for direct selection, a nib for the pen). Presentation only.
import type { ReactNode } from "react";
import type { ToolId } from "./modes.js";

const svg = (body: ReactNode) => (
  <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {body}
  </svg>
);

export const TOOL_GLYPHS: Record<ToolId, ReactNode> = {
  select: svg(<path d="M3.5 2.5 12 8.6l-3.9.6 2.2 4.1-1.5.8-2.2-4.1L3.5 12.5z" fill="currentColor" />),
  direct: svg(<path d="M3.5 2.5 12 8.6l-3.9.6 2.2 4.1-1.5.8-2.2-4.1L3.5 12.5z" />),
  lasso: svg(
    <>
      <ellipse cx="8.5" cy="6" rx="5.5" ry="3.5" strokeDasharray="0" />
      <path d="M4.6 8.6c-.9 1-.7 2.3.4 2.7 1.2.4 1.8 1.4 1.3 2.7" />
    </>,
  ),
  rect: svg(<rect x="2.5" y="3.5" width="11" height="9" rx="0.5" />),
  ellipse: svg(<ellipse cx="8" cy="8" rx="5.5" ry="5.5" />),
  polygon: svg(<path d="M8 2.3 13.2 5.3v5.4L8 13.7 2.8 10.7V5.3z" />),
  star: svg(<path d="m8 2.2 1.75 3.6 3.95.55-2.85 2.8.68 3.95L8 11.2l-3.53 1.9.68-3.95L2.3 6.35l3.95-.55z" />),
  line: svg(<path d="M3 13 13 3" />),
  connector: svg(
    <>
      <rect x="1.8" y="9.8" width="4.4" height="4.4" rx="0.6" />
      <rect x="9.8" y="1.8" width="4.4" height="4.4" rx="0.6" />
      <path d="M6.2 12h2.8V4h.8" />
    </>,
  ),
  pen: svg(
    <>
      <path d="M8 13.8 4.2 9.6 6.6 3.3 8 2.2l1.4 1.1 2.4 6.3z" />
      <path d="M8 2.2v5.2" />
      <circle cx="8" cy="8.6" r="1.1" />
    </>,
  ),
  addAnchor: svg(
    <>
      <path d="M6.5 13.8 3.4 10.4l2-5.2L6.5 4.3l1.1.9 2 5.2z" />
      <path d="M11 2v5M8.5 4.5h5" />
    </>,
  ),
  deleteAnchor: svg(
    <>
      <path d="M6.5 13.8 3.4 10.4l2-5.2L6.5 4.3l1.1.9 2 5.2z" />
      <path d="M8.5 4.5h5" />
    </>,
  ),
  anchorPoint: svg(
    <>
      <path d="M2.5 11.5 8 4l5.5 7.5" />
      <rect x="6.6" y="2.6" width="2.8" height="2.8" />
      <path d="M3.5 4h9" strokeDasharray="1.2 1.4" />
    </>,
  ),
  paintbrush: svg(
    <>
      <path d="M13.6 2.4c-2.4 1.2-5.2 3.9-6.6 5.9l1.6 1.6c2-1.4 4.7-4.2 5.9-6.6z" />
      <path d="M6.2 9.1c-1.6 0-2.6 1.2-2.6 2.6 0 .9-.5 1.5-1.2 1.8 2.6.8 5.2-.3 5.4-2.8z" />
    </>,
  ),
  scissors: svg(
    <>
      <circle cx="4" cy="4.5" r="1.8" />
      <circle cx="4" cy="11.5" r="1.8" />
      <path d="M5.6 5.6 13.5 12M5.6 10.4 13.5 4" />
    </>,
  ),
  artboard: svg(
    <>
      <rect x="4" y="4" width="8" height="8" />
      <path d="M4 1.5v2M12 1.5v2M4 12.5v2M12 12.5v2M1.5 4h2M1.5 12h2M12.5 4h2M12.5 12h2" />
    </>,
  ),
  rotateView: svg(
    <>
      <path d="M5.5 9.5V5a1 1 0 0 1 2 0v3m0-3.6V3.4a1 1 0 0 1 2 0v4.4m0-3a1 1 0 0 1 2 0V10a3.5 3.5 0 0 1-3.5 3.5h-.6a3.5 3.5 0 0 1-2.7-1.3L3.3 10.4a1 1 0 0 1 1.5-1.3l.7.6" />
      <path d="M1.8 6A6.5 6.5 0 0 1 6 1.8M1.8 3.4V6h2.6" />
    </>,
  ),
  curvature: svg(
    <>
      <path d="M2.5 12.5C4 5 12 11 13.5 3.5" />
      <circle cx="2.5" cy="12.5" r="1" fill="currentColor" />
      <circle cx="8" cy="8" r="1" fill="currentColor" />
      <circle cx="13.5" cy="3.5" r="1" fill="currentColor" />
    </>,
  ),
  pencil: svg(
    <>
      <path d="m10.8 2.6 2.6 2.6-8 8-3.3.7.7-3.3z" />
      <path d="m9.4 4 2.6 2.6" />
    </>,
  ),
  eraser: svg(
    <>
      <path d="m6.3 13.5-3.6-3.6a1 1 0 0 1 0-1.4L8.6 2.6a1 1 0 0 1 1.4 0l3.4 3.4a1 1 0 0 1 0 1.4L7.3 13.5z" />
      <path d="M5 6.2 9.8 11M6.3 13.5h7.2" />
    </>,
  ),
  sketch: svg(
    <>
      <path d="M2.5 13.5h11M2.5 13.5V2.5" />
      <path d="M2.5 13.5 12 4" />
      <path d="M6.5 13.5a4 4 0 0 0-1.2-2.9" />
    </>,
  ),
  rotate: svg(
    <>
      <path d="M13 8a5 5 0 1 1-1.5-3.6" />
      <path d="M13 2.5v2.4h-2.4" />
    </>,
  ),
  text: svg(<path d="M3 3.5h10M8 3.5v9.5M6 13h4" />),
  sticky: svg(
    <>
      <path d="M2.5 2.5h11v7l-4 4h-7z" />
      <path d="M13.5 9.5h-4v4" />
    </>,
  ),
  hand: svg(
    <path d="M5.5 8.5V3.6a1 1 0 0 1 2 0V7.5m0-4.6V2.4a1 1 0 0 1 2 0v5.1m0-3.8a1 1 0 0 1 2 0v4.8m0-3a1 1 0 0 1 2 0V10a4 4 0 0 1-4 4H8.4a4 4 0 0 1-3-1.4L3 9.9a1 1 0 0 1 1.5-1.3l1 .9" />,
  ),
  zoom: svg(
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m13.5 13.5-3.3-3.3M5 7h4M7 5v4" />
    </>,
  ),
  eyedropper: svg(
    <>
      <path d="m2.5 13.5 1-3 6-6 2 2-6 6z" />
      <path d="M9.2 3.2 10.7 1.7a1.4 1.4 0 0 1 2 0l1.6 1.6a1.4 1.4 0 0 1 0 2l-1.5 1.5z" />
    </>,
  ),
  wire: svg(
    <>
      <circle cx="3" cy="13" r="1.3" />
      <circle cx="13" cy="3" r="1.3" />
      <path d="M4.3 13H8V3h3.7" />
    </>,
  ),
  symbol: svg(
    <>
      <rect x="4.5" y="3.5" width="7" height="9" rx="0.5" />
      <path d="M1.5 6h3M1.5 10h3M11.5 8h3" />
    </>,
  ),
  junction: svg(
    <>
      <path d="M2 8h12M8 8v6" />
      <circle cx="8" cy="8" r="1.8" fill="currentColor" />
    </>,
  ),
  netlabel: svg(
    <>
      <path d="M2.5 5.5h8l3 2.5-3 2.5h-8z" />
    </>,
  ),
};

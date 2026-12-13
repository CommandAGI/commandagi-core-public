import type { SVGProps } from "react";

/**
 * The kit's own line icons: lucide's shapes on a 24-unit grid, 1.5px strokes in currentColor, drawn at 14px by default.
 * Only what the kit's parts draw; an app passes its tools' icons in as nodes (or `@commandagi/ui` `Icons` keys).
 */
type P = SVGProps<SVGSVGElement> & { size?: number };

function I({ size = 14, children, ...p }: P) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
      {...p}
    >
      {children}
    </svg>
  );
}

export const KitIcon = {
  Eye: (p: P) => (
    <I {...p}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </I>
  ),
  EyeOff: (p: P) => (
    <I {...p}>
      <path d="M9.9 4.2A10 10 0 0 1 12 4c6.5 0 10 8 10 8a17 17 0 0 1-2.2 3.2M6.6 6.6C3.6 8.6 2 12 2 12s3.5 8 10 8a9.7 9.7 0 0 0 5.4-1.6M2 2l20 20" />
    </I>
  ),
  Lock: (p: P) => (
    <I {...p}>
      <rect x="4.5" y="11" width="15" height="10" rx="1.5" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </I>
  ),
  ChevronDown: (p: P) => (
    <I {...p}>
      <path d="m6 9 6 6 6-6" />
    </I>
  ),
  ChevronRight: (p: P) => (
    <I {...p}>
      <path d="m9 6 6 6-6 6" />
    </I>
  ),
  ChevronLeft: (p: P) => (
    <I {...p}>
      <path d="m15 6-6 6 6 6" />
    </I>
  ),
  Reset: (p: P) => (
    <I {...p}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </I>
  ),
  Power: (p: P) => (
    <I {...p}>
      <path d="M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0" />
    </I>
  ),
  Search: (p: P) => (
    <I {...p}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </I>
  ),
  Plus: (p: P) => (
    <I {...p}>
      <path d="M5 12h14M12 5v14" />
    </I>
  ),
  Folder: (p: P) => (
    <I {...p}>
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5h9A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5Z" />
    </I>
  ),
  Mask: (p: P) => (
    <I {...p}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="12" cy="12" r="4.5" />
    </I>
  ),
  Trash: (p: P) => (
    <I {...p}>
      <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
    </I>
  ),
  More: (p: P) => (
    <I {...p}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </I>
  ),
  Swap: (p: P) => (
    <I {...p}>
      <path d="M4 9h13l-3-3M20 15H7l3 3" />
    </I>
  ),
  Star: ({ filled, ...p }: P & { filled?: boolean }) => (
    <I {...p} fill={filled ? "currentColor" : "none"}>
      <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2L3 9.6l6.2-.9Z" />
    </I>
  ),
  Flag: (p: P) => (
    <I {...p}>
      <path d="M5 21V4M5 15s1-1 4-1 5 2 8 2 3-1 3-1V4s-1 1-3 1-5-2-8-2-4 1-4 1" />
    </I>
  ),
  X: (p: P) => (
    <I {...p}>
      <path d="M18 6 6 18M6 6l12 12" />
    </I>
  ),
  Code: (p: P) => (
    <I {...p}>
      <path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" />
    </I>
  ),
  Undo: (p: P) => (
    <I {...p}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h11a5 5 0 0 1 0 10h-3" />
    </I>
  ),
  Redo: (p: P) => (
    <I {...p}>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9a5 5 0 0 0 0 10h3" />
    </I>
  ),
  // The selection's quick actions (docs/regions.md § property rows): each one icon, its name the tooltip.
  Duplicate: (p: P) => (
    <I {...p}>
      <rect x="8" y="8" width="13" height="13" rx="1.5" />
      <path d="M16 8V4.5A1.5 1.5 0 0 0 14.5 3h-10A1.5 1.5 0 0 0 3 4.5v10A1.5 1.5 0 0 0 4.5 16H8" />
    </I>
  ),
  Group: (p: P) => (
    <I {...p}>
      <path d="M3 7V4.5A1.5 1.5 0 0 1 4.5 3H7M17 3h2.5A1.5 1.5 0 0 1 21 4.5V7M21 17v2.5a1.5 1.5 0 0 1-1.5 1.5H17M7 21H4.5A1.5 1.5 0 0 1 3 19.5V17" />
      <rect x="7" y="7" width="6" height="6" rx="1" />
      <rect x="11" y="11" width="6" height="6" rx="1" />
    </I>
  ),
  Ungroup: (p: P) => (
    <I {...p}>
      <rect x="3" y="3" width="8" height="8" rx="1" />
      <rect x="13" y="13" width="8" height="8" rx="1" />
    </I>
  ),
  BringToFront: (p: P) => (
    <I {...p}>
      <path d="M10 14H3V3h11v7" />
      <rect x="10" y="10" width="11" height="11" rx="1" fill="currentColor" />
    </I>
  ),
  SendToBack: (p: P) => (
    <I {...p}>
      <path d="M3 10h7v4h4v7H3Z" fill="currentColor" />
      <rect x="10" y="3" width="11" height="11" rx="1" />
    </I>
  ),
  MoveUp: (p: P) => (
    <I {...p}>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </I>
  ),
  MoveDown: (p: P) => (
    <I {...p}>
      <path d="M12 5v14M6 13l6 6 6-6" />
    </I>
  ),
  /** A shape made a path: a curve through its anchor points. */
  ToPath: (p: P) => (
    <I {...p}>
      <path d="M5 18C8 6 16 18 19 6" />
      <rect x="3" y="16" width="4" height="4" rx="0.5" />
      <rect x="17" y="4" width="4" height="4" rx="0.5" />
    </I>
  ),
  /** A path offset: the shape inside a second outline around it. */
  OffsetPath: (p: P) => (
    <I {...p}>
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
      <rect x="3" y="3" width="18" height="18" rx="4" strokeDasharray="2.5 2.5" />
    </I>
  ),
  /** A pattern fill: a square of dots. */
  Pattern: (p: P) => (
    <I {...p}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M8 8h.01M12 8h.01M16 8h.01M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01" strokeWidth={2.5} />
    </I>
  ),
  Link: (p: P) => (
    <I {...p}>
      <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1" />
      <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" />
    </I>
  ),
  /** A linked file taken into the document: an arrow into a box. */
  Embed: (p: P) => (
    <I {...p}>
      <path d="M12 3v11M7.5 9.5 12 14l4.5-4.5" />
      <path d="M4 14v5.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V14" />
    </I>
  ),
  /** Align to a chosen target: a crosshair on a box's edge. */
  AlignTo: (p: P) => (
    <I {...p}>
      <path d="M4 3v18" />
      <rect x="8" y="6" width="12" height="5" rx="1" />
      <rect x="8" y="14" width="7" height="5" rx="1" />
    </I>
  ),
  /** Split at the playhead: a blade through a clip. */
  Split: (p: P) => (
    <I {...p}>
      <rect x="3" y="7" width="18" height="10" rx="1.5" />
      <path d="M12 3v18" strokeDasharray="2 2" />
    </I>
  ),
  /** An adjustment: a circle half filled. */
  Adjust: (p: P) => (
    <I {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" />
    </I>
  ),
  /** A filter: a funnel. */
  Filter: (p: P) => (
    <I {...p}>
      <path d="M3 4h18l-7 8.5V19l-4 2v-8.5Z" />
    </I>
  ),
  Key: (p: P) => (
    <I {...p}>
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="m11 12 9-9M16 7l3 3M14 9l2 2" />
    </I>
  ),
  Check: (p: P) => (
    <I {...p}>
      <path d="m4 12.5 5 5L20 6.5" />
    </I>
  ),
  Fx: (p: P) => (
    <I {...p} strokeWidth={0}>
      <text x="12" y="16.5" textAnchor="middle" fontSize="13" fontStyle="italic" fontFamily="serif" fill="currentColor">
        fx
      </text>
    </I>
  ),
};

import * as React from "react";
import { cn } from "../cn";
import { BRAND_MARKS } from "./brandMarks";

/**
 * House icon set — custom, stroke-based, monochrome (currentColor), 24×24.
 * One consistent line weight so icons read as a family. No emoji anywhere in the UI.
 *
 * Usage: <Icons.Monitor className="h-5 w-5" />, or resolve data-driven icons via
 * <TemplateIcon name={template.icon} /> / <ProviderIcon name="google" />.
 */
export type IconProps = React.SVGProps<SVGSVGElement> & { size?: number };

function Base({ size = 24, className, children, fill = "none", ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill}
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("shrink-0", className)}
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export const Icons = {
  Monitor: (p: IconProps) => (
    <Base {...p}>
      <rect x="2.5" y="3.5" width="19" height="13" rx="2.5" />
      <path d="M8.5 20.5h7M12 16.5v4" />
    </Base>
  ),
  Laptop: (p: IconProps) => (
    <Base {...p}>
      <rect x="4" y="4.5" width="16" height="11" rx="2" />
      <path d="M2 19.5h20l-1.2-2.5H3.2L2 19.5Z" />
    </Base>
  ),
  // Industrial robot arm: base plate + pedestal, shoulder & elbow joints, two arm segments, and an
  // open two-finger gripper. Reads as "robot arm" at a glance, even at 18px.
  Robot: (p: IconProps) => (
    <Base {...p}>
      {/* base plate + pedestal */}
      <path d="M4 21h11" />
      <path d="M7 21v-2h5v2" />
      {/* shoulder joint */}
      <circle cx="9.5" cy="16.8" r="2.1" />
      {/* upper arm: shoulder → elbow */}
      <path d="M10.7 15.1l3.4-5.6" />
      {/* elbow joint */}
      <circle cx="15" cy="8.2" r="1.6" />
      {/* forearm: elbow → wrist */}
      <path d="M16.6 8.4l2.8.6" />
      {/* gripper: two open fingers (a claw opening to the right) */}
      <path d="M19.4 9c1.1-1 2.4-1.2 3.4-.6" />
      <path d="M19.4 9c.3 1.4 1.3 2.2 2.8 2.3" />
    </Base>
  ),
  Camera: (p: IconProps) => (
    <Base {...p}>
      <path d="M3.5 8.5a2 2 0 0 1 2-2h1.4l1.2-2h7.4l1.2 2h1.4a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2v-8Z" />
      <circle cx="12" cy="12.5" r="3.2" />
    </Base>
  ),
  Phone: (p: IconProps) => (
    <Base {...p}>
      <rect x="6.5" y="3" width="11" height="18" rx="2.5" />
      <path d="M10.5 18h3" />
    </Base>
  ),
  Clock: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </Base>
  ),
  Play: (p: IconProps) => (
    <Base {...p} fill="currentColor" stroke="none">
      {/* The triangle's box is centred on the 24 grid; it sat 1 unit right of it, off-centre in a round key. */}
      <path d="M6 4.5 18 12 6 19.5V4.5Z" />
    </Base>
  ),
  Pause: (p: IconProps) => (
    <Base {...p} fill="currentColor" stroke="none">
      <rect x="6" y="4.5" width="4" height="15" rx="1.4" />
      <rect x="14" y="4.5" width="4" height="15" rx="1.4" />
    </Base>
  ),
  Stop: (p: IconProps) => (
    <Base {...p} fill="currentColor" stroke="none">
      <rect x="5.5" y="5.5" width="13" height="13" rx="3" />
    </Base>
  ),
  Message: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H9l-4.5 3.5V17H4A1.5 1.5 0 0 1 2.5 15.5V7A1.5 1.5 0 0 1 4 5.5Z" />
    </Base>
  ),
  Share: (p: IconProps) => (
    <Base {...p}>
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="5.5" r="2.5" />
      <circle cx="18" cy="18.5" r="2.5" />
      <path d="m8.2 10.8 7.6-4M8.2 13.2l7.6 4" />
    </Base>
  ),
  // Node graph — three connected nodes. The graph surface (a `.graph.json`: a knowledge graph defined over
  // ordinary files), so it reads as a graph rather than generic sparkle/decoration.
  Graph: (p: IconProps) => (
    <Base {...p}>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="7" r="2.5" />
      <circle cx="12" cy="17.5" r="2.5" />
      <path d="M8.4 6.3 15.6 6.9M7.2 8 10.8 15.5M16.8 9 13.2 15.5" />
    </Base>
  ),
  Plus: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 5v14M5 12h14" />
    </Base>
  ),
  Minus: (p: IconProps) => (
    <Base {...p}>
      <path d="M5 12h14" />
    </Base>
  ),
  Mic: (p: IconProps) => (
    <Base {...p}>
      <rect x="9" y="2.5" width="6" height="11.5" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </Base>
  ),
  // Muted mic — the Mic glyph with a diagonal slash (floor control: a member's write authority revoked).
  MicOff: (p: IconProps) => (
    <Base {...p}>
      <path d="M9 9V5.5a3 3 0 0 1 6 0V11" />
      <path d="M18.5 11a6.5 6.5 0 0 1-1 3.4M14.7 16.4A6.5 6.5 0 0 1 5.5 11" />
      <path d="M12 17.5V21" />
      <path d="M3.5 3.5l17 17" />
    </Base>
  ),
  Send: (p: IconProps) => (
    <Base {...p}>
      <path d="m4.5 11.5 15-7-7 15-2-5.5-6-2.5Z" />
    </Base>
  ),
  Reply: (p: IconProps) => (
    <Base {...p}>
      <path d="M9 7 4 12l5 5" />
      <path d="M4 12h9a6 6 0 0 1 6 6v1" />
    </Base>
  ),
  ReplyAll: (p: IconProps) => (
    <Base {...p}>
      <path d="M7 7 2 12l5 5" />
      <path d="M12 7 7 12l5 5" />
      <path d="M7 12h8a6 6 0 0 1 6 6v1" />
    </Base>
  ),
  Forward: (p: IconProps) => (
    <Base {...p}>
      <path d="m15 7 5 5-5 5" />
      <path d="M20 12h-9a6 6 0 0 0-6 6v1" />
    </Base>
  ),
  Archive: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="4" rx="1" />
      <path d="M5 8.5V18a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V8.5" />
      <path d="M10 12h4" />
    </Base>
  ),
  Tag: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 4h7l9 9-7 7-9-9V4Z" />
      <circle cx="8" cy="8" r="1.25" />
    </Base>
  ),
  // A classification code (docs/formats.md § classification).
  Hash: (p: IconProps) => (
    <Base {...p}>
      <path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16" />
    </Base>
  ),
  Check: (p: IconProps) => (
    <Base {...p}>
      <path d="m5 12.5 4.5 4.5L19 6.5" />
    </Base>
  ),
  CheckCircle: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </Base>
  ),
  X: (p: IconProps) => (
    <Base {...p}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Base>
  ),
  Info: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5" />
      <path d="M12 8h.01" />
    </Base>
  ),
  FileText: (p: IconProps) => (
    <Base {...p}>
      <path d="M13.5 3.5h-7a1.5 1.5 0 0 0-1.5 1.5v14a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5V9z" />
      <path d="M13.5 3.5V9H19M8.5 13h7M8.5 16.5h7" />
    </Base>
  ),
  Maximize: (p: IconProps) => (
    <Base {...p}>
      <path d="M14.5 3.5h6v6M9.5 20.5h-6v-6M20.5 3.5 14 10M3.5 20.5 10 14" />
    </Base>
  ),
  Minimize: (p: IconProps) => (
    <Base {...p}>
      <path d="M20.5 9.5h-6v-6M3.5 14.5h6v6M14.5 9.5 21 3M9.5 14.5 3 21" />
    </Base>
  ),
  ChevronRight: (p: IconProps) => (
    <Base {...p}>
      <path d="m9 5 7 7-7 7" />
    </Base>
  ),
  ChevronDown: (p: IconProps) => (
    <Base {...p}>
      <path d="m5 9 7 7 7-7" />
    </Base>
  ),
  ChevronLeft: (p: IconProps) => (
    <Base {...p}>
      <path d="m15 5-7 7 7 7" />
    </Base>
  ),
  ArrowRight: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 12h15M13 6l6 6-6 6" />
    </Base>
  ),
  ArrowLeft: (p: IconProps) => (
    <Base {...p}>
      <path d="M20 12H5M11 6l-6 6 6 6" />
    </Base>
  ),
  ArrowUp: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 20V5M6 11l6-6 6 6" />
    </Base>
  ),
  ArrowUpRight: (p: IconProps) => (
    <Base {...p}>
      <path d="M7 17 17 7M8 7h9v9" />
    </Base>
  ),
  Download: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
    </Base>
  ),
  Search: (p: IconProps) => (
    <Base {...p}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </Base>
  ),
  // Visibility. The experiment studios toggle whether a trial draws a view in the grid, and every
  // layer/overlay list in the platform wants the same pair — so it belongs in the house set rather
  // than being approximated per app.
  Eye: (p: IconProps) => (
    <Base {...p}>
      <path d="M1.8 12S5.6 5.5 12 5.5 22.2 12 22.2 12 18.4 18.5 12 18.5 1.8 12 1.8 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </Base>
  ),
  EyeOff: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 6.6C2.6 8.2 1.8 12 1.8 12S5.6 18.5 12 18.5c1.8 0 3.4-.5 4.7-1.2" />
      <path d="M9.3 5.8A9.6 9.6 0 0 1 12 5.5c6.4 0 10.2 6.5 10.2 6.5s-.9 1.6-2.6 3.2" />
      <path d="m3 3 18 18" />
    </Base>
  ),
  Sun: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2.5M12 19v2.5M4.2 4.2l1.8 1.8M18 18l1.8 1.8M2.5 12H5M19 12h2.5M4.2 19.8 6 18M18 6l1.8-1.8" />
    </Base>
  ),
  Moon: (p: IconProps) => (
    <Base {...p}>
      <path d="M20 13.5A8 8 0 1 1 10.5 4a6.5 6.5 0 0 0 9.5 9.5Z" />
    </Base>
  ),
  Spinner: ({ className, ...p }: IconProps) => (
    <Base className={cn("animate-spin", className)} {...p}>
      <path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5" />
    </Base>
  ),
  Rocket: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 3c3 1.5 5 4.5 5 8.5 0 2-.7 3.6-1.5 4.5h-7C7.7 15.1 7 13.5 7 11.5 7 7.5 9 4.5 12 3Z" />
      <circle cx="12" cy="10" r="1.8" />
      <path d="M9 17c-1.5.6-2.5 2-2.5 4 1.8 0 3.2-.8 4-2M15 17c1.5.6 2.5 2 2.5 4-1.8 0-3.2-.8-4-2" />
    </Base>
  ),
  Chart: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 4v16h16" />
      <path d="M8 16v-4M12 16V8M16 16v-6" />
    </Base>
  ),
  Sparkles: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 3.5 13.7 9 19 10.7 13.7 12.4 12 18l-1.7-5.6L5 10.7 10.3 9 12 3.5Z" />
      <path d="M18.5 16.5 19 18l1.5.5L19 19l-.5 1.5L18 19l-1.5-.5L18 18l.5-1.5Z" />
    </Base>
  ),
  Film: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M8 4.5v15M16 4.5v15M3.5 9.5h4.5M3.5 14.5h4.5M16 9.5h4.5M16 14.5h4.5" />
    </Base>
  ),
  // Picture-in-frame: sun dot + mountain ridge — "image / wallpaper".
  Image: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="9" cy="9.5" r="1.4" />
      <path d="M3.5 16.5l4.5-4 3.5 3 3-2.5 6 4.5" />
    </Base>
  ),
  Flame: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 3c.5 3-2 4-2 7a2 2 0 0 1-2-2c-1.5 1.5-2 3.2-2 5a6 6 0 0 0 12 0c0-3.5-2.5-5.5-2.5-8.5-1 .8-1.5 1.5-1.5 2.5C11.5 6.5 12.5 5 12 3Z" />
    </Base>
  ),
  Building: (p: IconProps) => (
    <Base {...p}>
      <path d="M4.5 20.5V6l7-3 7 3v14.5" />
      <path d="M3 20.5h18M9 11h1.5M13.5 11H15M9 15h1.5M13.5 15H15" />
    </Base>
  ),
  Box: (p: IconProps) => (
    <Base {...p}>
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
      <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
    </Base>
  ),
  Folder: (p: IconProps) => (
    <Base {...p}>
      <path d="M3.5 6.5a2 2 0 0 1 2-2h3.5l2 2.5h7.5a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11Z" />
    </Base>
  ),
  // A SOLID folder — the OS-native "big filled folder" face for Drive tiles (Finder-style). A subtle
  // top ridge separates the flap from the body so it reads as a folder, not a rounded square, when large.
  FolderFill: (p: IconProps) => (
    <Base {...p} fill="currentColor" stroke="none">
      <path
        d="M2.75 8.4c0-1.02.68-1.85 1.6-2.06l.28-.04h3.2c.5 0 .98.19 1.35.53l1.5 1.4h9c1.06 0 1.92.79 2.06 1.82l.01.28v6.94c0 1.02-.68 1.85-1.6 2.06l-.47.04H4.82c-1.06 0-1.92-.79-2.06-1.82l-.01-.28V8.4Z"
        opacity="0.55"
      />
      <path d="M2.75 10.9c0-1.13.92-2.05 2.05-2.05h14.4c1.13 0 2.05.92 2.05 2.05v5.3c0 1.13-.92 2.05-2.05 2.05H4.8c-1.13 0-2.05-.92-2.05-2.05v-5.3Z" />
    </Base>
  ),
  // LIKE. Two arcs meeting at a point — the outline is the resting state, the fill is "you liked it",
  // and they trace the SAME silhouette so the toggle reads as one control changing state rather than
  // two icons swapping. `bad` (the semantic red) is the only colour it is ever allowed to wear; every
  // other engagement affordance stays monochrome (docs/product/DESIGN.md).
  Heart: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 20.2 4.7 13.2a4.6 4.6 0 0 1 0-6.6 4.8 4.8 0 0 1 6.7 0l.6.6.6-.6a4.8 4.8 0 0 1 6.7 0 4.6 4.6 0 0 1 0 6.6L12 20.2Z" />
    </Base>
  ),
  HeartFill: (p: IconProps) => (
    <Base {...p} fill="currentColor" stroke="none">
      <path d="M12 20.2 4.7 13.2a4.6 4.6 0 0 1 0-6.6 4.8 4.8 0 0 1 6.7 0l.6.6.6-.6a4.8 4.8 0 0 1 6.7 0 4.6 4.6 0 0 1 0 6.6L12 20.2Z" />
    </Base>
  ),
  // The chosen one of several (the default account of a provider): the outline offers the choice, the fill
  // marks it. One silhouette, like Heart, so the pair reads as one control changing state.
  Star: (p: IconProps) => (
    <Base {...p}>
      <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.9L12 3.5Z" />
    </Base>
  ),
  StarFill: (p: IconProps) => (
    <Base {...p} fill="currentColor">
      <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.9L12 3.5Z" />
    </Base>
  ),
  // A filter funnel: wide mouth, tapering to a stem. Reads as "filter" at 16px.
  Funnel: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 5.5h16l-6 7v5.5l-4 2v-7.5l-6-7Z" />
    </Base>
  ),
  Inbox: (p: IconProps) => (
    <Base {...p}>
      <path d="M3.5 13.5 6 5.5h12l2.5 8v4a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2v-4Z" />
      <path d="M3.5 13.5H8a2 2 0 0 0 8 0h4.5" />
    </Base>
  ),
  Fork: (p: IconProps) => (
    <Base {...p}>
      <circle cx="7" cy="5" r="2.3" />
      <circle cx="17" cy="5" r="2.3" />
      <circle cx="12" cy="19" r="2.3" />
      <path d="M7 7.3v3c0 2 1 3 3 3.5M17 7.3v3c0 2-1 3-3 3.5M12 14v2.7" />
    </Base>
  ),
  Credit: (p: IconProps) => (
    <Base {...p}>
      <path d="m12 3.5 8.5 8.5L12 20.5 3.5 12 12 3.5Z" />
      <path d="M9 12h6M12 9v6" />
    </Base>
  ),
  Hand: (p: IconProps) => (
    <Base {...p}>
      <path d="M8 12V6a1.5 1.5 0 0 1 3 0v5V4.5a1.5 1.5 0 0 1 3 0V11V6.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6 6 6 0 0 1-5-2.7l-2.3-3.4a1.6 1.6 0 0 1 2.5-2L8 13.5Z" />
    </Base>
  ),
  Gamepad: (p: IconProps) => (
    <Base {...p}>
      <path d="M7.5 8.5h9a4.5 4.5 0 0 1 4.5 4.5 3 3 0 0 1-5.4 1.8l-.4-.6H8.7l-.4.6A3 3 0 0 1 3 13a4.5 4.5 0 0 1 4.5-4.5Z" />
      <path d="M7 11v2.5M5.75 12.25h2.5M15.5 11.5h.01M17.5 13.5h.01" />
    </Base>
  ),
  // Sim Studio editor: move (4-way arrows), rotate (arced arrow), scale (corner), select (crosshair),
  // step (skip-forward). Stroke-only, same family weight.
  Move: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 3v18M3 12h18" />
      <path d="M12 3 9.5 5.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5" />
    </Base>
  ),
  Rotate: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 12a8 8 0 1 1 2.3 5.6" />
      <path d="M3.5 20v-4h4" />
    </Base>
  ),
  /** A hollow rectangle — the "draw a box" annotation tool. */
  Square: (p: IconProps) => (
    <Base {...p}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
    </Base>
  ),
  /** A capital "T" — the "add a text label" annotation tool. */
  Type: (p: IconProps) => (
    <Base {...p}>
      <path d="M5 6h14M12 6v13" />
    </Base>
  ),
  /** A curved arrow doubling back — undo the last annotation. */
  Undo: (p: IconProps) => (
    <Base {...p}>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h11a5 5 0 0 1 0 10h-3" />
    </Base>
  ),
  /** Mirror of Undo — redo. */
  Redo: (p: IconProps) => (
    <Base {...p}>
      <path d="M15 14l5-5-5-5" />
      <path d="M20 9H9a5 5 0 0 0 0 10h3" />
    </Base>
  ),
  /** Reload/refresh — a near-closed CIRCLE with one arrowhead. Deliberately distinct from {@link Redo}
   *  (a straight-backed hook that reads as "undo/redo", not "refresh"): the loop must dominate. */
  Refresh: (p: IconProps) => (
    <Base {...p}>
      <path d="M20 12a8 8 0 1 1-2.34-5.66" />
      <path d="M20.5 3.5V9H15" />
    </Base>
  ),
  /** Recurrence / repeat — two opposing arrows in a rounded loop (subscriptions, repeating schedules). */
  Repeat: (p: IconProps) => (
    <Base {...p}>
      <path d="m17 3 3.5 3.5L17 10" />
      <path d="M3.5 11.5v-1a4 4 0 0 1 4-4h13" />
      <path d="m7 21-3.5-3.5L7 14" />
      <path d="M20.5 12.5v1a4 4 0 0 1-4 4h-13" />
    </Base>
  ),
  Scale: (p: IconProps) => (
    <Base {...p}>
      <path d="M5 19V9a4 4 0 0 1 4-4h10" />
      <path d="M15 5l4-1M19 5l1-4M5 19l-1 4M5 19l4-1" />
      <rect x="13" y="13" width="6" height="6" rx="1" />
    </Base>
  ),
  Crosshair: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="12" r="7.5" />
      <path d="M12 1.5v5M12 17.5v5M1.5 12h5M17.5 12h5" />
    </Base>
  ),
  StepForward: (p: IconProps) => (
    <Base {...p}>
      <path d="M6 5l9 7-9 7V5Z" />
      <path d="M18 5v14" />
    </Base>
  ),
  // A real cog (toothed ring + hub) — never reads as a sun/theme toggle.
  Settings: (p: IconProps) => (
    <Base {...p}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </Base>
  ),
  Home: (p: IconProps) => (
    <Base {...p}>
      <path d="m3.5 11 8.5-7 8.5 7" />
      <path d="M5.5 9.5v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-9" />
      <path d="M10 20v-5h4v5" />
    </Base>
  ),
  Compass: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m15.5 8.5-2 5-5 2 2-5 5-2Z" />
    </Base>
  ),
  User: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </Base>
  ),
  Users: (p: IconProps) => (
    <Base {...p}>
      <circle cx="9.5" cy="8.5" r="3.25" />
      <path d="M3 20a6.5 6.5 0 0 1 13 0" />
      <path d="M15.5 5.25a3.25 3.25 0 0 1 0 6.5" />
      <path d="M17.5 14.2a6.5 6.5 0 0 1 3.5 5.8" />
    </Base>
  ),
  /**
   * A WHOLE human body, head to feet — not the head-and-shoulders bust `User` draws. `User` means "an
   * account holder" (Contacts uses it for exactly that); `Body` means the anatomy, which is what the
   * Human Body laboratory is about: it generates a body-surface mesh and runs thermoregulation across
   * its limbs, so a portrait crop was the wrong subject.
   *
   * Two figures, female and male, because the generator takes gender as a CONTINUOUS 0..1 parameter —
   * a glyph committing to one sex would misdescribe the app. This is real anatomical artwork rather
   * than the pictogram that sits behind every other icon here, and it earns the exception by being the
   * subject itself; a body is what the app makes.
   *
   * Source: "Human icons created by Magnific - Flaticon" (https://www.flaticon.com/free-icons/human),
   * used under the Flaticon free licence, which requires that visible credit — it lives on
   * /legal/attributions (`deployments/platform/cloudflare/web-app-worker/src/lib/legal.ts`). Traced to this 24-grid and simplified from
   * ~22KB of autotraced beziers to a ~1KB polygon; at icon sizes the segments are invisible. The
   * hairline stroke is not an outline — it fattens the mass just enough that the limbs survive 16px,
   * where realistic proportions otherwise go spindly.
   */
  Body: (p: IconProps) => (
    <Base {...p}>
      <path
        d="M16.57 0.96 17.1 2.26 16.73 3.7 19.05 5.41 19.17 7.73 19.54 9.07 19.59 12.39 19.31 13.21 18.42 13.63 18.91 11.26 17.96 7.8 17.81 7.53 17.71 8.11 18.18 13.6 17.72 16.04 17.84 18.1 17.59 20.27 17.75 21.16 18.78 22.63 18.57 22.98 17.94 23.2 16.56 21.49 16.72 19.91 16.34 18.07 16.44 16.4 16.0 12.62 15.36 16.65 14.99 22.42 14.68 22.97 13.66 22.64 13.58 22.12 14.2 20.14 13.84 13.82 14.23 8.27 14.08 7.75 13.13 11.36 13.7 13.58 12.92 13.27 12.53 12.62 12.55 9.27 13.04 5.36 15.17 3.71 14.8 2.28 15.04 2.2 15.28 1.13 15.81 0.8 16.55 0.95ZM7.76 1.97 8.31 2.62 8.64 4.23 8.66 4.62 7.97 4.76 8.05 5.02 9.33 5.64 9.58 6.05 10.33 12.35 10.1 12.93 9.41 13.42 8.94 16.22 8.96 20.84 9.68 22.76 8.89 23.04 8.18 21.9 7.99 17.01 7.46 12.62 6.82 18.33 6.49 22.7 6.3 23.06 5.44 22.87 5.9 20.66 5.85 16.23 5.37 12.17 6.05 9.13 5.86 8.32 4.98 11.21 5.3 13.4 4.56 12.91 4.41 11.92 5.16 7.69 5.2 5.86 6.71 4.99 6.77 4.76 5.89 4.68 6.54 2.29 7.03 1.95 7.76 1.96ZM8.86 8.19 8.72 9.36 9.25 11.23 9.41 13.23 9.81 12.71 9.72 12.51 9.48 12.99 9.78 11.39 8.87 8.19Z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="0.25"
        strokeLinejoin="round"
      />
    </Base>
  ),
  Menu: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Base>
  ),
  Copy: (p: IconProps) => (
    <Base {...p}>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M5.5 15.5A2 2 0 0 1 4.5 13.7V5.5a2 2 0 0 1 2-2h8.2a2 2 0 0 1 1.8 1" />
    </Base>
  ),
  Terminal: (p: IconProps) => (
    <Base {...p}>
      <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
      <path d="m6.5 9.5 3 2.5-3 2.5M12.5 15h4.5" />
    </Base>
  ),
  Pencil: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 20h4L18.5 9.5a2 2 0 0 0 0-2.8l-1.2-1.2a2 2 0 0 0-2.8 0L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </Base>
  ),
  // A paint brush — distinct from Pencil's fine point (a thin wedge) by ending in a wide, rounded
  // bristle tip with its own paint-drop accent, rather than sharing Pencil's glyph the way app-paint
  // did at first (both apps used "pencil"; this is the fix).
  Brush: (p: IconProps) => (
    <Base {...p}>
      <path d="M20 4 10 14" />
      <path d="M10 14c-1.8 0-3.4 1-4.2 2.6L4 20l3.4-1.8C9 17.4 10 15.8 10 14Z" />
      <circle cx="5.4" cy="19.6" r="0.9" fill="currentColor" stroke="none" />
    </Base>
  ),
  Bluetooth: (p: IconProps) => (
    <Base {...p}>
      <path d="M7 7.5 17 16l-5 4V4l5 4L7 16.5" />
    </Base>
  ),
  Usb: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="19" r="1.6" />
      <path d="M12 17.4V5" />
      <path d="m8.5 8.5 3.5-4 3.5 4" fill="currentColor" />
      <path d="M12 13.5 8 11v-1.5M12 11.5l3.5-2.2V7.8" />
      <circle cx="8" cy="9.2" r="0.4" fill="currentColor" />
      <rect x="14.3" y="7" width="2.4" height="2.4" rx="0.4" fill="currentColor" />
    </Base>
  ),
  // Two interlocking chain links — the universal "connected account" glyph. Connections are links to
  // OTHER SERVICES (Google, Slack, a broker), not peripherals, so a USB stick read as hardware and sent
  // the wrong signal in the nav.
  Link: (p: IconProps) => (
    <Base {...p}>
      <path d="M10.2 13.8a3.6 3.6 0 0 0 5.3.3l2.7-2.7a3.6 3.6 0 0 0-5.1-5.1l-1.5 1.5" />
      <path d="M13.8 10.2a3.6 3.6 0 0 0-5.3-.3l-2.7 2.7a3.6 3.6 0 0 0 5.1 5.1l1.5-1.5" />
    </Base>
  ),
  // Toggle-right-dock glyph. The pane is a SEPARATE inked path carrying `.cagi-panel-ink`, which
  // tokens.css leaves unfilled by default: the ink is the ON state, and the control that owns the
  // toggle turns it on (`[&_.cagi-panel-ink]:fill-current`). Before this the three panel glyphs each
  // had a fixed weight, so a dock toggle looked identical open and closed — the state lived only in the
  // text colour, which is the same grey-to-black step every hover makes.
  PanelRight: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M14.5 4.5v15" />
      <path
        className="cagi-panel-ink"
        d="M14.5 4.5H18A2.5 2.5 0 0 1 20.5 7v10a2.5 2.5 0 0 1-2.5 2.5h-3.5z"
        fill="currentColor"
        stroke="none"
      />
    </Base>
  ),
  // Toggle-sidebar glyph: rounded window outline with the LEFT pane inked — the standard "hide/show
  // sidebar" affordance (mirror of PanelRight, whose divider sits on the right).
  PanelLeft: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M9.5 4.5v15" />
      <path
        d="M6 4.5h3.5v15H6A2.5 2.5 0 0 1 3.5 17V7A2.5 2.5 0 0 1 6 4.5Z"
        fill="currentColor"
        stroke="none"
      />
    </Base>
  ),
  // Toggle-bottom-pane glyph: the same window outline with the BOTTOM pane inked when the pane is OPEN
  // — see PanelRight above for why the ink is a state, not a weight.
  PanelBottom: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 14.5h17" />
      <path
        className="cagi-panel-ink"
        d="M3.5 14.5h17V17a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17v-2.5Z"
        fill="currentColor"
        stroke="none"
      />
    </Base>
  ),
  Code: (p: IconProps) => (
    <Base {...p}>
      <path d="m8 7.5-4.5 4.5L8 16.5M16 7.5l4.5 4.5L16 16.5M13.5 5l-3 14" />
    </Base>
  ),
  Globe: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.5 2.6 2.5 14.4 0 17M12 3.5c-2.5 2.6-2.5 14.4 0 17" />
    </Base>
  ),
  Mail: (p: IconProps) => (
    <Base {...p}>
      <rect x="3" y="5.5" width="18" height="13" rx="2.5" />
      <path d="m4 7.5 8 6 8-6" />
    </Base>
  ),
  Doc: (p: IconProps) => (
    <Base {...p}>
      <path d="M7 3.5h6.5l4.5 4.5V19a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5Z" />
      <path d="M13 3.5V8h4.5M9 13h6M9 16.5h4" />
    </Base>
  ),
  Calendar: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 9.5h17M8 3.5v3M16 3.5v3" />
    </Base>
  ),
  Grid: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 9.5h17M3.5 14.5h17M9 4.5v15M15 4.5v15" />
    </Base>
  ),
  // The viewport-split picker (appkit-ui/viewport). Three glyphs rather than one Grid repeated,
  // because the control's whole job is to distinguish 1 / 4 / 9 — a shared icon with a count beside it
  // makes the reader parse a number to see the shape they are choosing. Same 17×15 frame and the same
  // interior rules as Grid, so the three read as one family with it.
  Split1: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    </Base>
  ),
  Split4: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 12h17M12 4.5v15" />
    </Base>
  ),
  Split9: (p: IconProps) => (
    <Base {...p}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 9.5h17M3.5 14.5h17M9 4.5v15M15 4.5v15" />
    </Base>
  ),
  // App-launcher glyph: a 3×3 grid of small filled squircle-ish tiles (rx ≈36% of the tile) with
  // visible gaps — reads as "apps" like an OS launcher. Filled (like the OS marks) so the tiny tiles
  // stay crisp at 18–22px where a 1.75 stroke would swallow them.
  AppsGrid: (p: IconProps) => (
    <Base {...p} fill="currentColor" stroke="none">
      <rect x="2.5" y="2.5" width="5" height="5" rx="1.8" />
      <rect x="9.5" y="2.5" width="5" height="5" rx="1.8" />
      <rect x="16.5" y="2.5" width="5" height="5" rx="1.8" />
      <rect x="2.5" y="9.5" width="5" height="5" rx="1.8" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="1.8" />
      <rect x="16.5" y="9.5" width="5" height="5" rx="1.8" />
      <rect x="2.5" y="16.5" width="5" height="5" rx="1.8" />
      <rect x="9.5" y="16.5" width="5" height="5" rx="1.8" />
      <rect x="16.5" y="16.5" width="5" height="5" rx="1.8" />
    </Base>
  ),
  List: (p: IconProps) => (
    <Base {...p}>
      <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
    </Base>
  ),
  // ─── embodiment state marks (a tile's overlay when a machine is off / unreachable / broken) ───
  // IEC 5009 power symbol: a broken ring with the vertical stroke through the gap.
  Power: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 3.5v8" />
      <path d="M7.1 6.6a7 7 0 1 0 9.8 0" />
    </Base>
  ),
  // Wi-Fi arcs with a slash through them — "this machine dropped off the network".
  WifiOff: (p: IconProps) => (
    <Base {...p}>
      <path d="M3 8.5a15 15 0 0 1 5.2-3.2M14.3 5.1A15 15 0 0 1 21 8.5" />
      <path d="M6.3 12.2a10.4 10.4 0 0 1 3-1.9M17.7 12.2a10.4 10.4 0 0 0-2.4-1.7" />
      <path d="M9.6 15.9a5.6 5.6 0 0 1 4.8 0" />
      <circle cx="12" cy="19.4" r=".6" fill="currentColor" stroke="none" />
      <path d="M3.5 3.5 20.5 20.5" />
    </Base>
  ),
  // Warning triangle — a machine that errored, as opposed to one that merely went quiet.
  Alert: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 4.2 21 19.4H3L12 4.2Z" />
      <path d="M12 10v4.2" />
      <circle cx="12" cy="16.9" r=".65" fill="currentColor" stroke="none" />
    </Base>
  ),
  // ─── OS marks (filled, monochrome — used on the computer diagram's OS badge) ───
  Ubuntu: (p: IconProps) => (
    <Base {...p} fill="currentColor" stroke="none">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth={1.75} />
      <circle cx="4.6" cy="12" r="1.9" />
      <circle cx="15.7" cy="5.6" r="1.9" />
      <circle cx="15.7" cy="18.4" r="1.9" />
    </Base>
  ),
  Windows: (p: IconProps) => (
    <Base {...p} fill="currentColor" stroke="none">
      <path d="M3.5 5.2 11 4.1v7.1H3.5V5.2ZM12.2 3.9 20.5 2.7v8.5h-8.3V3.9ZM3.5 12.8H11v7.1l-7.5-1.1v-6ZM12.2 12.8h8.3v8.5l-8.3-1.2v-7.3Z" />
    </Base>
  ),
  Apple: (p: IconProps) => (
    <Base {...p} fill="currentColor" stroke="none">
      <path d="M16 12.5c0-2.2 1.7-3.2 1.8-3.3-1-1.5-2.5-1.6-3-1.7-1.3-.1-2.5.8-3.1.8-.6 0-1.6-.7-2.7-.7-1.4 0-2.7.8-3.4 2.1-1.5 2.5-.4 6.3 1 8.3.7 1 1.5 2.1 2.6 2.1 1 0 1.4-.7 2.7-.7s1.6.7 2.7.6c1.1 0 1.8-1 2.5-2 .8-1.2 1.1-2.3 1.1-2.4-.1 0-2.2-.9-2.2-3.4Z" />
      <path d="M13.9 6.2c.6-.7 1-1.7.9-2.7-.8 0-1.9.6-2.5 1.3-.5.6-1 1.6-.9 2.6.9.1 1.8-.5 2.5-1.2Z" />
    </Base>
  ),
  // Android "bugdroid": antennae, domed head with two eyes, capsule body, stub arms & legs.
  Android: (p: IconProps) => (
    <Base {...p}>
      {/* antennae */}
      <path d="M8.1 4.4 9.5 6.7M15.9 4.4 14.5 6.7" />
      {/* domed head with flat bottom */}
      <path d="M6 11a6 6 0 0 1 12 0H6Z" />
      {/* eyes */}
      <circle cx="9.6" cy="8.7" r=".55" fill="currentColor" stroke="none" />
      <circle cx="14.4" cy="8.7" r=".55" fill="currentColor" stroke="none" />
      {/* body */}
      <path d="M6 12.5h12v5.6a1.2 1.2 0 0 1-1.2 1.2H7.2A1.2 1.2 0 0 1 6 18.1v-5.6Z" />
      {/* arms */}
      <path d="M3.5 13v3.8M20.5 13v3.8" />
      {/* legs */}
      <path d="M9.5 19.3v2.3M14.5 19.3v2.3" />
    </Base>
  ),
  Key: (p: IconProps) => (
    <Base {...p}>
      <circle cx="7.5" cy="15.5" r="3.5" />
      <path d="m10 13 8.5-8.5M15 8l2.5 2.5M18.5 4.5 21 7" />
    </Base>
  ),
  LogOut: (p: IconProps) => (
    <Base {...p}>
      <path d="M14 4.5H6.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5H14M16 8l4 4-4 4M20 12H9.5" />
    </Base>
  ),
  Bookmark: (p: IconProps) => (
    <Base {...p}>
      <path d="M6.5 4.5h11a1 1 0 0 1 1 1v15l-6.5-4-6.5 4v-15a1 1 0 0 1 1-1Z" />
    </Base>
  ),
  Pin: (p: IconProps) => (
    <Base {...p}>
      <path d="M9 4.5h6l-1 4 3 3v2H7v-2l3-3-1-4Z" />
      <path d="M12 16.5V21" />
    </Base>
  ),
  /** Horizontal ellipsis — the tile overflow ("three dots") menu trigger. */
  More: (p: IconProps) => (
    <Base {...p}>
      <circle cx="5" cy="12" r="1" fill="currentColor" />
      <circle cx="12" cy="12" r="1" fill="currentColor" />
      <circle cx="19" cy="12" r="1" fill="currentColor" />
    </Base>
  ),
  /** Vertical ellipsis — the prompt bar's overflow menu. */
  MoreVertical: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="5" r="1" fill="currentColor" />
      <circle cx="12" cy="12" r="1" fill="currentColor" />
      <circle cx="12" cy="19" r="1" fill="currentColor" />
    </Base>
  ),
  /** Two sliders — the prompt bar's tools button. */
  Tools: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 8h9M17 8h3M4 16h3M11 16h9" />
      <circle cx="15" cy="8" r="2" />
      <circle cx="9" cy="16" r="2" />
    </Base>
  ),
  Trash: (p: IconProps) => (
    <Base {...p}>
      <path d="M4.5 6.5h15M9.5 6.5V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 14.5 5v1.5" />
      <path d="M6.5 6.5 7.4 19a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-12.5" />
      <path d="M10 10.5v6M14 10.5v6" />
    </Base>
  ),

  // ── Brand / social marks (solid glyphs — fill, no stroke) ──
  BrandX: (p: IconProps) => (
    <Base fill="currentColor" stroke="none" {...p}>
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </Base>
  ),
  GitHubMark: (p: IconProps) => (
    <Base fill="currentColor" stroke="none" {...p}>
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23A11.5 11.5 0 0 1 12 5.803c1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222 0 1.606-.014 2.898-.014 3.293 0 .322.216.694.825.576C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12z" />
    </Base>
  ),
  Discord: (p: IconProps) => (
    <Base fill="currentColor" stroke="none" {...p}>
      <path d="M20.317 4.369a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.6 12.6 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.009c.12.099.246.198.373.292a.077.077 0 0 1-.006.127c-.598.349-1.22.645-1.873.891a.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.06.06 0 0 0-.031-.028zM8.02 15.331c-1.182 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </Base>
  ),
  YouTube: (p: IconProps) => (
    <Base fill="currentColor" stroke="none" {...p}>
      <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
    </Base>
  ),
  LinkedIn: (p: IconProps) => (
    <Base fill="currentColor" stroke="none" {...p}>
      <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
    </Base>
  ),
  // Stacked isometric planes — a processor turning one stream-layer into derived layers (depth,
  // point cloud, splat). Reads as "transform / layers" at a glance.
  Layers: (p: IconProps) => (
    <Base {...p}>
      <path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z" />
      <path d="M3 12l9 4.5L21 12" />
      <path d="M3 16.5 12 21l9-4.5" />
    </Base>
  ),
  // Real-world service glyphs (provider catalog). Simple line marks, one weight, no brands.
  Car: (p: IconProps) => (
    <Base {...p}>
      <path d="M3 13l1.6-4.3A2 2 0 0 1 6.5 7.4h11a2 2 0 0 1 1.9 1.3L21 13v5a1 1 0 0 1-1 1h-1.5a1 1 0 0 1-1-1v-1H6.5v1a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5Z" />
      <path d="M3 13h18" />
      <path d="M6.5 16h.01M17.5 16h.01" />
    </Base>
  ),
  Bag: (p: IconProps) => (
    <Base {...p}>
      <path d="M5.5 8h13l-1 11.5a1.5 1.5 0 0 1-1.5 1.4H8a1.5 1.5 0 0 1-1.5-1.4L5.5 8Z" />
      <path d="M8.5 8V6.5a3.5 3.5 0 0 1 7 0V8" />
    </Base>
  ),
  Cart: (p: IconProps) => (
    <Base {...p}>
      <path d="M3 4h2l2.2 11.2a1.5 1.5 0 0 0 1.5 1.2h7.8a1.5 1.5 0 0 0 1.5-1.2L20.5 8H6" />
      <path d="M9.5 20.5h.01M17 20.5h.01" />
    </Base>
  ),
  Truck: (p: IconProps) => (
    <Base {...p}>
      <path d="M2.5 6.5h11v9H2.5z" />
      <path d="M13.5 9.5h4l3 3v3h-7z" />
      <path d="M6.5 18.5h.01M17.5 18.5h.01" />
    </Base>
  ),
  // Engineering glyphs for the 3D inspector's add actions (AddIcon puts a plus on them).
  Fastener: (p: IconProps) => (
    <Base {...p}>
      <path d="M7 3.5h10l-1.5 3.5h-7Z" />
      <path d="M9.5 7v12.5L12 22l2.5-2.5V7" />
      <path d="m9.5 10 5 1.5M9.5 13.5l5 1.5M9.5 17l5 1.5" />
    </Base>
  ),
  Interference: (p: IconProps) => (
    <Base {...p}>
      <rect x="3" y="3" width="11" height="11" rx="1" />
      <rect x="10" y="10" width="11" height="11" rx="1" />
      <path d="M10 14h4v-4" strokeWidth={3} />
    </Base>
  ),
  Dimension: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 7v10M20 7v10M4 12h16" />
      <path d="m7 9.5-3 2.5 3 2.5M17 9.5l3 2.5-3 2.5" />
    </Base>
  ),
  Angle: (p: IconProps) => (
    <Base {...p}>
      <path d="M4 20h16M4 20 15 6" />
      <path d="M10 20a6 6 0 0 0-2.2-4.6" />
    </Base>
  ),
  Diameter: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="12" r="7.5" />
      <path d="M5 19 19 5" />
    </Base>
  ),
  Radius: (p: IconProps) => (
    <Base {...p}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 12l5.5-5.5" />
      <circle cx="12" cy="12" r=".75" fill="currentColor" />
    </Base>
  ),
  Datum: (p: IconProps) => (
    <Base {...p}>
      <rect x="7" y="3" width="10" height="9" rx="1" />
      <path d="M12 12v4M8 21l4-5 4 5Z" />
    </Base>
  ),
  ControlFrame: (p: IconProps) => (
    <Base {...p}>
      <rect x="2.5" y="7" width="19" height="10" rx="1" />
      <path d="M9 7v10M15.5 7v10" />
      <circle cx="5.75" cy="12" r="1.75" />
    </Base>
  ),
  SurfaceFinish: (p: IconProps) => (
    <Base {...p}>
      <path d="M3 13.5 7.5 20 15 4h6" />
    </Base>
  ),
  Sheet: (p: IconProps) => (
    <Base {...p}>
      <rect x="3" y="3.5" width="18" height="17" rx="1" />
      <path d="M6.5 8h11M6.5 6.5v3M17.5 6.5v3" />
      <path d="M13 20.5V16h8" />
    </Base>
  ),
  // A sound (AddIcon's "import audio").
  Waveform: (p: IconProps) => (
    <Base {...p}>
      <path d="M3 12h1.5M7 8.5v7M10.5 5v14M14 8v8M17.5 10v4M21 12h-1" />
    </Base>
  ),
  Wrench: (p: IconProps) => (
    <Base {...p}>
      <path d="M15.5 6.5a3.5 3.5 0 0 0-4.6 4.4L4 17.8 6.2 20l6.9-6.9a3.5 3.5 0 0 0 4.4-4.6l-2.2 2.2-2-2 2.2-2.2Z" />
    </Base>
  ),
  Paw: (p: IconProps) => (
    <Base {...p}>
      <ellipse cx="6.5" cy="10" rx="1.4" ry="1.9" />
      <ellipse cx="17.5" cy="10" rx="1.4" ry="1.9" />
      <ellipse cx="10" cy="6.5" rx="1.3" ry="1.7" />
      <ellipse cx="14" cy="6.5" rx="1.3" ry="1.7" />
      <path d="M12 12c-2.4 0-4.5 1.6-4.5 3.8 0 1.6 1.4 2.7 3 2.7.8 0 1-.3 1.5-.3s.7.3 1.5.3c1.6 0 3-1.1 3-2.7C16.5 13.6 14.4 12 12 12Z" />
    </Base>
  ),
};

export type IconName = keyof typeof Icons;

/**
 * The host a capability needs (docs/capabilities.md § requires: `desktop`, the desktop host; `phone`, the phone app;
 * `this-computer`, the computer the page runs on; `chrome`, the Chrome extension), as the one glyph every capabilities
 * list draws for it: an agent's capabilities, the Connections sheet and the Skills Home read as one system because each
 * draws these.
 */
export const HOST_ICON = { desktop: "Laptop", phone: "Phone", "this-computer": "Monitor", chrome: "Globe" } as const satisfies Record<string, IconName>;
export type HostName = keyof typeof HOST_ICON;

/** The glyph of the host a capability needs; an unknown host draws the computer. The caller gives the tooltip. */
export function HostIcon({ host, ...p }: { host: string } & IconProps) {
  const C = Icons[HOST_ICON[host as HostName] ?? "Monitor"];
  return <C {...p} />;
}

/**
 * A glyph with a small plus cut into its bottom-right corner: "add a <thing>" (add a check, add a fastener). An icon
 * button that adds says what it adds with the glyph and its name with `title` and `aria-label` (owner 2026-10-28:
 * an action is an icon, text is for content).
 */
export function AddIcon({ glyph: Glyph, size = 16, className }: { glyph: (p: IconProps) => React.ReactElement; size?: number; className?: string }) {
  const mask = `add-${React.useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={cn("shrink-0", className)} aria-hidden="true">
      <mask id={mask}>
        <rect width="24" height="24" fill="#fff" />
        <circle cx="18.5" cy="18.5" r="6.5" fill="#000" />
      </mask>
      <g mask={`url(#${mask})`}>
        <Glyph size={24} />
      </g>
      <path d="M18.5 15v7M15 18.5h7" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
    </svg>
  );
}

/** Data-driven template icon: maps the template `icon` key to a house icon. */
const TEMPLATE_ICON: Record<string, IconName> = {
  laptop: "Laptop",
  monitor: "Monitor",
  camera: "Camera",
  robot: "Robot",
  rocket: "Rocket",
  chart: "Chart",
  sparkles: "Sparkles",
  film: "Film",
  flame: "Flame",
  building: "Building",
  box: "Box",
  message: "Message",
  service: "Layers",
  processor: "Layers",
  layers: "Layers",
  pointcloud: "Layers",
};

export function TemplateIcon({ name, ...p }: { name?: string } & IconProps) {
  const key = name && TEMPLATE_ICON[name] ? TEMPLATE_ICON[name] : "Monitor";
  const C = Icons[key];
  return <C {...p} />;
}

/**
 * Data-driven glyph for a real-world service provider. Maps the provider spec's semantic `icon` key
 * (car/robot/bag/cart/box/truck/wrench/paw/calendar/home/pin) to a house icon — never a brand mark.
 */
const PROVIDER_GLYPH: Record<string, IconName> = {
  car: "Car",
  robot: "Robot",
  bag: "Bag",
  cart: "Cart",
  box: "Box",
  truck: "Truck",
  wrench: "Wrench",
  paw: "Paw",
  calendar: "Calendar",
  home: "Home",
  pin: "Pin",
};

export function ProviderGlyph({ name, ...p }: { name?: string } & IconProps) {
  const key = (name && PROVIDER_GLYPH[name]) || "Box";
  const C = Icons[key];
  return <C {...p} />;
}

/**
 * A real-world service provider's mark: a letter monogram of its name, never the provider's logo. CommandAGI relists
 * providers as their booking agent and names each seller in text only, with no sign of endorsement (docs/compliance.md
 * LST-3).
 */
export function ProviderBrand({
  label,
  size = 24,
  className,
  ...rest
}: { label?: string } & IconProps) {
  const initial =
    (label ?? "?")
      .replace(/[^A-Za-z0-9]/g, "")
      .charAt(0)
      .toUpperCase() || "?";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={cn("shrink-0", className)}
      aria-hidden="true"
      {...rest}
    >
      <text
        x="12"
        y="13"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="13"
        fontWeight="700"
        fill="currentColor"
        fontFamily="inherit"
      >
        {initial}
      </text>
    </svg>
  );
}

/** Data-driven OS badge for a computer diagram. Returns null for sims/robots ("none"). */
const OS_ICON: Record<string, IconName> = {
  ubuntu: "Ubuntu",
  linux: "Ubuntu",
  windows: "Windows",
  macos: "Apple",
  ios: "Apple",
  android: "Android",
};
const OS_LABEL: Record<string, string> = {
  ubuntu: "Ubuntu",
  linux: "Linux",
  windows: "Windows",
  macos: "macOS",
  ios: "iOS",
  android: "Android",
};
export function osLabel(os?: string): string {
  return (os && OS_LABEL[os]) ?? "";
}
export function OSIcon({ os, ...p }: { os?: string } & IconProps) {
  const key = os ? OS_ICON[os] : undefined;
  if (!key) return null;
  const C = Icons[key];
  return <C {...p} />;
}

/**
 * Full-color official brand mark, rendered from the generated {@link BRAND_MARKS} art. The source
 * viewBox is kept (aspect preserved via xMidYMid meet) so every mark sits optically centered in a
 * square slot; ids inside each mark are pre-namespaced so many inline marks never collide. Marks
 * whose official glyph is solid near-black (GitHub, Apple, X, …) are stored as `currentColor` so
 * they invert correctly in dark mode.
 */
export function BrandMark({ brand, size = 24, className, ...rest }: { brand: string } & IconProps) {
  const art = BRAND_MARKS[brand];
  if (!art) return null;
  return (
    <svg
      width={size}
      height={size}
      viewBox={art.vb}
      preserveAspectRatio="xMidYMid meet"
      className={cn("shrink-0", className)}
      aria-hidden="true"
      {...rest}
      dangerouslySetInnerHTML={{ __html: art.body }}
    />
  );
}

/** True where {@link ProviderIcon} will render a full-color official brand mark for this key. */
export function hasBrandMark(name: string): boolean {
  return name in BRAND_MARKS;
}

/**
 * Data-driven integration/OAuth provider icon. Renders the full-color official {@link BrandMark}
 * when we have the brand's real art (pass `mono` to force the house monochrome glyph), otherwise
 * falls back to the simplified monochrome line mark below.
 */
export function ProviderIcon({ name, mono, ...p }: { name: string; mono?: boolean } & IconProps) {
  if (!mono && BRAND_MARKS[name]) return <BrandMark brand={name} {...p} />;
  switch (name) {
    case "github":
      return (
        <Base {...p}>
          <path d="M9 19c-4 1.2-4-2-5.5-2.5M14.5 21v-3.2a2.8 2.8 0 0 0-.8-2.2c2.6-.3 5.3-1.3 5.3-5.8a4.5 4.5 0 0 0-1.3-3.1 4.2 4.2 0 0 0-.1-3.1s-1-.3-3.4 1.3a11.6 11.6 0 0 0-6 0C5.8 3.3 4.8 3.6 4.8 3.6a4.2 4.2 0 0 0-.1 3.1A4.5 4.5 0 0 0 3.4 9.8c0 4.5 2.7 5.5 5.3 5.8a2.8 2.8 0 0 0-.8 2.1V21" />
        </Base>
      );
    case "slack":
      // Four-arm pinwheel: each arm is a capsule + its teardrop lobe, rotated 90° about center.
      return (
        <Base {...p}>
          <path d="M12 12v-6a2 2 0 0 1 4 0v6m0-2a2 2 0 1 1 2 2h-6" />
          <path d="M12 12h6a2 2 0 0 1 0 4h-6m2 0a2 2 0 1 1-2 2v-6" />
          <path d="M12 12v6a2 2 0 0 1-4 0v-6m0 2a2 2 0 1 1-2-2h6" />
          <path d="M12 12h-6a2 2 0 0 1 0-4h6m-2 0a2 2 0 1 1 2-2v6" />
        </Base>
      );
    case "notion":
      return (
        <Base {...p}>
          <rect x="4.5" y="4" width="15" height="16" rx="2" />
          <path d="M8.5 16V8l7 8V8" />
        </Base>
      );
    case "apple":
      return (
        <Base {...p}>
          <path d="M16 13.2c0 2.5 2.2 3.4 2.2 3.4s-1.5 4-3.5 4c-1 0-1.6-.6-2.7-.6s-1.8.6-2.7.6c-2 0-3.8-3.9-3.8-7 0-3 2-4.6 3.8-4.6 1.1 0 2 .7 2.7.7.6 0 1.7-.8 3-.7 1.5.1 2.6.8 3.3 2-1.3.8-2.3 1.6-2.3 2.8Z" />
          <path d="M14.3 4.5c.6-.8 1-1.8.9-2.5-.9 0-1.9.6-2.5 1.3-.5.7-1 1.7-.9 2.5 1 0 1.9-.6 2.5-1.3Z" />
        </Base>
      );
    case "microsoft":
      return (
        <Base {...p}>
          <rect x="3.5" y="3.5" width="7" height="7" rx="0.5" />
          <rect x="13.5" y="3.5" width="7" height="7" rx="0.5" />
          <rect x="3.5" y="13.5" width="7" height="7" rx="0.5" />
          <rect x="13.5" y="13.5" width="7" height="7" rx="0.5" />
        </Base>
      );
    case "discord":
      return (
        <Base {...p}>
          <path d="M7.5 7.2A14 14 0 0 1 12 6.5a14 14 0 0 1 4.5.7c2 .8 3 2.4 3.5 4.3.6 2.3.6 4.4.4 5.6a13 13 0 0 1-3.7 1.9l-.8-1.5c.5-.2 1-.4 1.4-.7-.3.1-1.6.7-4.3.7s-4-.6-4.3-.7c.4.3.9.5 1.4.7l-.8 1.5A13 13 0 0 1 4.6 17c-.2-1.2-.2-3.3.4-5.6.5-1.9 1.5-3.5 3.5-4.3Z" />
          <path d="M9.5 14.5c.6 0 1-.6 1-1.3s-.4-1.2-1-1.2-1 .6-1 1.2.4 1.3 1 1.3ZM14.5 14.5c.6 0 1-.6 1-1.3s-.4-1.2-1-1.2-1 .6-1 1.2.4 1.3 1 1.3Z" />
        </Base>
      );
    case "linear":
      return (
        <Base {...p}>
          <path d="M4 13.5 10.5 20M4 9l11 11M6 5.5 18.5 18M11 4l9 9M16 4.2 19.8 8" />
        </Base>
      );
    case "gitlab":
      return (
        <Base {...p}>
          <path d="m12 20-3.2-9.8H15.2L12 20ZM8.8 10.2 7 4.5l-1.8 5.7M15.2 10.2 17 4.5l1.8 5.7M4 10.2 12 20l8-9.8" />
        </Base>
      );
    case "figma":
      return (
        <Base {...p}>
          <path d="M9 3h3v6H9a3 3 0 1 1 0-6ZM12 3h3a3 3 0 1 1 0 6h-3V3ZM9 9h3v6H9a3 3 0 1 1 0-6ZM12 12a3 3 0 1 1 3 3 3 3 0 0 1-3-3ZM9 15h3v3a3 3 0 1 1-3-3Z" />
        </Base>
      );
    case "dropbox":
      return (
        <Base {...p}>
          <path d="m7 4 5 3.2-5 3.2-5-3.2L7 4ZM17 4l5 3.2-5 3.2-5-3.2L17 4ZM2 13.6l5-3.2 5 3.2-5 3.2-5-3.2ZM12 13.6l5-3.2 5 3.2-5 3.2-5-3.2ZM7 17.8l5-3.2 5 3.2-5 3.1-5-3.1Z" />
        </Base>
      );
    case "atlassian":
      return (
        <Base {...p}>
          <path d="M7.5 11.5c-.3-.4-.9-.4-1.1.1L2.1 20a.6.6 0 0 0 .5.9h6a.6.6 0 0 0 .6-.4c1-2.7.3-5.6-1.7-9ZM11.4 3.2c-2.1 3.3-2.3 6.9-.7 10.3l2.9 5.9a.6.6 0 0 0 .6.4h6a.6.6 0 0 0 .5-.9S13.1 4.1 12.6 3.2a.6.6 0 0 0-1.2 0Z" />
        </Base>
      );
    case "asana":
      return (
        <Base {...p}>
          <path d="M12 3.5a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2ZM6.6 12.6a2.6 2.6 0 1 0 0 5.3 2.6 2.6 0 0 0 0-5.3ZM17.4 12.6a2.6 2.6 0 1 0 0 5.3 2.6 2.6 0 0 0 0-5.3Z" />
        </Base>
      );
    case "linkedin":
      return (
        <Base {...p}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="2" />
          <path d="M8 10.5V17M8 7.5v.01M12 17v-3.5a2 2 0 0 1 4 0V17M12 10.5V17" />
        </Base>
      );
    case "box":
      return (
        <Base {...p}>
          <path d="M12 3 4 7v10l8 4 8-4V7l-8-4ZM4 7l8 4 8-4M12 11v10" />
        </Base>
      );
    case "cloud":
      return (
        <Base {...p}>
          <path d="M7 18a4 4 0 0 1-.4-8A5.5 5.5 0 0 1 17.5 11a3.5 3.5 0 0 1-.5 7H7Z" />
        </Base>
      );
    case "calendar":
      return (
        <Base {...p}>
          <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
          <path d="M3.5 9.5h17M8 3v4M16 3v4" />
        </Base>
      );
    case "message":
      return (
        <Base {...p}>
          <path d="M4 5.5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9l-4 3.5V16.5H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z" />
        </Base>
      );
    case "google":
      return (
        <Base {...p}>
          <path d="M20 12.2c0 4.6-3.2 7.8-8 7.8a8 8 0 1 1 5.4-13.9l-2.3 2.3A4.7 4.7 0 0 0 12 7.2a4.8 4.8 0 1 0 4.5 6.4H12v-3h7.8c.1.5.2 1 .2 1.6Z" />
        </Base>
      );
    case "gmail":
      return (
        <Base {...p}>
          <rect x="3.5" y="5" width="17" height="14" rx="2" />
          <path d="m3.5 7.5 8.5 6 8.5-6M7.5 19v-7.6M16.5 19v-7.6" />
        </Base>
      );
    case "trello":
      return (
        <Base {...p}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />
          <rect x="7" y="7" width="3.6" height="10" rx="1" />
          <rect x="13.4" y="7" width="3.6" height="6" rx="1" />
        </Base>
      );
    case "clickup":
      return (
        <Base {...p}>
          <path d="m6 9.8 6-5.3 6 5.3" />
          <path d="M5.5 14.8c1.8 2.4 4.1 3.7 6.5 3.7s4.7-1.3 6.5-3.7" />
        </Base>
      );
    case "monday":
      return (
        <Base {...p}>
          <path d="m4.5 15.5 4.2-7M11.2 15.5l4.2-7" />
          <circle cx="18.8" cy="14.3" r="1.4" />
        </Base>
      );
    case "calendly":
      return (
        <Base {...p}>
          <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
          <path d="M8 3v4M16 3v4M3.5 9.5h17" />
          <path d="M15 13.4a3.2 3.2 0 1 0 0 4.2" />
        </Base>
      );
    case "salesforce":
      return (
        <Base {...p}>
          <path d="M6.3 17.5a3.4 3.4 0 0 1-.3-6.8 4.4 4.4 0 0 1 7.3-2.3 3.3 3.3 0 0 1 3.5-.5 3.9 3.9 0 0 1 1 .7A3.9 3.9 0 0 1 17.6 16c-.3 0-.6 0-.9-.1a3 3 0 0 1-3.9 1 3.6 3.6 0 0 1-6.5.6Z" />
        </Base>
      );
    case "hubspot":
      // Sprocket: ring + three spokes each ending in a circular node (top stem, long upper-left arm, short lower-left arm).
      return (
        <Base {...p}>
          <circle cx="15" cy="14.5" r="3.8" />
          <path d="M15 10.7V8.7" />
          <circle cx="15" cy="7" r="1.7" />
          <path d="M12.2 12 7.8 7.9" />
          <circle cx="6.3" cy="6.5" r="2" />
          <path d="M12.3 17.2l-1.8 1.8" />
          <circle cx="9.4" cy="20.1" r="1.5" />
        </Base>
      );
    case "zendesk":
      return (
        <Base {...p}>
          <path d="M10.2 7.8v9.7H3.8l6.4-9.7Z" />
          <path d="M13.8 16.2V6.5h6.4l-6.4 9.7Z" />
        </Base>
      );
    case "intercom":
      return (
        <Base {...p}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
          <path d="M7.5 8.5v5.5M12 7.5v6.5M16.5 8.5v5.5" />
          <path d="M7.5 16.8c3 1.4 6 1.4 9 0" />
        </Base>
      );
    case "airtable":
      return (
        <Base {...p}>
          <path d="M12 4 3.5 7.3 12 10.6l8.5-3.3L12 4Z" />
          <path d="M3.5 10.2v6.5l7.3 2.9v-6.5M20.5 10.2v6.5L13.2 19.6v-6.5" />
        </Base>
      );
    case "stripe":
      return (
        <Base {...p}>
          <path d="M16.3 7.4c-1-1.1-2.5-1.7-4.2-1.7-2.4 0-4.1 1.2-4.1 3.1 0 4.2 8.7 2.2 8.7 6.4 0 2-1.8 3.2-4.4 3.2-1.9 0-3.6-.7-4.6-1.9" />
        </Base>
      );
    case "x":
      return (
        <Base {...p}>
          <path d="M5 4.5h3.4l10.6 15h-3.4L5 4.5Z" />
          <path d="m19 4.5-5.9 6.8M10.9 12.7 5 19.5" />
        </Base>
      );
    case "youtube":
      return (
        <Base {...p}>
          <rect x="2.5" y="5.8" width="19" height="12.8" rx="3.5" />
          <path d="m10.2 9.4 4.7 2.8-4.7 2.8V9.4Z" />
        </Base>
      );
    case "tiktok":
      return (
        <Base {...p}>
          <path d="M14.2 4v9.6a3.8 3.8 0 1 1-3.2-3.75" />
          <path d="M14.2 5.3c.5 2.1 2.1 3.6 4.5 3.9" />
        </Base>
      );
    case "instagram":
      return (
        <Base {...p}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
          <circle cx="12" cy="12" r="3.8" />
          <path d="M17.2 6.8h.01" />
        </Base>
      );
    case "facebook":
      return (
        <Base {...p}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M15 7.5h-1.5A2.2 2.2 0 0 0 11.3 9.7v10.6M8.8 12.5h5.4" />
        </Base>
      );
    case "reddit":
      return (
        <Base {...p}>
          <ellipse cx="12" cy="14.5" rx="8" ry="5.5" />
          <path d="M9.2 14h.01M14.8 14h.01" />
          <path d="M9.4 16.8c1.7 1 3.5 1 5.2 0" />
          <path d="M12 9c0-2.4 1.4-3.8 3.5-4" />
          <circle cx="16.7" cy="4.9" r="1.1" />
        </Base>
      );
    case "zoom":
      return (
        <Base {...p}>
          <rect x="2.5" y="7" width="13" height="10" rx="2.5" />
          <path d="m15.5 13.2 6 3.3V7.5l-6 3.3" />
        </Base>
      );
    case "alpaca":
      // Stylized alpaca head — two ears, a rounded head/neck, a muzzle line.
      return (
        <Base {...p}>
          <path d="M7.6 3.4 9 8m6-4.6L13.6 8" />
          <path d="M9 8c-.7 1.2-1.1 2.5-1.1 4 0 2.3 1.4 3.5 1.4 5.5V21h4v-3.5c0-2 1.4-3.2 1.4-5.5 0-1.5-.4-2.8-1.1-4" />
          <path d="M10.6 12.4h2.8" />
        </Base>
      );
    case "coinbase":
      // Coin ring with a centered bar (the Coinbase "C" cutout).
      return (
        <Base {...p}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M9.5 9.5h5v5h-5z" />
        </Base>
      );
    case "kraken":
      // Kraken — a stylized cephalopod: rounded head over three tentacle strokes.
      return (
        <Base {...p}>
          <path d="M8 9.5a4 4 0 0 1 8 0" />
          <path d="M8 9.5v4c0 1 .8 1.8 1.8 1.8M16 9.5v4c0 1-.8 1.8-1.8 1.8M12 9.8v5c0 1.2 0 2.4-.8 3.4M12 9.8c0 1.2 0 2.4.8 3.4" />
          <path d="M9.8 15.3c-.8.8-.8 2-.8 3.2M14.2 15.3c.8.8.8 2 .8 3.2" />
        </Base>
      );
    case "binance":
      // Binance diamond of four squares around a center square.
      return (
        <Base {...p}>
          <path d="M12 4.5 14.5 7 12 9.5 9.5 7 12 4.5Z" />
          <path d="M7 9.5 9.5 12 7 14.5 4.5 12 7 9.5Z" />
          <path d="M17 9.5 19.5 12 17 14.5 14.5 12 17 9.5Z" />
          <path d="M12 14.5 14.5 17 12 19.5 9.5 17 12 14.5Z" />
          <path d="M12 10.5 13.5 12 12 13.5 10.5 12 12 10.5Z" />
        </Base>
      );
    case "tradier":
      // Tradier — an upward trend line inside a rounded frame.
      return (
        <Base {...p}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
          <path d="m7.5 14.5 3-3 2.5 2.5 3.5-4M16.5 10v3.5H13" />
        </Base>
      );
    case "google-sheets":
      // A ruled grid: the sheet, not Google's page mark the Docs entry carries.
      return (
        <Base {...p}>
          <rect x="4" y="3.5" width="16" height="17" rx="2" />
          <path d="M4 9h16M4 14.5h16M10 9v11" />
        </Base>
      );
    case "google-slides":
      // A slide on a stand.
      return (
        <Base {...p}>
          <rect x="3.5" y="4.5" width="17" height="12" rx="2" />
          <path d="M12 16.5v3M8.5 19.5h7" />
        </Base>
      );
    default:
      // Neutral fallback for integrations without a dedicated brand glyph (monochrome, on-brand).
      return (
        <Base {...p}>
          <path d="M10 4.5 6.5 8 9 10.5M14 4.5 17.5 8 15 10.5M4.5 14l3.5 3.5L10.5 15M19.5 14 16 17.5 13.5 15M9 12h6" />
        </Base>
      );
  }
}

/**
 * Pre-installed-app glyphs for computer templates. Keys are coarse app categories (not brands),
 * so the set stays monochrome and on-brand. `appLabel` gives a friendly name for tooltips.
 */
const APP_ICON: Record<string, IconName> = {
  code: "Code",
  editor: "Code",
  vscode: "Code",
  jupyter: "Code",
  terminal: "Terminal",
  shell: "Terminal",
  ffmpeg: "Terminal",
  browser: "Globe",
  chrome: "Globe",
  web: "Globe",
  git: "Fork",
  docker: "Box",
  isaac: "Box",
  "sim-client": "Box",
  office: "Doc",
  docs: "Doc",
  notes: "Doc",
  pdf: "Doc",
  notion: "Doc",
  sheets: "Grid",
  spreadsheet: "Grid",
  mail: "Mail",
  email: "Mail",
  gmail: "Mail",
  calendar: "Calendar",
  slack: "Message",
  chat: "Message",
  social: "Message",
  video: "Film",
  "video-editor": "Film",
  canvas: "Sparkles",
  design: "Sparkles",
  python: "Code",
  ros: "Robot",
  perception: "Compass",
  locomotion: "Compass",
  manipulation: "Hand",
  speech: "Mic",
};

const APP_LABEL: Record<string, string> = {
  code: "VS Code",
  terminal: "Terminal",
  browser: "Chrome",
  git: "Git",
  docker: "Docker",
  python: "Python",
  ros: "ROS 2",
  isaac: "Isaac Sim",
  office: "Office",
  docs: "Docs",
  sheets: "Sheets",
  notes: "Notes",
  pdf: "PDF",
  mail: "Mail",
  calendar: "Calendar",
  slack: "Slack",
  social: "Social",
  canvas: "Canvas",
  video: "Video editor",
  ffmpeg: "ffmpeg",
};

export function appLabel(name: string): string {
  return APP_LABEL[name] ?? name.charAt(0).toUpperCase() + name.slice(1);
}

/** Data-driven pre-installed-app icon (resolves an app key to a house glyph). */
export function AppIcon({ name, ...p }: { name: string } & IconProps) {
  const C = Icons[APP_ICON[name] ?? "Box"];
  return <C {...p} />;
}

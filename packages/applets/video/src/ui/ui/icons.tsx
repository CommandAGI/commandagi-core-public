import React from "react";

type P = { size?: number } & React.SVGProps<SVGSVGElement>;
const Svg = ({ size = 16, children, ...rest }: P & { children: React.ReactNode }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    {...rest}
  >
    {children}
  </svg>
);

export const IconPlay = (p: P) => (
  <Svg {...p}>
    <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconPause = (p: P) => (
  <Svg {...p}>
    <rect x="6" y="4" width="4" height="16" fill="currentColor" stroke="none" />
    <rect x="14" y="4" width="4" height="16" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconStop = (p: P) => (
  <Svg {...p}>
    <rect x="6" y="6" width="12" height="12" rx="1" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconStepF = (p: P) => (
  <Svg {...p}>
    <polygon points="5 4 15 12 5 20" fill="currentColor" stroke="none" />
    <line x1="19" y1="5" x2="19" y2="19" />
  </Svg>
);
export const IconStepB = (p: P) => (
  <Svg {...p}>
    <polygon points="19 4 9 12 19 20" fill="currentColor" stroke="none" />
    <line x1="5" y1="5" x2="5" y2="19" />
  </Svg>
);
export const IconToStart = (p: P) => (
  <Svg {...p}>
    <line x1="5" y1="5" x2="5" y2="19" />
    <polygon points="20 4 9 12 20 20" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconToEnd = (p: P) => (
  <Svg {...p}>
    <line x1="19" y1="5" x2="19" y2="19" />
    <polygon points="4 4 15 12 4 20" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconScissors = (p: P) => (
  <Svg {...p}>
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <line x1="20" y1="4" x2="8.12" y2="15.88" />
    <line x1="14.47" y1="14.48" x2="20" y2="20" />
    <line x1="8.12" y1="8.12" x2="12" y2="12" />
  </Svg>
);
export const IconTrash = (p: P) => (
  <Svg {...p}>
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </Svg>
);
export const IconUndo = (p: P) => (
  <Svg {...p}>
    <path d="M3 7v6h6" />
    <path d="M3 13a9 9 0 1 0 3-7.7L3 8" />
  </Svg>
);
export const IconRedo = (p: P) => (
  <Svg {...p}>
    <path d="M21 7v6h-6" />
    <path d="M21 13a9 9 0 1 1-3-7.7L21 8" />
  </Svg>
);
export const IconText = (p: P) => (
  <Svg {...p}>
    <polyline points="4 7 4 4 20 4 20 7" />
    <line x1="9" y1="20" x2="15" y2="20" />
    <line x1="12" y1="4" x2="12" y2="20" />
  </Svg>
);
export const IconPencil = (p: P) => (
  <Svg {...p}>
    <path d="M17 3l4 4L8 20H4v-4L17 3z" />
  </Svg>
);
export const IconPlus = (p: P) => (
  <Svg {...p}>
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </Svg>
);
export const IconMusic = (p: P) => (
  <Svg {...p}>
    <path d="M9 18V5l12-2v13" />
    <circle cx="6" cy="18" r="3" />
    <circle cx="18" cy="16" r="3" />
  </Svg>
);
export const IconImage = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="8.5" cy="8.5" r="1.5" />
    <polyline points="21 15 16 10 5 21" />
  </Svg>
);
export const IconFilm = (p: P) => (
  <Svg {...p}>
    <rect x="2" y="2" width="20" height="20" rx="2.18" />
    <line x1="7" y1="2" x2="7" y2="22" />
    <line x1="17" y1="2" x2="17" y2="22" />
    <line x1="2" y1="12" x2="22" y2="12" />
    <line x1="2" y1="7" x2="7" y2="7" />
    <line x1="2" y1="17" x2="7" y2="17" />
    <line x1="17" y1="17" x2="22" y2="17" />
    <line x1="17" y1="7" x2="22" y2="7" />
  </Svg>
);
export const IconEye = (p: P) => (
  <Svg {...p}>
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);
export const IconEyeOff = (p: P) => (
  <Svg {...p}>
    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
    <line x1="1" y1="1" x2="23" y2="23" />
  </Svg>
);
export const IconLock = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="11" width="18" height="11" rx="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </Svg>
);
export const IconVolume = (p: P) => (
  <Svg {...p}>
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
  </Svg>
);
export const IconMute = (p: P) => (
  <Svg {...p}>
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none" />
    <line x1="23" y1="9" x2="17" y2="15" />
    <line x1="17" y1="9" x2="23" y2="15" />
  </Svg>
);
export const IconMagnet = (p: P) => (
  <Svg {...p}>
    <path d="M6 3v7a6 6 0 0 0 12 0V3" />
    <line x1="4" y1="3" x2="8" y2="3" />
    <line x1="16" y1="3" x2="20" y2="3" />
  </Svg>
);
export const IconCopy = (p: P) => (
  <Svg {...p}>
    <rect x="9" y="9" width="13" height="13" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </Svg>
);
export const IconClipboard = (p: P) => (
  <Svg {...p}>
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    <rect x="8" y="2" width="8" height="4" rx="1" />
  </Svg>
);
export const IconLoop = (p: P) => (
  <Svg {...p}>
    <polyline points="17 1 21 5 17 9" />
    <path d="M3 11V9a4 4 0 0 1 4-4h14" />
    <polyline points="7 23 3 19 7 15" />
    <path d="M21 13v2a4 4 0 0 1-4 4H3" />
  </Svg>
);
export const IconClose = (p: P) => (
  <Svg {...p}>
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </Svg>
);
export const IconZoomIn = (p: P) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
    <line x1="11" y1="8" x2="11" y2="14" />
    <line x1="8" y1="11" x2="14" y2="11" />
  </Svg>
);
export const IconZoomOut = (p: P) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
    <line x1="8" y1="11" x2="14" y2="11" />
  </Svg>
);
export const IconSave = (p: P) => (
  <Svg {...p}>
    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
    <polyline points="17 21 17 13 7 13 7 21" />
    <polyline points="7 3 7 8 15 8" />
  </Svg>
);
export const IconFolder = (p: P) => (
  <Svg {...p}>
    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
  </Svg>
);
export const IconWand = (p: P) => (
  <Svg {...p}>
    <path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8L19 13M15 9h0M17.8 6.2L19 5M3 21l9-9M12.2 6.2L11 5" />
  </Svg>
);
export const IconTransition = (p: P) => (
  <Svg {...p}>
    <rect x="2" y="5" width="8" height="14" rx="1" />
    <rect x="14" y="5" width="8" height="14" rx="1" />
    <path d="M10 12h4M12 10l2 2-2 2" />
  </Svg>
);
export const IconShapes = (p: P) => (
  <Svg {...p}>
    <polygon points="12 2 16 9 8 9" fill="currentColor" stroke="none" />
    <rect x="3" y="13" width="8" height="8" rx="1" />
    <circle cx="17" cy="17" r="4" />
  </Svg>
);
export const IconFlag = (p: P) => (
  <Svg {...p}>
    <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
    <line x1="4" y1="22" x2="4" y2="15" />
  </Svg>
);
export const IconUpload = (p: P) => (
  <Svg {...p}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="17 8 12 3 7 8" />
    <line x1="12" y1="3" x2="12" y2="15" />
  </Svg>
);
export const IconReplace = (p: P) => (
  <Svg {...p}>
    <path d="M17 3l4 4-4 4" />
    <path d="M21 7H8a4 4 0 0 0-4 4" />
    <path d="M7 21l-4-4 4-4" />
    <path d="M3 17h13a4 4 0 0 0 4-4" />
  </Svg>
);
export const IconFilter = (p: P) => (
  <Svg {...p}>
    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
  </Svg>
);
export const IconCheck = (p: P) => (
  <Svg {...p}>
    <polyline points="20 6 9 17 4 12" />
  </Svg>
);

export const IconSelect = (p: P) => (
  <Svg {...p}>
    <path d="M5 3l14 8-6 2-3 6L5 3z" fill="currentColor" stroke="none" />
  </Svg>
);
/** Ripple edit: a trim bar with the material after it following. */
export const IconRipple = (p: P) => (
  <Svg {...p}>
    <line x1="4" y1="4" x2="4" y2="20" />
    <rect x="8" y="8" width="5" height="8" fill="currentColor" stroke="none" />
    <path d="M16 12h5m-2-2l2 2-2 2" />
  </Svg>
);
/** A chain: a picture and its sound linked as one pair. */
export const IconLink = (p: P) => (
  <Svg {...p}>
    <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.5 1.5" />
    <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.5-1.5" />
  </Svg>
);
/** The chain broken: the pair's clips edit on their own. */
export const IconUnlink = (p: P) => (
  <Svg {...p}>
    <path d="M17.5 13.5l3-3a5 5 0 0 0-7-7l-1.5 1.5" />
    <path d="M6.5 10.5l-3 3a5 5 0 0 0 7 7l1.5-1.5" />
    <line x1="8" y1="2" x2="8" y2="5" />
    <line x1="2" y1="8" x2="5" y2="8" />
    <line x1="16" y1="19" x2="16" y2="22" />
    <line x1="19" y1="16" x2="22" y2="16" />
  </Svg>
);
/** The more actions of a selection: what is used less, out of the toolbar. */
export const IconMore = (p: P) => (
  <Svg {...p}>
    <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
  </Svg>
);
/** Roll: one cut between two clips moves both ways; the clips either side give and take the time. */
export const IconRoll = (p: P) => (
  <Svg {...p}>
    <line x1="12" y1="4" x2="12" y2="20" />
    <rect x="4" y="8" width="5" height="8" fill="currentColor" stroke="none" />
    <rect x="15" y="8" width="5" height="8" fill="currentColor" stroke="none" />
    <path d="M9 4l3 2 3-2M9 20l3-2 3 2" />
  </Svg>
);
/** Slip: the picture moves inside a clip that stays put. */
export const IconSlip = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="6" width="18" height="12" />
    <path d="M8 12h8m-6-2.5L7.5 12 10 14.5m4-5L16.5 12 14 14.5" />
  </Svg>
);
/** Zoom to fit: the whole sequence between two brackets. */
export const IconFit = (p: P) => (
  <Svg {...p}>
    <path d="M4 5v14M20 5v14M8 12h8m-6-3l-3 3 3 3m4-6l3 3-3 3" />
  </Svg>
);
export const IconHand = (p: P) => (
  <Svg {...p}>
    <path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8" />
    <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
  </Svg>
);
export const IconType = (p: P) => (
  <Svg {...p}>
    <polyline points="4 7 4 4 20 4 20 7" />
    <line x1="9" y1="20" x2="15" y2="20" />
    <line x1="12" y1="4" x2="12" y2="20" />
  </Svg>
);
export const IconRazor = (p: P) => (
  <Svg {...p}>
    <path d="M14 3 4 13l3 3L17 6z" />
    <path d="m7 16-3 5M17 6l3-3" />
  </Svg>
);
export const IconUnlock = (p: P) => (
  <Svg {...p}>
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 7.5-2" />
  </Svg>
);
/** The stopwatch at a property's left: on, the property is animated (keyframes). */
export const IconStopwatch = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="14" r="7" />
    <path d="M12 14V10.5M10 2.5h4M12 2.5V7" />
  </Svg>
);
export const IconMarkIn = (p: P) => (
  <Svg {...p}>
    <path d="M10 4H6v16h4" />
  </Svg>
);
export const IconMarkOut = (p: P) => (
  <Svg {...p}>
    <path d="M14 4h4v16h-4" />
  </Svg>
);
export const IconGoIn = (p: P) => (
  <Svg {...p}>
    <path d="M5 4v16" />
    <polygon points="20 5 9 12 20 19" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconGoOut = (p: P) => (
  <Svg {...p}>
    <path d="M19 4v16" />
    <polygon points="4 5 15 12 4 19" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconMarker = (p: P) => (
  <Svg {...p}>
    <path d="M7 3h10v13l-5 5-5-5z" />
  </Svg>
);
export const IconDiamond = (p: P) => (
  <Svg {...p}>
    <path d="M12 3 21 12 12 21 3 12z" />
  </Svg>
);
/** Insert (Premiere's): a clip pushed in between two. */
export const IconInsert = (p: P) => (
  <Svg {...p}>
    <path d="M3 15h5M16 15h5" />
    <rect x="9" y="12" width="6" height="6" rx="1" />
    <path d="M12 3v6M9.5 6.5 12 9l2.5-2.5" />
  </Svg>
);
/** Overwrite (Premiere's): a clip laid over the track. */
export const IconOverwrite = (p: P) => (
  <Svg {...p}>
    <path d="M3 15h18" />
    <rect x="8" y="12" width="8" height="6" rx="1" fill="currentColor" fillOpacity="0.25" />
    <path d="M12 3v6M9.5 6.5 12 9l2.5-2.5" />
  </Svg>
);
/** Fit to fill: a marked source (the bracket) squeezed into the program range (the block). */
export const IconFitToFill = (p: P) => (
  <Svg {...p}>
    <path d="M3 8v8M3 12h4M21 8v8M21 12h-4" />
    <rect x="8" y="9" width="8" height="6" rx="1" fill="currentColor" fillOpacity="0.25" />
    <path d="M9 6l-2 3M15 6l2 3M9 18l-2-3M15 18l2-3" />
  </Svg>
);

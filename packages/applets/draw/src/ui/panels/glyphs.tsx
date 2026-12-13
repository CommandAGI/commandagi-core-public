// Small line icons for the Properties panel's icon rows (align, distribute, pathfinder), on the kit's 24 grid.
import type { ReactNode } from "react";

const i = (body: ReactNode) => (
  <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {body}
  </svg>
);

export const ALIGN_GLYPHS = {
  left: i(<><path d="M4 3v18" /><rect x="7" y="6" width="11" height="4" rx="1" /><rect x="7" y="14" width="7" height="4" rx="1" /></>),
  centerH: i(<><path d="M12 3v18" /><rect x="5" y="6" width="14" height="4" rx="1" /><rect x="8" y="14" width="8" height="4" rx="1" /></>),
  right: i(<><path d="M20 3v18" /><rect x="6" y="6" width="11" height="4" rx="1" /><rect x="10" y="14" width="7" height="4" rx="1" /></>),
  top: i(<><path d="M3 4h18" /><rect x="6" y="7" width="4" height="11" rx="1" /><rect x="14" y="7" width="4" height="7" rx="1" /></>),
  middleV: i(<><path d="M3 12h18" /><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="8" width="4" height="8" rx="1" /></>),
  bottom: i(<><path d="M3 20h18" /><rect x="6" y="6" width="4" height="11" rx="1" /><rect x="14" y="10" width="4" height="7" rx="1" /></>),
  distributeH: i(<><path d="M4 4v16M20 4v16" /><rect x="9" y="7" width="6" height="10" rx="1" /></>),
  distributeV: i(<><path d="M4 4h16M4 20h16" /><rect x="7" y="9" width="10" height="6" rx="1" /></>),
};

export const PATHFINDER_GLYPHS = {
  unite: i(<path d="M3 3h11v7h7v11H10v-7H3z" fill="currentColor" fillOpacity={0.35} />),
  minusFront: i(<><path d="M3 3h11v7h-4v4H3z" fill="currentColor" fillOpacity={0.35} /><path d="M10 10h11v11H10z" strokeDasharray="2 2" /></>),
  intersect: i(<><path d="M3 3h11v11H3zM10 10h11v11H10z" strokeDasharray="2 2" /><path d="M10 10h4v4h-4z" fill="currentColor" fillOpacity={0.6} /></>),
  exclude: i(<path d="M3 3h11v7h-4v4H3zM14 10h7v11H10v-7h4z" fill="currentColor" fillOpacity={0.35} />),
  /** Expand: a compound's shapes (dashed) made the one outline they draw. */
  expand: i(<><path d="M3 3h11v7h7v11H10v-7H3z" fill="currentColor" fillOpacity={0.35} /><path d="M10 10h4v4" strokeDasharray="2 2" /><path d="M17 3h4v4M21 3l-4 4" /></>),
};

"use client";
// The format bar's line glyphs, drawn like the kit's icons (24-unit box, 1.75 stroke, round caps).
import type { ReactNode } from "react";

function Glyph({ children, size = 14 }: { children: ReactNode; size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

export const DocGlyph = {
  AlignLeft: () => <Glyph><path d="M4 6h16M4 10h10M4 14h16M4 18h10" /></Glyph>,
  AlignCenter: () => <Glyph><path d="M4 6h16M7 10h10M4 14h16M7 18h10" /></Glyph>,
  AlignRight: () => <Glyph><path d="M4 6h16M10 10h10M4 14h16M10 18h10" /></Glyph>,
  AlignJustify: () => <Glyph><path d="M4 6h16M4 10h16M4 14h16M4 18h16" /></Glyph>,
  Bullets: () => (
    <Glyph>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="0.9" fill="currentColor" />
      <circle cx="4.5" cy="12" r="0.9" fill="currentColor" />
      <circle cx="4.5" cy="18" r="0.9" fill="currentColor" />
    </Glyph>
  ),
  Numbered: () => (
    <Glyph>
      <path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1v5M3.8 15.2c.4-.7 2.6-.8 2.3.6-.2.8-2.4 2-2.4 2.7h2.6" />
    </Glyph>
  ),
  Checklist: () => (
    <Glyph>
      <path d="M11 7h9M11 17h9M3.5 7l1.6 1.6L8 5.5" />
      <rect x="3.5" y="14" width="4.5" height="4.5" rx="0.8" />
    </Glyph>
  ),
  Link: () => (
    <Glyph>
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </Glyph>
  ),
  Rule: () => <Glyph><path d="M3 12h18" /></Glyph>,
  Image: () => (
    <Glyph>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="m5 18 5-5 3.5 3.5 2.5-2.5 3 3" />
    </Glyph>
  ),
  Find: () => (
    <Glyph>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5 5" />
    </Glyph>
  ),
};

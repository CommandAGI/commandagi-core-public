"use client";
// The decks editor's line glyphs (tools, alignment, arrange), drawn like the kit's icons: 24-unit box, 1.75 stroke.
import type { ReactNode } from "react";

function Glyph({ children, size = 15 }: { children: ReactNode; size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

export const DeckGlyph = {
  Select: () => <Glyph><path d="M5 3.5 18 11l-6 1.6-2.6 5.9z" /></Glyph>,
  Text: () => <Glyph><path d="M5 6V4.5h14V6M12 4.5v15M9 19.5h6" /></Glyph>,
  Rect: () => <Glyph><rect x="4" y="5" width="16" height="14" rx="1" /></Glyph>,
  Ellipse: () => <Glyph><ellipse cx="12" cy="12" rx="8.5" ry="7" /></Glyph>,
  Triangle: () => <Glyph><path d="M12 4.5 20.5 19h-17z" /></Glyph>,
  Line: () => <Glyph><path d="M4.5 19.5 19.5 4.5" /></Glyph>,
  Image: () => (
    <Glyph>
      <rect x="3.5" y="5" width="17" height="14" rx="1.5" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="m20.5 16-5-5-8 8" />
    </Glyph>
  ),
  AlignLeft: () => <Glyph><path d="M4 3v18M8 7h10v4H8zM8 14h6v4H8z" /></Glyph>,
  AlignHCenter: () => <Glyph><path d="M12 3v18M6 7h12v4H6zM8.5 14h7v4h-7z" /></Glyph>,
  AlignRight: () => <Glyph><path d="M20 3v18M6 7h10v4H6zM10 14h6v4h-6z" /></Glyph>,
  AlignTop: () => <Glyph><path d="M3 4h18M7 8h4v10H7zM14 8h4v6h-4z" /></Glyph>,
  AlignVMiddle: () => <Glyph><path d="M3 12h18M7 6h4v12H7zM14 8.5h4v7h-4z" /></Glyph>,
  AlignBottom: () => <Glyph><path d="M3 20h18M7 6h4v10H7zM14 10h4v6h-4z" /></Glyph>,
  DistributeH: () => <Glyph><path d="M3 4v16M21 4v16M8.5 8h3v8h-3zM12.5 8h3v8h-3z" /></Glyph>,
  DistributeV: () => <Glyph><path d="M4 3h16M4 21h16M8 8.5h8v3H8zM8 12.5h8v3H8z" /></Glyph>,
  Front: () => (
    <Glyph>
      <rect x="3.5" y="3.5" width="11" height="11" rx="1" strokeDasharray="2 2" />
      <rect x="9.5" y="9.5" width="11" height="11" rx="1" fill="currentColor" fillOpacity={0.25} />
    </Glyph>
  ),
  Back: () => (
    <Glyph>
      <rect x="9.5" y="9.5" width="11" height="11" rx="1" strokeDasharray="2 2" />
      <rect x="3.5" y="3.5" width="11" height="11" rx="1" fill="currentColor" fillOpacity={0.25} />
    </Glyph>
  ),
  Group: () => (
    <Glyph>
      <rect x="3" y="3" width="18" height="18" rx="1.5" strokeDasharray="2.5 2" />
      <rect x="7" y="7" width="5" height="5" />
      <rect x="12" y="12" width="5" height="5" />
    </Glyph>
  ),
  Lock: () => (
    <Glyph>
      <rect x="5" y="11" width="14" height="9" rx="1.5" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </Glyph>
  ),
  Duplicate: () => (
    <Glyph>
      <rect x="8" y="8" width="12" height="12" rx="1.5" />
      <path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" />
    </Glyph>
  ),
  Trash: () => <Glyph><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5h10L18 7M9 7V4h6v3" /></Glyph>,
  TextLeft: () => <Glyph size={13}><path d="M4 6h16M4 10h10M4 14h16M4 18h10" /></Glyph>,
  TextCenter: () => <Glyph size={13}><path d="M4 6h16M7 10h10M4 14h16M7 18h10" /></Glyph>,
  TextRight: () => <Glyph size={13}><path d="M4 6h16M10 10h10M4 14h16M10 18h10" /></Glyph>,
  TextJustify: () => <Glyph size={13}><path d="M4 6h16M4 10h16M4 14h16M4 18h16" /></Glyph>,
  Bold: () => <span className="text-[12px] font-bold">B</span>,
  Italic: () => <span className="font-serif text-[12.5px] italic">I</span>,
  Underline: () => <span className="text-[12px] underline">U</span>,
};

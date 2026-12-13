"use client";
/**
 * THE READING VIEW: the pages in a scroll (one page, or two side by side), each drawn crisp at the device's pixel
 * ratio when it comes near the view and dropped when it leaves, with pdf.js's text layer over it (select, copy) and
 * an overlay the app fills (find hits, marks, form inputs, a drag's preview). The overlay turns pointer gestures into
 * PDF points: the app decides what a click, a drag, a stroke or a line means for the tool in hand.
 *
 * A page's geometry is its pdf.js viewport at the view's scale (CSS px per point) and rotation, so a PDF point maps
 * to the screen and back the way pdf.js draws it, whatever the page's own /Rotate.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import type { Pdf, Point, Rect } from "../document.ts";
import { pdfjs, type PdfJsPage } from "../pdfjs.ts";

export type Viewport = ReturnType<PdfJsPage["getViewport"]>;
export type Layout = "scroll" | "single" | "two";
export type GestureKind = "none" | "point" | "rect" | "stroke" | "line";
export type Gesture =
  | { kind: "point"; at: Point }
  | { kind: "rect"; rect: Rect }
  | { kind: "stroke"; points: number[] }
  | { kind: "line"; from: Point; to: Point };

/** Text selected on the pages: per page the line boxes it covers (page space), its text, and where it is on screen. */
export interface TextSelection {
  parts: { page: number; rects: Rect[] }[];
  text: string;
  box: { top: number; left: number; width: number; height: number };
}

export interface ScrollRequest {
  page: number;
  /** A point's height on the page (a bookmark's top), page space. */
  top?: number | null;
  /** A rect to bring into view (a find hit), page space. */
  rect?: Rect;
  seq: number;
}

export const TEXT_LAYER_CSS = `
.pdf-page{position:relative;flex:none;background:#fff;box-shadow:0 1px 2px rgb(0 0 0 / .18),0 0 0 1px rgb(0 0 0 / .06)}
.pdf-page .pdf-canvas{position:absolute;inset:0}
.pdf-page canvas{display:block;width:100%;height:100%}
.pdf-dark .pdf-page{background:#1c1c1c}
.pdf-dark .pdf-page canvas{filter:invert(.92) hue-rotate(180deg)}
.pdf-text{position:absolute;inset:0;overflow:clip;line-height:1;text-align:initial;transform-origin:0 0;z-index:0;
  --min-font-size:1;--text-scale-factor:calc(var(--total-scale-factor) * var(--min-font-size));--min-font-size-inv:calc(1 / var(--min-font-size))}
.pdf-text,.pdf-text :is(span,br){-webkit-user-select:text;user-select:text}
.pdf-text :is(span,br){color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%}
.pdf-text > :not(.markedContent),.pdf-text .markedContent span:not(.markedContent){z-index:1;--font-height:0;font-size:calc(var(--text-scale-factor) * var(--font-height));
  --scale-x:1;--rotate:0deg;transform:rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv))}
.pdf-text .markedContent{display:contents}
.pdf-text ::selection{background:color-mix(in srgb, var(--accent, #3b82f6) 32%, transparent)}
.pdf-text .endOfContent{display:block;position:absolute;inset:100% 0 0;z-index:0;cursor:default;user-select:none}
.pdf-overlay{position:absolute;inset:0;z-index:2}
.pdf-hand .pdf-text span{cursor:grab}
@media print{body.pdf-printing > :not(.pdf-print){display:none!important}.pdf-print img{display:block;width:100%;page-break-after:always;break-after:page}}
`;

/** A rect in page space → its box in the page's CSS pixels. */
export function boxOf(vp: Viewport, r: Rect): { left: number; top: number; width: number; height: number } {
  const [a, b, c, d] = vp.convertToViewportRectangle(r) as [number, number, number, number];
  return { left: Math.min(a, c), top: Math.min(b, d), width: Math.abs(c - a), height: Math.abs(d - b) };
}
/** A CSS-pixel point on a page → page space. */
export const pdfPoint = (vp: Viewport, x: number, y: number): Point => vp.convertToPdfPoint(x, y) as Point;
/** A page-space point → CSS pixels on the page. */
export const screenPoint = (vp: Viewport, p: Point): [number, number] => vp.convertToViewportPoint(p[0], p[1]) as [number, number];

function normalized(a: Point, b: Point): Rect {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

// ── thumbnails ─────────────────────────────────────────────────────────────────────────────────────────────────────

const thumbs = new WeakMap<Pdf, Map<string, Promise<string>>>();
/** A page drawn small, as an image URL; one per version, page, width and rotation. */
export function thumbnail(pdf: Pdf, index: number, width: number, rotate = 0): Promise<string> {
  let m = thumbs.get(pdf);
  if (!m) thumbs.set(pdf, (m = new Map()));
  const key = `${index}:${width}:${rotate}`;
  let p = m.get(key);
  if (!p) {
    p = (async () => {
      const page = await pdf.page(index);

      const v = page.getViewport({ scale: 1, rotation: (page.rotate + rotate) % 360 });
      const canvas = document.createElement("canvas");
      await pdf.render(index, canvas, { scale: (width * Math.min(2, window.devicePixelRatio || 1)) / v.width, rotate });
      return canvas.toDataURL("image/png");
    })();
    m.set(key, p);
  }
  return p;
}

/** A page's thumbnail, drawn when it comes into view. */
export function PageThumb({ pdf, index, width, rotate = 0, className }: { pdf: Pdf; index: number; width: number; rotate?: number; className?: string }) {
  const el = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [ratio, setRatio] = useState(1.294);
  useEffect(() => {
    // A version read before the page list caught up may not have this page.
    if (index >= pdf.pageCount) return;
    let alive = true;
    void pdf.page(index).then((p) => {
      const v = p.getViewport({ scale: 1, rotation: (p.rotate + rotate) % 360 });
      if (alive) setRatio(v.height / v.width);
    });
    const node = el.current;
    if (!node) return;
    const seen = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        seen.disconnect();
        void thumbnail(pdf, index, width, rotate).then((s) => alive && setSrc(s));
      }
    }, { rootMargin: "300px" });
    seen.observe(node);
    return () => {
      alive = false;
      seen.disconnect();
    };
  }, [pdf, index, width, rotate]);
  return (
    <span ref={el} className={className} style={{ display: "block", width, height: Math.round(width * ratio), background: "#fff" }}>
      {src && <img src={src} alt="" draggable={false} style={{ display: "block", width: "100%", height: "100%" }} />}
    </span>
  );
}

// ── one page ───────────────────────────────────────────────────────────────────────────────────────────────────────

function PageView({
  pdf,
  index,
  vp,
  rotation,
  layers,
  root,
  gesture,
  onGesture,
  children,
}: {
  pdf: Pdf;
  index: number;
  vp: Viewport;
  rotation: number;
  layers: Record<string, boolean> | null;
  root: RefObject<HTMLDivElement | null>;
  gesture: GestureKind;
  onGesture: (page: number, g: Gesture) => void;
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const layersKey = layers ? JSON.stringify(layers) : "";

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const seen = new IntersectionObserver((es) => setNear(es.some((e) => e.isIntersecting)), { root: root.current, rootMargin: "900px 0px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [root]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    if (!near) {
      el.replaceChildren();
      return;
    }
    let cancelled = false;
    // A zoom drag changes the scale many times: draw once it rests; the last drawing stretches meanwhile.
    const timer = setTimeout(async () => {
      try {
        const canvas = document.createElement("canvas");
        const dpr = window.devicePixelRatio || 1;
        await pdf.render(index, canvas, { scale: vp.scale * dpr, rotate: rotation, ...(layers ? { layers } : {}) });
        if (cancelled) return;
        const text = document.createElement("div");
        text.className = "pdf-text";
        text.style.setProperty("--total-scale-factor", String(vp.scale));
        const layer = new pdfjs.TextLayer({ textContentSource: await pdf.textContent(index), container: text, viewport: vp });
        await layer.render();
        if (cancelled) return;
        el.replaceChildren(canvas, text);
      } catch (e) {
        // A version closed while it drew (an edit replaced it): the next version draws.
        if (!cancelled && !/destroyed|Transport/i.test(String(e))) throw e;
      }
    }, el.childElementCount ? 140 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near, pdf, index, vp, rotation, layersKey]);

  // The gesture in progress, in the page's CSS pixels: a ref for the logic (a click's release can come before React
  // draws the press), state for the preview.
  const [drag, setDrag] = useState<{ from: [number, number]; points: number[]; to: [number, number] } | null>(null);
  const live = useRef<{ from: [number, number]; points: number[]; to: [number, number] } | null>(null);
  const local = (e: ReactPointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as [number, number];
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (gesture === "none" || e.button !== 0 || e.target !== e.currentTarget) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = local(e);
    live.current = { from: p, to: p, points: [...p] };
    setDrag(live.current);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = live.current;
    if (!d) return;
    const p = local(e);
    live.current = { ...d, to: p, points: gesture === "stroke" ? [...d.points, ...p] : d.points };
    setDrag(live.current);
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = live.current;
    if (!d) return;
    live.current = null;
    setDrag(null);
    const p = local(e);
    const far = Math.hypot(p[0] - d.from[0], p[1] - d.from[1]) > 4;
    const at = pdfPoint(vp, ...d.from), to = pdfPoint(vp, ...p);
    if (gesture === "point" || !far) {
      if (gesture !== "stroke") onGesture(index, { kind: "point", at });
      return;
    }
    if (gesture === "rect") onGesture(index, { kind: "rect", rect: normalized(at, to) });
    else if (gesture === "line") onGesture(index, { kind: "line", from: at, to });
    else if (gesture === "stroke") {
      const pts = [...d.points, ...p];
      const out: number[] = [];
      for (let i = 0; i + 1 < pts.length; i += 2) out.push(...pdfPoint(vp, pts[i]!, pts[i + 1]!));
      onGesture(index, { kind: "stroke", points: out });
    }
  };

  const preview = drag && (
    <svg aria-hidden style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", overflow: "visible" }}>
      {gesture === "rect" && (
        <rect
          x={Math.min(drag.from[0], drag.to[0])}
          y={Math.min(drag.from[1], drag.to[1])}
          width={Math.abs(drag.to[0] - drag.from[0])}
          height={Math.abs(drag.to[1] - drag.from[1])}
          fill="color-mix(in srgb, var(--accent, #3b82f6) 12%, transparent)"
          stroke="var(--accent, #3b82f6)"
          strokeDasharray="4 3"
        />
      )}
      {gesture === "line" && <line x1={drag.from[0]} y1={drag.from[1]} x2={drag.to[0]} y2={drag.to[1]} stroke="var(--accent, #3b82f6)" strokeWidth={2} />}
      {gesture === "stroke" && <polyline points={drag.points.join(" ")} fill="none" stroke="var(--accent, #3b82f6)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );

  return (
    <div ref={box} className="pdf-page" data-page={index + 1} style={{ width: Math.round(vp.width), height: Math.round(vp.height) }}>
      <div ref={host} className="pdf-canvas" />
      <div
        className="pdf-overlay"
        data-gesture={gesture}
        style={{ pointerEvents: gesture === "none" ? "none" : "auto", cursor: gesture === "none" ? undefined : "crosshair", touchAction: gesture === "none" ? undefined : "none" }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => ((live.current = null), setDrag(null))}
      >
        {children}
        {preview}
      </div>
    </div>
  );
}

// ── the scroll ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Line boxes from a selection's client rects: rects on one line join; the empty ones go. */
function lineBoxes(rects: DOMRect[]): DOMRect[] {
  const out: DOMRect[] = [];
  for (const r of rects) {
    if (r.width < 1 || r.height < 1) continue;
    const same = out.find((o) => Math.abs(o.top - r.top) < r.height * 0.5 && Math.abs(o.bottom - r.bottom) < r.height * 0.5 && r.left <= o.right + 6 && r.right >= o.left - 6);
    if (same) {
      const x0 = Math.min(same.left, r.left), y0 = Math.min(same.top, r.top), x1 = Math.max(same.right, r.right), y1 = Math.max(same.bottom, r.bottom);
      out[out.indexOf(same)] = new DOMRect(x0, y0, x1 - x0, y1 - y0);
    } else out.push(r);
  }
  return out;
}

export function Viewer({
  pdf,
  scale,
  rotation,
  layout,
  dark,
  layers,
  current,
  onCurrent,
  scrollTo,
  scroller,
  gesture,
  hand,
  onGesture,
  onTextSelect,
  overlay,
  onViewports,
}: {
  pdf: Pdf;
  /** CSS px per point. */
  scale: number;
  rotation: number;
  layout: Layout;
  dark: boolean;
  layers: Record<string, boolean> | null;
  current: number;
  onCurrent: (page: number) => void;
  scrollTo: ScrollRequest | null;
  scroller: RefObject<HTMLDivElement | null>;
  gesture: GestureKind;
  hand: boolean;
  onGesture: (page: number, g: Gesture) => void;
  onTextSelect: (s: TextSelection | null) => void;
  overlay: (page: number, vp: Viewport) => ReactNode;
  onViewports?: (vps: Viewport[]) => void;
}) {
  const [vps, setVps] = useState<Viewport[] | null>(null);
  useEffect(() => {
    let alive = true;
    void Promise.all([...Array(pdf.pageCount).keys()].map((i) => pdf.page(i).then((p) => p.getViewport({ scale, rotation: (p.rotate + rotation) % 360 })))).then(
      (v) => {
        if (!alive) return;
        setVps(v);
        onViewports?.(v);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf, scale, rotation]);

  // Where the reader is: the page at the top third of the view, and how far into it, so a zoom keeps the place.
  const anchor = useRef({ page: current, frac: 0 });
  const pageEl = (i: number) => scroller.current?.querySelector<HTMLElement>(`.pdf-page[data-page="${i + 1}"]`) ?? null;
  const topOf = (el: HTMLElement) => {
    const s = scroller.current!;
    return el.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop;
  };
  const reported = useRef(current);
  const onScroll = () => {
    const s = scroller.current;
    if (!s || layout === "single") return;
    const line = s.scrollTop + s.clientHeight * 0.3;
    let at = 0;
    for (const el of s.querySelectorAll<HTMLElement>(".pdf-page")) {
      const top = topOf(el);
      if (top <= line) {
        const i = Number(el.dataset.page) - 1;
        if (layout !== "two" || i % 2 === 0 || top < line) at = i;
        anchor.current = { page: i, frac: (s.scrollTop - top) / el.offsetHeight };
      } else break;
    }
    if (at !== reported.current) {
      reported.current = at;
      onCurrent(at);
    }
  };
  useEffect(() => {
    reported.current = current;
  }, [current]);
  const scrolled = useRef(onScroll);
  scrolled.current = onScroll;
  useEffect(() => {
    const s = scroller.current;
    if (!s) return;
    let frame = 0;
    const on = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => scrolled.current());
    };
    s.addEventListener("scroll", on, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      s.removeEventListener("scroll", on);
    };
  }, [scroller]);

  // A new scale or rotation: the same place stays at the top.
  const shape = `${scale}:${rotation}:${layout}`;
  const lastShape = useRef(shape);
  useLayoutEffect(() => {
    if (!vps || lastShape.current === shape) return;
    lastShape.current = shape;
    const s = scroller.current, el = pageEl(anchor.current.page);
    if (s && el && layout !== "single") s.scrollTop = topOf(el) + anchor.current.frac * el.offsetHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vps]);

  // A request to show a page (the navigator, a bookmark, a find hit).
  useLayoutEffect(() => {
    if (!scrollTo || !vps) return;
    const s = scroller.current, el = pageEl(scrollTo.page), vp = vps[scrollTo.page];
    if (!s || !el || !vp) return;
    const top = topOf(el);
    if (scrollTo.rect) {
      const b = boxOf(vp, scrollTo.rect);
      const y = top + b.top;
      if (y < s.scrollTop + 40 || y + b.height > s.scrollTop + s.clientHeight - 40) s.scrollTop = y - s.clientHeight / 3;
      const x = el.offsetLeft + b.left;
      if (x < s.scrollLeft || x + b.width > s.scrollLeft + s.clientWidth) s.scrollLeft = x - 40;
    } else if (typeof scrollTo.top === "number") s.scrollTop = top + screenPoint(vp, [0, scrollTo.top])[1] - 16;
    else s.scrollTop = top - 16;
    anchor.current = { page: scrollTo.page, frac: 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTo?.seq, vps]);

  // The hand: drag the view.
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const handDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = scroller.current;
    if (!hand || !s || e.button !== 0) return;
    e.preventDefault();
    pan.current = { x: e.clientX, y: e.clientY, left: s.scrollLeft, top: s.scrollTop };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const handMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = scroller.current, p = pan.current;
    if (!s || !p) return;
    s.scrollLeft = p.left - (e.clientX - p.x);
    s.scrollTop = p.top - (e.clientY - p.y);
  };

  // Text selected with the pointer: the line boxes per page, in page space.
  const readSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !vps) return onTextSelect(null);
    const range = sel.getRangeAt(0);
    const s = scroller.current;
    if (!s || !s.contains(range.commonAncestorContainer)) return onTextSelect(null);
    const rects = lineBoxes([...range.getClientRects()]);
    const parts: TextSelection["parts"] = [];
    for (const el of s.querySelectorAll<HTMLElement>(".pdf-page")) {
      const i = Number(el.dataset.page) - 1, vp = vps[i];
      const pb = el.getBoundingClientRect();
      if (!vp) continue;
      const mine = rects.filter((r) => r.top + r.height / 2 >= pb.top && r.top + r.height / 2 <= pb.bottom && r.left + r.width / 2 >= pb.left && r.left + r.width / 2 <= pb.right);
      if (!mine.length) continue;
      parts.push({ page: i, rects: mine.map((r) => normalized(pdfPoint(vp, r.left - pb.left, r.top - pb.top), pdfPoint(vp, r.right - pb.left, r.bottom - pb.top))) });
    }
    const text = sel.toString().trim();
    if (!parts.length || !text) return onTextSelect(null);
    const b = range.getBoundingClientRect();
    onTextSelect({ parts, text, box: { top: b.top, left: b.left, width: b.width, height: b.height } });
  };

  if (!vps) return null;
  const pageOf = (i: number) => (
    <PageView key={i} pdf={pdf} index={i} vp={vps[i]!} rotation={rotation} layers={layers} root={scroller} gesture={hand ? "none" : gesture} onGesture={onGesture}>
      {overlay(i, vps[i]!)}
    </PageView>
  );
  // A version with more pages draws them once their sizes are read: until then the pages measured are the ones drawn.
  const count = Math.min(pdf.pageCount, vps.length);
  const all = [...Array(count).keys()];
  const rows: number[][] = layout === "single" ? [[Math.min(current, count - 1)]] : layout === "two" ? all.filter((i) => i % 2 === 0).map((i) => (i + 1 < count ? [i, i + 1] : [i])) : all.map((i) => [i]);
  const rowStyle: CSSProperties = { display: "flex", gap: 12, justifyContent: "center", alignItems: "flex-start", minWidth: "min-content", margin: "0 auto" };
  return (
    <div
      className={`${dark ? "pdf-dark " : ""}${hand ? "pdf-hand " : ""}flex min-w-min flex-col items-center gap-3 px-6 py-5`}
      onPointerDown={handDown}
      onPointerMove={handMove}
      onPointerUp={(e) => {
        if (pan.current) {
          pan.current = null;
          e.currentTarget.releasePointerCapture?.(e.pointerId);
          return;
        }
        setTimeout(readSelection, 0);
      }}
      onKeyUp={(e) => (e.shiftKey ? setTimeout(readSelection, 0) : undefined)}
      style={{ cursor: hand ? "grab" : undefined }}
    >
      {rows.map((r) => (
        <div key={r.join("-")} style={rowStyle}>
          {r.map(pageOf)}
        </div>
      ))}
    </div>
  );
}

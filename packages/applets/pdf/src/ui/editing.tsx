"use client";
/**
 * EDIT A PDF (Acrobat's Edit text & images; printcraft's edit_text_ui): the page's own paragraphs and images are
 * outlined where the pointer is. Click a paragraph to edit its words in place (Ctrl+Enter, a click elsewhere on the
 * page or Done applies them, Escape cancels); its Format section (font, size, colour, alignment) is in the right dock
 * while it is open. Click an image to select it: drag to move, drag a corner to resize (its proportions kept), Delete
 * removes it, Replace is in its section. A paragraph drags by its frame. Each change is one engine edit of the page's
 * content stream (undo).
 *
 * On a `.pdf.tsx` the code names pages, not the text in them: Edit a PDF adds text boxes there.
 */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ColorField, FieldRow, IconAction, Inspector, InspectorSection, NumberField, SegmentedField, SelectField } from "@commandagi/appkit-ui/studio/creative";
import type { Pdf, Rect, Rgb } from "../document.ts";
import { pageObjects, type Align, type ImageObject, type PageObject, type TextBlock, type TextEdit } from "../objects.ts";
import type { Family } from "../unicode.ts";
import { Icon } from "./icons.tsx";
import { boxOf, pdfPoint, type Viewport } from "./Viewer.tsx";
import { ModeBar, type ModeDeps, type ModeView } from "./tasks.tsx";
import { useTranslations } from "../messages";
import { cn, hexOf, pill, rectAround, rgbOf, type AppCtx } from "./app.ts";

/** An object of a page, in the version it was picked in (an edit renumbers the page's objects). */
type Picked = { page: number; id: string; pdf: Pdf | null };

/** The page's objects, read once per version and page. */
function useObjects(pdf: Pdf | null) {
  const cache = useRef<{ pdf: Pdf | null; pages: Map<number, PageObject[] | "loading"> }>({ pdf: null, pages: new Map() });
  const [, bump] = useState(0);
  if (cache.current.pdf !== pdf) cache.current = { pdf, pages: new Map() };
  return (page: number): PageObject[] | null => {
    const c = cache.current;
    const got = c.pages.get(page);
    if (got && got !== "loading") return got;
    if (!got && pdf) {
      c.pages.set(page, "loading");
      void pageObjects(pdf, page).then(
        (os) => cache.current.pdf === pdf && (c.pages.set(page, os), bump((n) => n + 1)),
        () => cache.current.pdf === pdf && (c.pages.set(page, []), bump((n) => n + 1)),
      );
    }
    return null;
  };
}

const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

export function useEdit(ctx: AppCtx, on: boolean, deps: ModeDeps): ModeView {
  const { edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const content = edits.content;
  const objectsOf = useObjects(on && content ? ctx.pdf : null);
  const [image, setImage] = useState<{ bytes: Uint8Array; type: "png" | "jpeg"; aspect: number } | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [editing, setEditing] = useState<(Picked & { draft: string }) | null>(null);
  /** The Format section's choices that are not read back from the page (underline, spacing, scale), for the paragraph open. */
  const [extras, setExtras] = useState<TextEdit>({});
  // After a change the page is read again and its objects renumbered: the one that took the old one's place.
  const [follow, setFollow] = useState<{ page: number; rect: Rect; text?: string; edit: boolean; from: Pdf | null } | null>(null);
  useEffect(() => {
    if (!on) (setPicked(null), setEditing(null), setImage(null));
  }, [on]);
  const objOf = (p: Picked | null) => (p && p.pdf === ctx.pdf ? objectsOf(p.page)?.find((o) => o.id === p.id) ?? null : null);
  const current = objOf(editing ?? picked);
  useEffect(() => {
    // The version the change made: not the one it was made on.
    if (!follow || ctx.pdf === follow.from) return;
    if ((editing && editing.pdf === ctx.pdf) || (picked && picked.pdf === ctx.pdf)) return setFollow(null);
    const os = objectsOf(follow.page);
    if (!os) return;
    const best = os
      .filter((o) => (follow.text !== undefined ? o.kind === "text" : o.kind === "image"))
      .map((o) => ({ o, score: (o.kind === "text" && o.text === follow.text ? 1e9 : 0) + overlap(o.rect, follow.rect) }))
      .sort((a, b) => b.score - a.score)[0];
    setFollow(null);
    if (!best || best.score <= 0) return;
    if (follow.edit && best.o.kind === "text") setEditing({ page: follow.page, id: best.o.id, draft: best.o.text, pdf: ctx.pdf });
    else setPicked({ page: follow.page, id: best.o.id, pdf: ctx.pdf });
  });

  const pickImage = async (then: (im: { bytes: Uint8Array; type: "png" | "jpeg"; aspect: number }) => void) => {
    const [f] = await ctx.pick({ title: t("edit.addImage"), accept: [".png", ".jpg", ".jpeg"] });
    if (!f) return;
    const type = /\.png$/i.test(f.name) ? "png" : "jpeg";
    const url = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: `image/${type}` }));
    const img = new Image();
    img.onload = () => {
      then({ bytes: f.bytes, type, aspect: img.width / img.height });
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const change = async (page: number, block: TextBlock, edit: TextEdit, keepEditing: boolean) => {
    if (!content) return;
    const text = edit.text ?? block.text;
    if (!text.trim()) {
      await ctx.run(t("edit.delete"), () => content.remove(page, [block.id]));
      setEditing(null);
      return;
    }
    const from = ctx.pdf;
    const r = await ctx.run(t("edit.editText"), () => content.editText(page, block.id, edit));
    if (r?.substituted) ctx.notify(t("edit.substituted", { font: r.font }));
    // What was open on the version edited closes; something picked on the new version meanwhile stays.
    setEditing((e) => (e && e.pdf === from ? null : e));
    if (r !== undefined) setFollow({ page, rect: block.rect, text: text.replace(/\s+/g, " ").trim(), edit: keepEditing, from });
  };
  // A paragraph is applied once: the editor's blur and the next click both ask, in the same moment.
  const open = useRef(editing);
  open.current = editing;
  const commit = (keep = false) => {
    const e = open.current;
    open.current = null;
    const b = objOf(e);
    if (!e || !b || b.kind !== "text") return setEditing(null);
    if (e.draft === b.text) return setEditing(keep ? e : null);
    void change(e.page, b, { ...extras, text: e.draft }, keep);
  };
  const move = (page: number, o: PageObject, to: Rect) => {
    if (!content) return;
    setEditing(null);
    const from = ctx.pdf;
    void ctx.run(t("edit.move"), () => content.move(page, [{ id: o.id, to }])).then(() => setFollow({ page, rect: to, ...(o.kind === "text" ? { text: o.text } : {}), edit: false, from }));
  };
  const remove = (page: number, o: PageObject) => {
    if (!content) return;
    setPicked(null);
    setEditing(null);
    void ctx.run(t("edit.delete"), () => content.remove(page, [o.id]));
  };
  /** Turn or mirror an image in its frame; the engine writes the matrix into the page's content. */
  const turn = (page: number, o: ImageObject, deg: number, flip?: "x" | "y") => {
    if (!content) return;
    const from = ctx.pdf;
    const label = deg > 0 ? t("edit.rotateRight") : deg < 0 ? t("edit.rotateLeft") : flip === "y" ? t("edit.flipY") : t("edit.flipX");
    void ctx.run(label, () => content.move(page, [{ id: o.id, to: o.rect, ...(deg ? { turn: deg } : {}), ...(flip ? { flip } : {}) }])).then(() => setFollow({ page, rect: o.rect, edit: false, from }));
  };
  const replace = (page: number, o: ImageObject) =>
    void pickImage((im) => {
      const from = ctx.pdf;
      void ctx.run(t("edit.replace"), () => content!.replaceImage(page, o.id, im)).then(() => setFollow({ page, rect: o.rect, edit: false, from }));
    });

  // The selected thing's section in the right dock. A pick by hand brings the dock forward; one that follows an edit
  // only shows the section (bringing the dock forward redraws the shell, which would drop a drag begun meanwhile).
  const sel = editing ?? picked;
  const byHand = useRef(false);
  const shownTab = useRef<string | null>(null);
  useEffect(() => {
    const key = current ? `${sel?.page}:${sel?.id}` : null;
    if (key && shownTab.current !== key) (byHand.current ? deps.openRight : deps.showRight)("object");
    byHand.current = false;
    shownTab.current = key;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, sel?.page]);

  const format = current && sel && content ? (
    current.kind === "text" ? (
      <FormatSection
        key={`${sel.page}:${current.id}`}
        ctx={ctx}
        block={current}
        extra={extras}
        onChange={(edit) => {
          const next = { ...extras, ...edit };
          setExtras(next);
          void change(sel.page, current, { text: editing?.draft ?? current.text, ...next }, true);
        }}
        onDelete={() => remove(sel.page, current)}
      />
    ) : (
      <ImageSection ctx={ctx} image={current} onReplace={() => replace(sel.page, current)} onTurn={(deg, flip) => turn(sel.page, current, deg, flip)} onDelete={() => remove(sel.page, current)} />
    )
  ) : null;

  return {
    tool: "select",
    escape: () => {
      if (editing) return (setEditing(null), true);
      if (picked) return (setPicked(null), true);
      if (image) return (setImage(null), ctx.setTool("select"), true);
      return false;
    },
    gesture: (page, g) => {
      if (!image) return false;
      const rect = g.kind === "rect" ? g.rect : g.kind === "point" ? rectAround(g.at, 160, 160 / image.aspect) : null;
      if (!rect) return false;
      const im = image;
      setImage(null);
      ctx.setTool("select");
      const from = ctx.pdf;
      void ctx.run(t("edit.addImage"), () => (content ? content.addImage(page, rect, im) : edits.annotate(page, { type: "stamp", rect, image: { bytes: im.bytes, type: im.type }, name: "Image" }, "Image"))).then(() => content && setFollow({ page, rect, edit: false, from }));
      return true;
    },
    overlay: content
      ? (page, vp) => {
          // A tool that places something takes the page; the objects wait under it.
          const os = ctx.tool === "select" ? objectsOf(page) : null;
          if (!os) return null;
          return (
            <ContentLayer
              objects={os}
              vp={vp}
              picked={sel?.page === page && sel.pdf === ctx.pdf ? sel.id : null}
              editing={editing?.page === page && editing.pdf === ctx.pdf ? editing : null}
              onPick={(o) => ((byHand.current = true), o.kind === "text" && o.editable ? (commit(), setExtras({}), setPicked(null), setEditing({ page, id: o.id, draft: o.text, pdf: ctx.pdf })) : (commit(), setEditing(null), setPicked({ page, id: o.id, pdf: ctx.pdf })))}
              onDraft={(draft) => setEditing((e) => (e ? { ...e, draft } : e))}
              onCommit={() => commit()}
              onCancel={() => setEditing(null)}
              onMove={(o, to) => move(page, o, to)}
              onDelete={(o) => remove(page, o)}
              onClear={() => (commit(), setPicked(null))}
            />
          );
        }
      : undefined,
    ...(format ? { right: { id: "object", label: current!.kind === "text" ? t("edit.format") : t("edit.image"), icon: current!.kind === "text" ? "text" : "image", content: format } } : {}),
    bar: (
      <ModeBar ctx={ctx} title={t("hub.edit")} onPrimary={() => (commit(), ctx.setMode(null))}>
        <button type="button" className={pill} onClick={() => (commit(), ctx.setTool("textbox"))}>
          <Icon name="textbox" size={13} />
          {t("edit.addText")}
        </button>
        {(content || edits.files) && (
          <button type="button" className={pill} onClick={() => void pickImage((im) => (setImage(im), ctx.setTool("stamp")))}>
            <Icon name="image" size={13} />
            {image ? t("edit.placeImage") : t("edit.addImage")}
          </button>
        )}
        <button type="button" className={pill} onClick={() => (commit(), ctx.operate("headerFooter"))}>
          <Icon name="headerFooter" size={13} />
          {ctx.label("headerFooter")}
        </button>
      </ModeBar>
    ),
  };
}

/** The outlines of the page's objects, the one picked with its handles, and the paragraph being edited. */
function ContentLayer({
  objects,
  vp,
  picked,
  editing,
  onPick,
  onDraft,
  onCommit,
  onCancel,
  onMove,
  onDelete,
  onClear,
}: {
  objects: PageObject[];
  vp: Viewport;
  picked: string | null;
  editing: { id: string; draft: string } | null;
  onPick: (o: PageObject) => void;
  onDraft: (text: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  onMove: (o: PageObject, to: Rect) => void;
  onDelete: (o: PageObject) => void;
  onClear: () => void;
}) {
  return (
    <>
      {/* A press on the page outside every object lets go of the one picked. */}
      <span style={{ position: "absolute", inset: 0, pointerEvents: picked || editing ? "auto" : "none" }} onPointerDown={onClear} />
      {objects.map((o) =>
        editing?.id === o.id && o.kind === "text" ? (
          <TextEditor key={o.id} block={o} vp={vp} draft={editing.draft} onDraft={onDraft} onCommit={onCommit} onCancel={onCancel} onMove={(to) => onMove(o, to)} />
        ) : (
          <ObjectBox key={o.id} o={o} vp={vp} picked={picked === o.id} onPick={() => onPick(o)} onMove={(to) => onMove(o, to)} onDelete={() => onDelete(o)} />
        ),
      )}
    </>
  );
}

const PAD = 2;
type Drag = { x: number; y: number; dx: number; dy: number; corner: number | null };

/** The drag of an object or one of its corners → its new box on screen (a corner keeps the proportions). */
function draggedBox(b: { left: number; top: number; width: number; height: number }, d: Drag | null) {
  if (!d) return b;
  if (d.corner === null) return { ...b, left: b.left + d.dx, top: b.top + d.dy };
  // Corners 0..3: top-left, top-right, bottom-right, bottom-left; the opposite one stays.
  const sx = d.corner === 0 || d.corner === 3 ? -1 : 1, sy = d.corner === 0 || d.corner === 1 ? -1 : 1;
  const k = Math.max(0.05, Math.max((b.width + sx * d.dx) / b.width, (b.height + sy * d.dy) / b.height));
  const w = b.width * k, h = b.height * k;
  return { left: sx < 0 ? b.left + b.width - w : b.left, top: sy < 0 ? b.top + b.height - h : b.top, width: w, height: h };
}
const toPdfRect = (vp: Viewport, b: { left: number; top: number; width: number; height: number }): Rect => {
  const [x0, y0] = pdfPoint(vp, b.left, b.top + b.height), [x1, y1] = pdfPoint(vp, b.left + b.width, b.top);
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
};

function useDrag(onMove: (to: Rect) => void, vp: Viewport, box: { left: number; top: number; width: number; height: number }) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const live = useRef<Drag | null>(null);
  const start = (e: ReactPointerEvent, corner: number | null) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    live.current = { x: e.clientX, y: e.clientY, dx: 0, dy: 0, corner };
    setDrag(live.current);
  };
  const moveTo = (e: ReactPointerEvent) => {
    if (!live.current) return;
    live.current = { ...live.current, dx: e.clientX - live.current.x, dy: e.clientY - live.current.y };
    setDrag(live.current);
  };
  /** → true when it was a drag (and the move is sent). */
  const end = (): boolean => {
    const d = live.current;
    live.current = null;
    setDrag(null);
    if (!d || Math.hypot(d.dx, d.dy) < 3) return false;
    onMove(toPdfRect(vp, draggedBox(box, d)));
    return true;
  };
  return { drag, start, moveTo, end };
}

const outline = (on: "hover" | "picked" | null): CSSProperties => (on === "picked" ? { outline: "1.5px solid var(--accent)", outlineOffset: 0 } : on === "hover" ? { outline: "1px solid color-mix(in srgb, var(--accent) 70%, transparent)" } : {});

function ObjectBox({ o, vp, picked, onPick, onMove, onDelete }: { o: PageObject; vp: Viewport; picked: boolean; onPick: () => void; onMove: (to: Rect) => void; onDelete: () => void }) {
  const raw = boxOf(vp, o.rect);
  const b = { left: raw.left - PAD, top: raw.top - PAD, width: raw.width + 2 * PAD, height: raw.height + 2 * PAD };
  const { drag, start, moveTo, end } = useDrag(onMove, vp, b);
  const [hover, setHover] = useState(false);
  const shown = draggedBox(b, drag);
  const self = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (picked) self.current?.focus({ preventScroll: true });
  }, [picked]);
  const nudge = (e: ReactKeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1;
    const d = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] } as Record<string, [number, number]>)[e.key];
    if (d) {
      e.preventDefault();
      onMove([o.rect[0] + d[0], o.rect[1] + d[1], o.rect[2] + d[0], o.rect[3] + d[1]]);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      onDelete();
    } else if (e.key === "Enter" && o.kind === "text") onPick();
  };
  const title = o.kind === "text" ? o.text.slice(0, 80) : `${o.width} × ${o.height}`;
  return (
    <span
      ref={self}
      role="button"
      tabIndex={picked ? 0 : -1}
      aria-label={title}
      aria-pressed={picked}
      data-object={o.id}
      data-kind={o.kind}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onPointerDown={(e) => e.button === 0 && start(e, null)}
      onPointerMove={moveTo}
      onPointerUp={() => !end() && onPick()}
      onKeyDown={picked ? nudge : undefined}
      style={{ position: "absolute", ...shown, pointerEvents: "auto", cursor: o.kind === "text" && !picked ? "text" : "move", borderRadius: 2, ...outline(picked ? "picked" : hover || drag ? "hover" : null), ...(o.kind === "image" && (picked || hover) ? { background: "color-mix(in srgb, var(--accent) 6%, transparent)" } : {}) }}
    >
      {picked &&
        [0, 1, 2, 3].map((c) => (
          <span
            key={c}
            data-handle={c}
            onPointerDown={(e) => e.button === 0 && start(e, c)}
            onPointerMove={moveTo}
            onPointerUp={(e) => (e.stopPropagation(), end())}
            style={{ position: "absolute", width: 8, height: 8, background: "var(--panel, #fff)", border: "1.5px solid var(--accent)", left: c === 0 || c === 3 ? -4 : undefined, right: c === 1 || c === 2 ? -4 : undefined, top: c < 2 ? -4 : undefined, bottom: c >= 2 ? -4 : undefined, cursor: c === 0 || c === 2 ? "nwse-resize" : "nesw-resize" }}
          />
        ))}
    </span>
  );
}

/** The paragraph's words in an editor over it, at its size and in its kind of face; it grows with the words. */
function TextEditor({ block, vp, draft, onDraft, onCommit, onCancel, onMove }: { block: TextBlock; vp: Viewport; draft: string; onDraft: (t: string) => void; onCommit: () => void; onCancel: () => void; onMove: (to: Rect) => void }) {
  const raw = boxOf(vp, block.rect);
  const b = { left: raw.left - PAD, top: raw.top - PAD, width: raw.width + 2 * PAD, height: raw.height + 2 * PAD };
  const area = useRef<HTMLTextAreaElement>(null);
  const { drag, start, moveTo, end } = useDrag(onMove, vp, b);
  useEffect(() => {
    const a = area.current;
    if (!a) return;
    a.focus({ preventScroll: true });
    a.setSelectionRange(a.value.length, a.value.length);
    // The dock opening the Format section takes the focus as it shows: the caret comes back to the words.
    const back = setTimeout(() => {
      if (document.activeElement !== a && !document.activeElement?.closest("[data-inspector]")) a.focus({ preventScroll: true });
    }, 160);
    return () => clearTimeout(back);
  }, []);
  useEffect(() => {
    const a = area.current;
    if (!a) return;
    // One line grows to the right as words are added; a paragraph keeps its width and grows down.
    if (block.lines.length < 2) {
      a.style.width = "0px";
      a.style.width = `${Math.max(b.width, a.scrollWidth + 2)}px`;
    }
    a.style.height = "auto";
    a.style.height = `${Math.max(b.height, a.scrollHeight)}px`;
  });
  const px = block.size * vp.scale;
  const shown = draggedBox(b, drag);
  const family = block.font.mono ? "ui-monospace, monospace" : block.font.serif ? "Georgia, 'Times New Roman', serif" : "Helvetica, Arial, sans-serif";
  return (
    <span data-editing={block.id} style={{ position: "absolute", left: shown.left, top: shown.top, ...(block.lines.length > 1 ? { width: b.width } : {}), pointerEvents: "auto" }} onPointerDown={(e) => e.stopPropagation()}>
      <textarea
        ref={area}
        rows={1}
        aria-label={block.text.slice(0, 60)}
        value={draft}
        spellCheck={false}
        onChange={(e) => onDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onCancel());
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), onCommit());
        }}
        className={cn("block resize-none overflow-hidden border-0 p-0 outline-none", block.lines.length > 1 && "w-full")}
        style={{
          font: `${block.font.italic ? "italic " : ""}${block.font.bold ? "600 " : ""}${px}px/${block.lines.length > 1 && block.lines[1] ? Math.max(1, ((block.lines[0]!.rect[1] - block.lines[1]!.rect[1]) / block.size)).toFixed(2) : "1.2"} ${family}`,
          color: block.color ? hexOf(block.color) : "#000",
          background: "#fff",
          textAlign: block.align === "center" ? "center" : block.align === "right" ? "right" : "left",
          boxShadow: "0 0 0 1.5px var(--accent)",
          minHeight: b.height,
          padding: PAD,
          whiteSpace: block.lines.length > 1 ? "pre-wrap" : "pre",
          overflowWrap: "break-word",
        }}
      />
      {/* The paragraph moves by its frame's top edge, as a text frame does in a layout app. */}
      <span title="" aria-hidden onPointerDown={(e) => e.button === 0 && start(e, null)} onPointerMove={moveTo} onPointerUp={() => end()} style={{ position: "absolute", left: 0, right: 0, top: -7, height: 6, cursor: "move" }} />
    </span>
  );
}

const FAMILIES: Family[] = ["sans", "serif", "mono"];

/** Font, size, style, colour, alignment, underline, spacing and scale of the paragraph being edited (Acrobat's Format section). */
function FormatSection({ ctx, block, extra, onChange, onDelete }: { ctx: AppCtx; block: TextBlock; extra: TextEdit; onChange: (e: TextEdit) => void; onDelete: () => void }) {
  const t = useTranslations("editors.pdf.pdfApp");
  const [size, setSize] = useState(block.size);
  const [spacing, setSpacing] = useState(extra.charSpacing ?? 0);
  const [scale, setScale] = useState(extra.hScale ?? 100);
  useEffect(() => setSize(block.size), [block.size]);
  useEffect(() => setSpacing(extra.charSpacing ?? 0), [extra.charSpacing]);
  useEffect(() => setScale(extra.hScale ?? 100), [extra.hScale]);
  return (
    <Inspector label={t("edit.format")}>
      <InspectorSection
        title={t("edit.format")}
        id="format"
        actions={
          <IconAction label={t("edit.delete")} tone="danger" onClick={onDelete}>
            <Icon name="trash" size={13} />
          </IconAction>
        }
      >
        <FieldRow label={t("edit.font")}>
          <SelectField<"own" | Family> label={t("edit.font")} value="own" options={[{ value: "own", label: block.font.name.length > 22 ? `${block.font.name.slice(0, 21)}…` : block.font.name }, ...FAMILIES.map((f) => ({ value: f, label: t(`edit.families.${f}`) }))]} onChange={(v) => v !== "own" && onChange({ family: v })} />
        </FieldRow>
        <FieldRow label={t("edit.size")}>
          <NumberField aria-label={t("edit.size")} value={size} onChange={setSize} onCommit={(v) => Math.abs(v - block.size) > 0.05 && onChange({ size: v })} min={2} max={400} step={0.5} precision={1} unit="pt" />
        </FieldRow>
        <FieldRow label={t("edit.style")}>
          <IconAction label={t("edit.bold")} pressed={block.font.bold} onClick={() => onChange({ bold: !block.font.bold })}>
            <Icon name="bold" size={13} />
          </IconAction>
          <IconAction label={t("edit.italic")} pressed={block.font.italic} onClick={() => onChange({ italic: !block.font.italic })}>
            <Icon name="italic" size={13} />
          </IconAction>
          <IconAction label={t("edit.underline")} pressed={!!extra.underline} onClick={() => onChange({ underline: !extra.underline })}>
            <Icon name="underline" size={13} />
          </IconAction>
        </FieldRow>
        <FieldRow label={t("edit.charSpacing")}>
          <NumberField aria-label={t("edit.charSpacing")} value={spacing} onChange={setSpacing} onCommit={(v) => Math.abs(v - (extra.charSpacing ?? 0)) > 0.05 && onChange({ charSpacing: v })} min={-5} max={20} step={0.1} precision={1} unit="pt" />
        </FieldRow>
        <FieldRow label={t("edit.hScale")}>
          <NumberField aria-label={t("edit.hScale")} value={scale} onChange={setScale} onCommit={(v) => Math.abs(v - (extra.hScale ?? 100)) > 0.5 && onChange({ hScale: v })} min={10} max={400} step={1} precision={0} unit="%" />
        </FieldRow>
        <FieldRow label={t("edit.color")}>
          <ColorField label={t("edit.color")} value={hexOf(block.color ?? ([0, 0, 0] as Rgb))} onChange={(hex) => onChange({ color: rgbOf(hex) })} />
        </FieldRow>
        <FieldRow label={t("edit.align")}>
          <SegmentedField<Align>
            label={t("edit.align")}
            value={block.align}
            options={(["left", "center", "right"] as const).map((a) => ({ value: a, label: t(`edit.aligns.${a}`), icon: <Icon name={a === "left" ? "alignLeft" : a === "center" ? "alignCenter" : "alignRight"} size={13} /> }))}
            onChange={(a) => a !== block.align && onChange({ align: a })}
          />
        </FieldRow>
      </InspectorSection>
    </Inspector>
  );
}

function ImageSection({ ctx, image, onReplace, onTurn, onDelete }: { ctx: AppCtx; image: ImageObject; onReplace: () => void; onTurn: (deg: number, flip?: "x" | "y") => void; onDelete: () => void }) {
  const t = useTranslations("editors.pdf.pdfApp");
  const [x0, y0, x1, y1] = image.rect;
  return (
    <Inspector label={t("edit.image")}>
      <InspectorSection
        title={t("edit.image")}
        id="image"
        actions={
          <>
            <IconAction label={t("edit.replace")} onClick={onReplace}>
              <Icon name="image" size={13} />
            </IconAction>
            <IconAction label={t("edit.delete")} tone="danger" onClick={onDelete}>
              <Icon name="trash" size={13} />
            </IconAction>
          </>
        }
      >
        <FieldRow label={t("edit.position")}>
          <span className="font-mono text-[11px] tabular-nums">{`${x0.toFixed(1)}, ${y0.toFixed(1)} pt`}</span>
        </FieldRow>
        <FieldRow label={t("edit.dimensions")}>
          <span className="font-mono text-[11px] tabular-nums">{`${(x1 - x0).toFixed(1)} × ${(y1 - y0).toFixed(1)} pt`}</span>
        </FieldRow>
        <FieldRow label={t("edit.pixels")}>
          <span className="font-mono text-[11px] tabular-nums">{`${image.width} × ${image.height}`}</span>
        </FieldRow>
        <FieldRow label={t("edit.orientation")}>
          <IconAction label={t("edit.rotateLeft")} onClick={() => onTurn(-90)}>
            <Icon name="rotateCcw" size={13} />
          </IconAction>
          <IconAction label={t("edit.rotateRight")} onClick={() => onTurn(90)}>
            <Icon name="rotateCw" size={13} />
          </IconAction>
          <IconAction label={t("edit.flipX")} onClick={() => onTurn(0, "x")}>
            <Icon name="flipH" size={13} />
          </IconAction>
          <IconAction label={t("edit.flipY")} onClick={() => onTurn(0, "y")}>
            <Icon name="flipV" size={13} />
          </IconAction>
        </FieldRow>
      </InspectorSection>
    </Inspector>
  );
}

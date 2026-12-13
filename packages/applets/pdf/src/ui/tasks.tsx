"use client";
/**
 * THE TOOL HUB'S MODES (printcraft's All tools): each opens with its own options bar (the active task's settings, a
 * clear Cancel and its one primary action) and, where the task is not reading, its own canvas (organize, combine,
 * compare). Every action is an engine operation on the open version, written at once with undo; what makes a
 * new file (extract, split, combine, export) writes it beside this document.
 *
 * A mode is a hook that always runs (its state survives while another mode is open) and gives what it shows now.
 */
// @raw-canvas-ok: the signature pad draws the strokes under the pen as they are made and a typed name into a preview picture; neither is a scene of the document
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { OptionsBar, OptionField, OptionsSeparator, ThumbGrid, type Thumb } from "@commandagi/appkit-ui/studio/creative";
import { ToolOptionsBar, useToolOptions, type OperationPanelState, type Tool as DeclaredTool } from "@commandagi/appkit-ui/operations";
import { useEditorSetting } from "@commandagi/appkit-ui";
import type { Pdf, Point, Rect, Rgb } from "../document.ts";
import { openPdf } from "../document.ts";
import { STAMP_NAMES } from "../annotate.ts";
import { combinePdfs, extractPages } from "../organize.ts";
import { REDACT_TOOL, STAMP_TOOL, FIELD_TOOL, type CompressPreviewed } from "../declarations.ts";
import { compare, type Comparison } from "../compare.ts";
import { identityFromP12, identityToP12, selfSignedIdentity, signWithCertificate, type Identity } from "../certificate.ts";
import type { NewField } from "../forms.ts";
import type { SignatureMark } from "../fillsign.ts";
import { Icon, type IconName } from "./icons.tsx";
import { useEdit } from "./editing.tsx";
import { RedactConfirm, useHidden } from "./hidden.tsx";
import { PageThumb, boxOf, pdfPoint, type Gesture, type TextSelection, type Viewport } from "./Viewer.tsx";
import { useTranslations } from "../messages";
import { bytesText, cn, field, fileStem, hexOf, iconButton, pill, primary, rectAround, rgbOf, type AppCtx, type Mode, type OperationId, type Tool } from "./app.ts";

export interface ModeView {
  /** The options bar's fields (the bar adds the mode's name, Cancel and the primary action). */
  bar: ReactNode;
  /** The mode's own canvas, in place of the pages. */
  canvas?: ReactNode;
  /** A right-dock tab of the mode's own (the redaction marks, the changes found). */
  right?: { id: string; label: string; icon: string; content: ReactNode; dot?: boolean };
  overlay?: (page: number, vp: Viewport) => ReactNode;
  /** A pointer gesture on a page with the mode's tool in hand; true when the mode took it. */
  gesture?: (page: number, g: Gesture) => boolean;
  /** Text selected on the pages; true when the mode took it. */
  text?: (s: TextSelection) => boolean;
  /** The tool the mode puts in the hand when it opens. */
  tool?: Tool;
  /** Escape: let go of what the mode holds (a selection, an edit); true when it held something. */
  escape?: () => boolean;
}

export interface ModeTool {
  tool: DeclaredTool<any>;
  value: object;
  onChange: (option: string, value: unknown) => void;
  icons?: Record<string, Record<string, ReactNode>>;
}

/**
 * The mode's name, its fields, and at the right Cancel and its one primary action (or Done). With `tool`, the options
 * the pointer tool declares come first (ToolOptionsBar: each a settings.json key), then the mode's own fields.
 */
export function ModeBar({ ctx, title, children, primaryLabel, onPrimary, primaryDisabled, onCancel, status, tool }: { ctx: AppCtx; title: string; children?: ReactNode; primaryLabel?: string; onPrimary?: () => void; primaryDisabled?: boolean; onCancel?: () => void; status?: ReactNode; tool?: ModeTool }) {
  const t = useTranslations("editors.pdf.pdfApp");
  const lead = (
    <>
      <span className="text-text-strong shrink-0 text-[12px] font-semibold" data-mode-title="">
        {title}
      </span>
      <OptionsSeparator />
    </>
  );
  const end = (
    <>
      <span className="min-w-2 flex-1" />
      {status && <span className="text-text-soft shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums" data-mode-status="">{status}</span>}
      {onCancel && (
        <button type="button" className={pill} onClick={onCancel}>
          {t("cancel")}
        </button>
      )}
      <button type="button" className={cn(pill, onPrimary && primary)} disabled={primaryDisabled || !!ctx.busy} onClick={onPrimary ?? (() => ctx.setMode(null))}>
        {primaryLabel ?? t("done")}
      </button>
    </>
  );
  if (tool)
    return (
      <ToolOptionsBar tool={tool.tool} value={tool.value} onChange={tool.onChange} {...(tool.icons ? { icons: tool.icons } : {})} lead={lead}>
        {children}
        {end}
      </ToolOptionsBar>
    );
  return (
    <OptionsBar label={title}>
      {lead}
      {children}
      {end}
    </OptionsBar>
  );
}

/** A modal card over the app (a choice that needs more than a row). */
export function Dialog({ title, children, footer, onClose, wide }: { title: string; children: ReactNode; footer: ReactNode; onClose: () => void; wide?: boolean }) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = card.current?.querySelector<HTMLElement>("input, textarea, select, button[data-autofocus]");
    first?.focus();
  }, []);
  return (
    <div className="absolute inset-0 z-[70] grid place-items-center bg-black/30 p-4" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === "Escape") (e.stopPropagation(), onClose());
        }}
        className={cn("border-line bg-panel shadow-pop flex max-h-[90%] flex-col overflow-hidden rounded-md border", wide ? "w-[min(640px,96%)]" : "w-[min(460px,96%)]")}
      >
        <header className="text-text-strong flex h-10 shrink-0 items-center px-4 text-[13px] font-semibold">{title}</header>
        <div className="min-h-0 overflow-y-auto px-4 pb-3 text-[12px]">{children}</div>
        <footer className="border-line flex shrink-0 items-center justify-end gap-2 border-t px-4 py-2.5">{footer}</footer>
      </div>
    </div>
  );
}

const Seg = <T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; icon?: IconName }[]; onChange: (v: T) => void; label: string }) => (
  <span role="radiogroup" aria-label={label} className="border-line inline-flex h-6 shrink-0 overflow-hidden rounded-sm border">
    {options.map((o) => (
      <button
        key={o.value}
        type="button"
        role="radio"
        aria-checked={o.value === value}
        title={o.label}
        aria-label={o.label}
        onClick={() => onChange(o.value)}
        className={cn("inline-flex items-center gap-1 px-2 text-[11.5px]", o.value === value ? "bg-accent-soft text-text-strong" : "text-text-soft hover:bg-panel-3")}
      >
        {o.icon ? <Icon name={o.icon} size={13} /> : null}
        {o.icon ? null : o.label}
      </button>
    ))}
  </span>
);

const small = cn(field, "h-6 w-auto");

// ── signature ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SavedSignature {
  mark: SignatureMark;
  /** Width over height, for its box on the page. */
  aspect: number;
  /** What it looks like (an image URL) in a menu. */
  preview: string;
}

/** Type, draw or pick a picture of a signature (printcraft's "Create signature"). */
export function SignatureDialog({ ctx, initials, onDone, onClose }: { ctx: AppCtx; initials: boolean; onDone: (s: SavedSignature) => void; onClose: () => void }) {
  const t = useTranslations("editors.pdf.pdfApp");
  const [tab, setTab] = useState<"type" | "draw" | "image">("type");
  const [text, setText] = useState("");
  const [style, setStyle] = useState<"script" | "serif" | "sans">("script");
  const [image, setImage] = useState<{ bytes: Uint8Array; type: "png" | "jpeg"; url: string; aspect: number } | null>(null);
  const strokes = useRef<number[][]>([]);
  const pad = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(0);
  const W = 440, H = 140;
  const font = style === "script" ? "italic 44px 'Times New Roman', serif" : style === "serif" ? "40px 'Times New Roman', serif" : "italic 38px Helvetica, Arial, sans-serif";

  const redraw = () => {
    const c = pad.current;
    if (!c) return;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, W, H);
    g.strokeStyle = "#0d1a59";
    g.lineWidth = 2.5;
    g.lineCap = g.lineJoin = "round";
    for (const s of strokes.current) {
      g.beginPath();
      for (let i = 0; i + 1 < s.length; i += 2) {
        const x = s[i]! * W, y = (1 - s[i + 1]!) * H;
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      }
      g.stroke();
    }
  };
  const drawing = useRef(false);
  const point = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height];
  };

  const pickImage = async () => {
    const [f] = await ctx.pick({ title: t("sign.pickImage"), accept: [".png", ".jpg", ".jpeg"] });
    if (!f) return;
    const type = /\.png$/i.test(f.name) ? "png" : "jpeg";
    const url = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: `image/${type}` }));
    const img = new Image();
    img.onload = () => setImage({ bytes: f.bytes, type, url, aspect: img.width / img.height });
    img.src = url;
  };

  const use = () => {
    if (tab === "type") {
      if (!text.trim()) return;
      const c = document.createElement("canvas");
      c.width = W;
      c.height = H;
      const g = c.getContext("2d")!;
      g.font = font;
      g.fillStyle = "#0d1a59";
      const w = Math.min(W - 20, g.measureText(text).width);
      g.fillText(text, (W - w) / 2, H * 0.65, W - 20);
      onDone({ mark: { kind: "typed", text: text.trim(), style }, aspect: Math.max(1.5, Math.min(6, (w + 30) / (H * 0.6))), preview: c.toDataURL() });
    } else if (tab === "draw") {
      if (!strokes.current.length) return;
      // The strokes' box becomes the signature's own space (0..1), so the picture fills its box on the page.
      const xs = strokes.current.flatMap((s) => s.filter((_, i) => i % 2 === 0)), ys = strokes.current.flatMap((s) => s.filter((_, i) => i % 2 === 1));
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const w = Math.max(0.02, x1 - x0), h = Math.max(0.02, y1 - y0);
      const norm = strokes.current.map((s) => s.map((v, i) => Math.round((i % 2 ? (v - y0) / h : (v - x0) / w) * 1000) / 1000));
      onDone({ mark: { kind: "drawn", strokes: norm }, aspect: (w * W) / (h * H), preview: pad.current!.toDataURL() });
    } else if (image) onDone({ mark: { kind: "image", bytes: image.bytes, type: image.type }, aspect: image.aspect, preview: image.url });
  };

  useEffect(redraw, [tab]);
  const ready = tab === "type" ? !!text.trim() : tab === "draw" ? drawn > 0 : !!image;
  const tabs: { value: "type" | "draw" | "image"; label: string }[] = [
    { value: "type", label: t("sign.type") },
    { value: "draw", label: t("sign.draw") },
    ...(ctx.edits.files ? [{ value: "image" as const, label: t("sign.image") }] : []),
  ];
  return (
    <Dialog
      title={initials ? t("sign.createInitials") : t("sign.createSignature")}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={pill} onClick={onClose}>
            {t("cancel")}
          </button>
          <button type="button" className={cn(pill, primary)} disabled={!ready} onClick={use}>
            {t("sign.use")}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Seg label={t("sign.how")} value={tab} options={tabs} onChange={setTab} />
        {tab === "type" && (
          <>
            <input aria-label={initials ? t("sign.yourInitials") : t("sign.yourName")} placeholder={initials ? t("sign.yourInitials") : t("sign.yourName")} value={text} onChange={(e) => setText(e.target.value)} className={field} />
            <Seg label={t("sign.style")} value={style} onChange={setStyle} options={[{ value: "script", label: t("sign.script") }, { value: "serif", label: t("sign.serif") }, { value: "sans", label: t("sign.sans") }]} />
            <div className="border-line grid h-[110px] place-items-center rounded-sm border bg-white" style={{ font, color: "#0d1a59" }}>
              {text || " "}
            </div>
          </>
        )}
        {tab === "draw" && (
          <>
            <canvas
              ref={pad}
              width={W}
              height={H}
              aria-label={t("sign.drawHere")}
              data-signature-pad=""
              className="border-line w-full cursor-crosshair touch-none rounded-sm border bg-white"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drawing.current = true;
                strokes.current.push(point(e));
                redraw();
              }}
              onPointerMove={(e) => {
                if (!drawing.current) return;
                strokes.current.at(-1)!.push(...point(e));
                redraw();
              }}
              onPointerUp={() => {
                drawing.current = false;
                setDrawn((n) => n + 1);
              }}
            />
            <div className="flex items-center justify-between">
              <span className="text-muted">{t("sign.drawHere")}</span>
              <button type="button" className={pill} onClick={() => ((strokes.current = []), setDrawn(0), redraw())}>
                {t("sign.clear")}
              </button>
            </div>
          </>
        )}
        {tab === "image" && (
          <div className="flex flex-col items-start gap-2">
            <button type="button" className={pill} onClick={() => void pickImage()}>
              {t("sign.pickImage")}
            </button>
            {image && <img src={image.url} alt="" className="border-line max-h-[110px] rounded-sm border bg-white" />}
          </div>
        )}
      </div>
    </Dialog>
  );
}

// ── the modes ──────────────────────────────────────────────────────────────────────────────────────────────────────

const STAMP_RGB: Rgb = [0.15, 0.3, 0.65];

export interface ModeDeps {
  /** The saved signature and initials (held in memory only), and how to make one. */
  signature: SavedSignature | null;
  initials: SavedSignature | null;
  askSignature(initials: boolean): void;
  /** Open the redaction confirmation, the certificate dialogs … (a node over the app). */
  setDialog(node: ReactNode | null): void;
  /** The checks of the document's signatures, after a signing. */
  verify(): void;
  openRight(id: string): void;
  /** Show a dock tab without bringing the dock forward. */
  showRight(id: string): void;
}

export function useModes(ctx: AppCtx, active: Mode | null, deps: ModeDeps): Partial<Record<Mode, ModeView>> {
  return {
    organize: useOrganize(ctx, active === "organize"),
    combine: useCombine(ctx, active === "combine"),
    redact: useRedact(ctx, active === "redact", deps),
    prepare: usePrepare(ctx, active === "prepare"),
    stamp: useStamp(ctx),
    certificate: useCertificate(ctx, active === "certificate", deps),
    compare: useCompare(ctx, active === "compare"),
    fillsign: useFillSign(ctx, deps),
    edit: useEdit(ctx, active === "edit", deps),
    hidden: useHidden(ctx, active === "hidden"),
  };
}

// organize ───────────────────────────────────────────────────────────────────────────────────────────────────────────

function useOrganize(ctx: AppCtx, on: boolean): ModeView {
  const { pdf, info, edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [selected, setSelected] = useState<string[]>([]);
  const [size, setSize] = useState(132);
  useEffect(() => {
    if (!on) setSelected([]);
  }, [on]);
  useEffect(() => setSelected((s) => s.filter((id) => Number(id) < (pdf?.pageCount ?? 0))), [pdf]);
  const pages = selected.map(Number).sort((a, b) => a - b);
  const after = pages.length ? pages[pages.length - 1]! + 1 : (pdf?.pageCount ?? 0);
  const insertFrom = async (at: number) => {
    const files = await ctx.pick({ title: t("organize.insertFrom"), accept: [".pdf"], multiple: true });
    let where = at;
    for (const f of files) {
      await ctx.run(t("organize.insertFrom"), () => edits.insertFrom(where, f.ref, f.bytes));
      where += (await openPdf(f.bytes)).pageCount;
    }
  };
  const insertBlank = (at: number) => {
    const p = info.pages[Math.max(0, at - 1)];
    void ctx.run(t("organize.insertBlank"), () => edits.insertBlank(at, p ? [p.width, p.height] : [612, 792]));
  };
  const extract = () =>
    void ctx.run(t("organize.extract"), async () => {
      if (!pdf) return;
      const out = await extractPages(pdf, pages);
      const name = `${fileStem(ctx.props.fileName)} ${t("organize.pagesName", { range: rangeText(pages) })}.pdf`;
      // The shell says where it wrote the file.
      await ctx.writeNew(out.bytes, name, "application/pdf");
    });
  const items: Thumb[] = pdf
    ? info.pages.filter((p) => p.index < pdf.pageCount).map((p) => ({
        id: String(p.index),
        label: p.label,
        thumb: <PageThumb pdf={pdf} index={p.index} width={size - 8} />,
      }))
    : [];
  const canvas = pdf && (
    <div className="bg-panel-2 flex h-full min-h-0 flex-col" data-organize="">
      <ThumbGrid
        label={t("organize.pages")}
        items={items}
        selected={selected}
        onSelect={setSelected}
        size={size}
        onOpen={(id) => {
          ctx.setMode(null);
          ctx.goTo(Number(id));
        }}
        onMove={(ids, index) => {
          const moving = ids.map(Number);
          setSelected([]);
          void ctx.run(t("organize.move"), () => edits.movePages(moving, index));
        }}
        selectionLabel={(n) => t("organize.selected", { count: n })}
        actions={[
          { id: "ccw", label: t("organize.rotateCcw"), icon: <Icon name="rotateCcw" size={14} />, run: () => void ctx.run(t("organize.rotateCcw"), () => edits.rotatePages(pages, -90)) },
          { id: "cw", label: t("organize.rotateCw"), icon: <Icon name="rotateCw" size={14} />, run: () => void ctx.run(t("organize.rotateCw"), () => edits.rotatePages(pages, 90)) },
          { id: "delete", label: t("organize.delete"), icon: <Icon name="trash" size={14} />, disabled: pages.length >= (pdf?.pageCount ?? 0), run: () => (setSelected([]), void ctx.run(t("organize.delete"), () => edits.deletePages(pages))) },
          { id: "blank", label: t("organize.insertBlank"), icon: <Icon name="insert" size={14} />, run: () => insertBlank(after) },
          { id: "file", label: t("organize.insertFrom"), icon: <Icon name="combine" size={14} />, run: () => void insertFrom(after) },
          { id: "extract", label: t("organize.extract"), icon: <Icon name="extract" size={14} />, disabled: !!edits.code, run: extract },
        ]}
      />
    </div>
  );
  return {
    canvas,
    bar: (
      <ModeBar ctx={ctx} title={t("hub.organize")}>
        <button type="button" className={pill} onClick={() => insertBlank(after)}>
          <Icon name="insert" size={13} />
          {t("organize.insertBlank")}
        </button>
        <button type="button" className={pill} onClick={() => void insertFrom(after)}>
          <Icon name="combine" size={13} />
          {t("organize.insertFrom")}
        </button>
        {!edits.code && (
          <button type="button" className={pill} onClick={() => ctx.operate("split")}>
            <Icon name="split" size={13} />
            {ctx.label("split")}
          </button>
        )}
        <OptionsSeparator />
        <OptionField label={t("organize.size")}>
          <input type="range" aria-label={t("organize.size")} min={88} max={240} step={4} value={size} onChange={(e) => setSize(Number(e.target.value))} className="w-24" />
        </OptionField>
      </ModeBar>
    ),
  };
}

/** "1–3, 5". */
export function rangeText(pages: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j]! + 1) j++;
    out.push(i === j ? `${pages[i]! + 1}` : `${pages[i]! + 1}–${pages[j]! + 1}`);
    i = j + 1;
  }
  return out.join(", ");
}

// combine ────────────────────────────────────────────────────────────────────────────────────────────────────────────

function useCombine(ctx: AppCtx, on: boolean): ModeView {
  const { pdf } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [files, setFiles] = useState<{ id: string; ref: string; name: string; pdf: Pdf }[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState("");
  useEffect(() => {
    if (!on || !pdf) {
      setFiles([]);
      return;
    }
    setName(`${fileStem(ctx.props.fileName)} ${t("combine.combinedName")}.pdf`);
    setFiles([{ id: "this", ref: ctx.props.fileName, name: ctx.props.fileName, pdf }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on]);
  const add = async () => {
    const picked = await ctx.pick({ title: t("combine.add"), accept: [".pdf"], multiple: true });
    const opened = await Promise.all(picked.map(async (f, i) => ({ id: `${f.ref}#${Date.now()}${i}`, ref: f.ref, name: f.name, pdf: await openPdf(f.bytes) })));
    setFiles((fs) => [...fs, ...opened]);
  };
  const run = () =>
    void ctx.run(t("combine.combine"), async () => {
      const out = await combinePdfs(files.map((f) => ({ pdf: f.pdf, name: fileStem(f.name) })));
      const target = name.trim() || `${t("combine.combinedName")}.pdf`;
      const ref = await ctx.writeNew(out.bytes, /\.pdf$/i.test(target) ? target : `${target}.pdf`, "application/pdf");
      if (ref) {
        ctx.setMode(null);
        ctx.open(ref);
      }
    });
  const total = files.reduce((n, f) => n + f.pdf.pageCount, 0);
  return {
    canvas: (
      <div className="bg-panel-2 flex h-full min-h-0 flex-col" data-combine="">
        {files.length < 2 && (
          <div className="text-text-soft flex items-center gap-3 px-4 pt-4 text-[12px]">
            <span>{t("combine.teach")}</span>
            <button type="button" className={cn(pill, primary)} onClick={() => void add()}>
              {t("combine.add")}
            </button>
          </div>
        )}
        <ThumbGrid
          label={t("combine.files")}
          items={files.map((f) => ({ id: f.id, label: f.name.split("/").pop() ?? f.name, thumb: <PageThumb pdf={f.pdf} index={0} width={140} />, badge: t("pages", { count: f.pdf.pageCount }) }))}
          selected={selected}
          onSelect={setSelected}
          size={148}
          onMove={(ids, index) =>
            setFiles((fs) => {
              const moving = fs.filter((f) => ids.includes(f.id));
              const rest = fs.filter((f) => !ids.includes(f.id));
              const at = fs.slice(0, index).filter((f) => !ids.includes(f.id)).length;
              return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
            })
          }
          selectionLabel={(n) => t("combine.selected", { count: n })}
          actions={[{ id: "remove", label: t("combine.remove"), icon: <Icon name="x" size={14} />, run: () => (setFiles((fs) => fs.filter((f) => !selected.includes(f.id))), setSelected([])) }]}
        />
      </div>
    ),
    bar: (
      <ModeBar ctx={ctx} title={t("hub.combine")} onCancel={() => ctx.setMode(null)} primaryLabel={t("combine.combine")} onPrimary={run} primaryDisabled={files.length < 2} status={t("combine.status", { files: files.length, pages: total })}>
        <button type="button" className={pill} onClick={() => void add()}>
          <Icon name="plus" size={13} />
          {t("combine.add")}
        </button>
        <OptionField label={t("combine.name")}>
          <input aria-label={t("combine.name")} value={name} onChange={(e) => setName(e.target.value)} className={cn(small, "w-56")} />
        </OptionField>
      </ModeBar>
    ),
  };
}

// redact ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface RedactionMarkView {
  id: string;
  page: number;
  rect: Rect;
  text?: string;
}

function useRedact(ctx: AppCtx, on: boolean, deps: ModeDeps): ModeView {
  const { pdf, info, edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [marks, setMarks] = useState<RedactionMarkView[]>([]);
  const [find, setFind] = useState("");
  const [look, setLook] = useToolOptions(REDACT_TOOL as DeclaredTool<{ fill: string; overlay: string }>);
  const fill = rgbOf(look.fill), overlay = look.overlay;
  const [picked, setPicked] = useState<string | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    if (!on) setMarks([]);
  }, [on]);
  const add = (ms: Omit<RedactionMarkView, "id">[]) => setMarks((m) => [...m, ...ms.map((x) => ({ ...x, id: `r${++seq.current}` }))]);
  const markAll = () =>
    void ctx.run(t("redact.markAll"), async () => {
      if (!pdf || !find.trim()) return;
      const hits = await pdf.search(find);
      add(hits.flatMap((h) => h.rects.map((rect) => ({ page: h.page, rect: pad(rect), text: find.trim() }))));
      if (!hits.length) ctx.notify(t("redact.noMatch", { query: find }));
    });
  const apply = () =>
    deps.setDialog(
      <RedactConfirm
        ctx={ctx}
        marks={marks}
        opts={{ fill, ...(overlay.trim() ? { overlayText: overlay.trim() } : {}) }}
        onClose={() => deps.setDialog(null)}
        onDone={() => {
          setMarks([]);
          ctx.setMode(null);
        }}
      />,
    );
  const label = (p: number) => info.pages[p]?.label ?? String(p + 1);
  const list = (
    <div className="flex min-h-0 flex-col" data-panel="redactions">
      {!marks.length ? (
        <div className="text-muted px-3 py-4 text-[12px] leading-relaxed">{t("redact.teach")}</div>
      ) : (
        <div className="min-h-0 overflow-y-auto py-1">
          {marks.map((m) => (
            <div key={m.id} data-redaction={m.id} onClick={() => (setPicked(m.id), ctx.goTo(m.page, { rect: m.rect }))} className={cn("flex h-7 cursor-default items-center gap-2 px-3 text-[12px]", picked === m.id ? "bg-accent-soft" : "hover:bg-panel-3")}>
              <span className="h-3 w-3 shrink-0 rounded-[1px]" style={{ background: hexOf(fill) }} />
              <span className="text-text min-w-0 flex-1 truncate">{m.text ? `“${m.text}”` : t("redact.area")}</span>
              <span className="text-muted font-mono text-[10.5px] tabular-nums">{label(m.page)}</span>
              <button type="button" aria-label={t("redact.removeMark")} title={t("redact.removeMark")} className={iconButton} onClick={(e) => (e.stopPropagation(), setMarks((ms) => ms.filter((x) => x.id !== m.id)))}>
                <Icon name="x" size={12} />
              </button>
            </div>
          ))}
          <div className="px-3 pt-1">
            <button type="button" className={pill} onClick={() => setMarks([])}>
              {t("redact.clear")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
  return {
    tool: "redact",
    right: { id: "redactions", label: t("redact.marks"), icon: "list", content: list, dot: marks.length > 0 },
    gesture: (page, g) => {
      if (g.kind === "rect") add([{ page, rect: g.rect }]);
      return g.kind === "rect" || g.kind === "point";
    },
    text: (s) => {
      add(s.parts.flatMap((p) => p.rects.map((rect) => ({ page: p.page, rect: pad(rect), text: s.text.slice(0, 60) }))));
      window.getSelection()?.removeAllRanges();
      return true;
    },
    overlay: (page, vp) =>
      marks
        .filter((m) => m.page === page)
        .map((m) => {
          const b = boxOf(vp, m.rect);
          return <span key={m.id} data-redaction-mark="" style={{ position: "absolute", ...b, outline: `1.5px solid ${picked === m.id ? "var(--accent)" : "#d33"}`, background: "rgb(220 40 40 / .18)", pointerEvents: "none" }} />;
        }),
    bar: (
      <ModeBar ctx={ctx} title={t("hub.redact")} tool={{ tool: REDACT_TOOL, value: look, onChange: (o, v) => setLook(o as "fill" | "overlay", v) }} onCancel={() => ctx.setMode(null)} primaryLabel={t("redact.apply")} onPrimary={apply} primaryDisabled={!marks.length} status={t("redact.count", { count: marks.length })}>
        <OptionField label={t("redact.find")}>
          <input aria-label={t("redact.find")} value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Enter" && markAll()} className={cn(small, "w-44")} />
        </OptionField>
        <button type="button" className={pill} disabled={!find.trim()} onClick={markAll}>
          {t("redact.markAll")}
        </button>
      </ModeBar>
    ),
  };
}

/** A find hit's box grown a little, so the glyphs' edges are inside the mark. */
const pad = ([x0, y0, x1, y1]: Rect): Rect => [x0 - 0.5, y0 - 1, x1 + 0.5, y1 + 1];

// prepare a form ─────────────────────────────────────────────────────────────────────────────────────────────────────

type FieldKind = "text" | "checkbox" | "radio" | "dropdown" | "list" | "signature";
const FIELD_SIZE: Record<FieldKind, [number, number]> = { text: [180, 22], checkbox: [14, 14], radio: [14, 14], dropdown: [140, 22], list: [140, 60], signature: [200, 50] };

/**
 * Prepare a form: pick a kind, then click or drag on the page. A radio group is built one button at a time: each click
 * with the same group name adds a button (its option is the Option field, or "Choice n"). A field on the page is
 * picked by a click; its properties show under the Form fields list.
 */
function usePrepare(ctx: AppCtx, on: boolean): ModeView {
  const { info, edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [fieldTool, setFieldTool] = useToolOptions(FIELD_TOOL as DeclaredTool<{ kind: FieldKind; required: boolean }>);
  const { kind, required } = fieldTool;
  const [name, setName] = useState("");
  const [option, setOption] = useState("");
  const [options, setOptions] = useState("");
  const base = { text: t("prepare.textName"), checkbox: t("prepare.checkboxName"), radio: t("prepare.radioName"), dropdown: t("prepare.dropdownName"), list: t("prepare.listName"), signature: t("prepare.signatureName") }[kind];
  const free = (stem: string) => {
    const names = new Set(info.fields.map((f) => f.name));
    for (let i = 1; ; i++) if (!names.has(`${stem} ${i}`)) return `${stem} ${i}`;
  };
  const next = name.trim() || free(base);
  const group = kind === "radio" ? info.fields.find((f) => f.name === next && f.type === "radio") : undefined;
  const nextOption = option.trim() || (() => {
    const have = new Set(group?.options ?? []);
    for (let i = (group?.options?.length ?? 0) + 1; ; i++) if (!have.has(t("prepare.choice", { n: i }))) return t("prepare.choice", { n: i });
  })();
  // A field's box drags to move it and its corner handle drags to resize it: both write the widget's /Rect.
  const [drag, setDrag] = useState<{ name: string; widget: number; rect: Rect } | null>(null);
  const live = useRef<{ box: DOMRect; at: Point; rect: Rect; name: string; widget: number; resize: boolean; moved: boolean; next: Rect } | null>(null);
  const startDrag = (e: ReactPointerEvent, name: string, widget: number, rect: Rect, resize: boolean, vp: Viewport) => {
    e.stopPropagation();
    ctx.setField(name);
    if (e.button !== 0) return;
    const box = (e.currentTarget as HTMLElement).closest(".pdf-page")?.getBoundingClientRect();
    if (!box) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    live.current = { box, at: pdfPoint(vp, e.clientX - box.left, e.clientY - box.top), rect, name, widget, resize, moved: false, next: rect };
    setDrag({ name, widget, rect });
  };
  const moveDrag = (e: ReactPointerEvent, vp: Viewport) => {
    const d = live.current;
    if (!d) return;
    const at = pdfPoint(vp, e.clientX - d.box.left, e.clientY - d.box.top);
    const rect: Rect = d.resize
      ? [d.rect[0], d.rect[1], Math.max(d.rect[0] + 6, Math.round(at[0] * 10) / 10), Math.max(d.rect[1] + 6, Math.round(at[1] * 10) / 10)]
      : [d.rect[0] + at[0] - d.at[0], d.rect[1] + at[1] - d.at[1], d.rect[2] + at[0] - d.at[0], d.rect[3] + at[1] - d.at[1]].map((v) => Math.round(v * 10) / 10) as Rect;
    d.next = rect;
    d.moved ||= Math.hypot(at[0] - d.at[0], at[1] - d.at[1]) > 1;
    setDrag({ name: d.name, widget: d.widget, rect });
  };
  const endDrag = () => {
    const d = live.current;
    live.current = null;
    setDrag(null);
    if (d?.moved) void ctx.run(t("prepare.moveField"), () => edits.moveField(d.name, d.widget, d.next));
  };
  return {
    tool: "field",
    overlay: on
      ? (page, vp) =>
          info.fields.flatMap((f) =>
            f.widgets
              .map((w, i) => ({ w, i }))
              .filter(({ w }) => w.page === page)
              .map(({ w, i }) => {
                const shown = drag?.name === f.name && drag.widget === i ? drag.rect : w.rect;
                return (
                  <span
                    key={`${f.name}.${i}`}
                    role="button"
                    tabIndex={-1}
                    data-field-box={f.name}
                    title={w.option ? `${f.name}: ${w.option}` : f.name}
                    aria-label={w.option ? `${f.name}: ${w.option}` : f.name}
                    onPointerDown={(e) => startDrag(e, f.name, i, w.rect, false, vp)}
                    onPointerMove={(e) => moveDrag(e, vp)}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    style={{ position: "absolute", ...boxOf(vp, shown), pointerEvents: "auto", cursor: "move", touchAction: "none", outline: ctx.field === f.name ? "2px solid var(--accent)" : "1px solid rgb(90 110 230 / .8)", background: "rgb(110 140 255 / .14)" }}
                  >
                    <span
                      data-field-handle={i}
                      aria-hidden
                      onPointerDown={(e) => startDrag(e, f.name, i, w.rect, true, vp)}
                      onPointerMove={(e) => moveDrag(e, vp)}
                      onPointerUp={(e) => (e.stopPropagation(), endDrag())}
                      onPointerCancel={endDrag}
                      style={{ position: "absolute", right: -4, bottom: -4, width: 9, height: 9, border: "1.5px solid var(--accent)", background: "var(--panel, #fff)", cursor: "nwse-resize", touchAction: "none" }}
                    />
                  </span>
                );
              }),
          )
      : undefined,
    gesture: (page, g) => {
      const size = FIELD_SIZE[kind];
      const rect = g.kind === "rect" ? g.rect : g.kind === "point" ? (([x, y]) => [x, y - size[1], x + size[0], y] as Rect)(g.at) : null;
      if (!rect) return false;
      if (kind === "radio" && group) {
        if (group.options?.includes(nextOption)) {
          ctx.notify(t("prepare.optionTaken", { option: nextOption }));
          return true;
        }
        setOption("");
        void ctx.run(t("prepare.addButton"), () => edits.addRadioOptions(next, [{ value: nextOption, page, rect }]));
        return true;
      }
      if (info.fields.some((f) => f.name === next)) {
        ctx.notify(t("prepare.taken", { name: next }));
        return true;
      }
      const opts = options.split(",").map((s) => s.trim()).filter(Boolean);
      const req = required ? { required } : {};
      const f: NewField =
        kind === "text"
          ? { type: "text", name: next, page, rect, ...req, ...(rect[3] - rect[1] > 40 ? { multiline: true } : {}) }
          : kind === "checkbox"
            ? { type: "checkbox", name: next, page, rect, ...req }
            : kind === "radio"
              ? { type: "radio", name: next, options: [{ value: nextOption, page, rect }], ...req }
              : kind === "signature"
                ? { type: "signature", name: next, page, rect }
                : { type: kind, name: next, page, rect, options: opts.length ? opts : [t("prepare.option", { n: 1 }), t("prepare.option", { n: 2 })], ...req };
      // A radio group keeps its name, so the next click adds its next button.
      if (kind === "radio") {
        setName(next);
        setOption("");
      } else setName("");
      void ctx.run(t("prepare.add"), async () => {
        await edits.addFields([f]);
        ctx.setField(next);
      });
      return true;
    },
    bar: (
      <ModeBar
        ctx={ctx}
        title={t("hub.prepare")}
        tool={{
          tool: FIELD_TOOL,
          value: fieldTool,
          onChange: (o, v) => (setFieldTool(o as "kind" | "required", v), o === "kind" && (setName(""), setOption(""))),
          icons: { kind: { text: <Icon name="form" size={13} />, checkbox: <Icon name="checkbox" size={13} />, radio: <Icon name="radio" size={13} />, dropdown: <Icon name="dropdown" size={13} />, list: <Icon name="list" size={13} />, signature: <Icon name="sign" size={13} /> } },
        }}
        status={t("prepare.count", { count: info.fields.length })}
      >
        <OptionField label={kind === "radio" ? t("prepare.group") : t("prepare.name")}>
          <input aria-label={kind === "radio" ? t("prepare.group") : t("prepare.name")} placeholder={free(base)} value={name} onChange={(e) => setName(e.target.value)} className={cn(small, "w-32")} />
        </OptionField>
        {kind === "radio" && (
          <OptionField label={t("prepare.buttonOption")}>
            <input aria-label={t("prepare.buttonOption")} placeholder={nextOption} value={option} onChange={(e) => setOption(e.target.value)} className={cn(small, "w-28")} />
          </OptionField>
        )}
        {(kind === "dropdown" || kind === "list") && (
          <OptionField label={t("prepare.options")}>
            <input aria-label={t("prepare.options")} placeholder={t("prepare.optionsHint")} value={options} onChange={(e) => setOptions(e.target.value)} className={cn(small, "w-40")} />
          </OptionField>
        )}
      </ModeBar>
    ),
  };
}

// stamp ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

function useStamp(ctx: AppCtx): ModeView {
  const { edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [stamp, setStamp] = useToolOptions(STAMP_TOOL as DeclaredTool<{ stamp: string; label: string }>);
  const name = stamp.stamp, custom = stamp.label;
  return {
    tool: "stamp",
    gesture: (page, g) => {
      const rect = g.kind === "rect" ? g.rect : g.kind === "point" ? rectAround(g.at, 150, 44) : null;
      if (!rect) return false;
      const label = custom.trim();
      void ctx.run(t("hub.stamp"), () => edits.annotate(page, { type: "stamp", rect, ...(label ? { label, name: label.replace(/\s+/g, ""), color: STAMP_RGB } : { name }), ...(ctx.author ? { author: ctx.author } : {}) }, "Stamp"));
      return true;
    },
    bar: (
      <ModeBar ctx={ctx} title={t("hub.stamp")} tool={{ tool: STAMP_TOOL, value: stamp, onChange: (o, v) => setStamp(o as "stamp" | "label", v) }}>
        <span className="text-muted shrink-0">{t("stamp.hint")}</span>
      </ModeBar>
    ),
  };
}

// certificate ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Digital IDs opened in this session: held in memory only, never written but on the person's own request. */
const identities: { id: string; label: string; identity: Identity }[] = [];

/** The host forwards a timestamp request to the authority its settings name (TSAs answer no browser: no CORS). */
const viaHost: typeof fetch = (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), "x-commandagi-window": document.querySelector<HTMLMetaElement>('meta[name="commandagi-window"]')?.content ?? "" } });
const isText = (v: unknown): v is string => typeof v === "string";

function useCertificate(ctx: AppCtx, on: boolean, deps: ModeDeps): ModeView {
  const { pdf, info } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  // The person's timestamp authority (settings.json, pdf.timestampAuthority); none is built in.
  const [authority] = useEditorSetting<string>("pdf.timestampAuthority", "", isText);
  const [stamp, setStamp] = useState(true);
  const [chosen, setChosen] = useState<string>(identities[0]?.id ?? "");
  const [, setTick] = useState(0);
  const empty = info.signatures.filter((s) => !s.signed && s.page !== null);
  const [where, setWhere] = useState<string>("box");
  const [box, setBox] = useState<{ page: number; rect: Rect } | null>(null);
  const [reason, setReason] = useState("");
  const [location, setLocation] = useState("");
  useEffect(() => {
    if (on && empty[0] && where === "box" && !box) setWhere(`field:${empty[0].field}`);
    if (!on) setBox(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, info.signatures]);
  const idOf = () => identities.find((i) => i.id === chosen)?.identity ?? null;

  const createId = () => {
    let nameV = "", email = "", org = "";
    deps.setDialog(
      <Dialog
        title={t("cert.createTitle")}
        onClose={() => deps.setDialog(null)}
        footer={
          <>
            <button type="button" className={pill} onClick={() => deps.setDialog(null)}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className={cn(pill, primary)}
              onClick={() =>
                void ctx.run(t("cert.create"), async () => {
                  if (!nameV.trim()) return;
                  const identity = await selfSignedIdentity({ name: nameV.trim(), ...(email.trim() ? { email: email.trim() } : {}), ...(org.trim() ? { organization: org.trim() } : {}) });
                  const id = `id${identities.length + 1}`;
                  identities.push({ id, label: t("cert.selfSigned", { name: nameV.trim() }), identity });
                  setChosen(id);
                  setTick((n) => n + 1);
                  deps.setDialog(null);
                })
              }
            >
              {t("cert.create")}
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-2 pt-1">
          <p className="text-text-soft leading-relaxed">{t("cert.createText")}</p>
          <label className="flex flex-col gap-1">
            {t("cert.name")}
            <input aria-label={t("cert.name")} className={field} onChange={(e) => (nameV = e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            {t("cert.email")}
            <input aria-label={t("cert.email")} className={field} onChange={(e) => (email = e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            {t("cert.organization")}
            <input aria-label={t("cert.organization")} className={field} onChange={(e) => (org = e.target.value)} />
          </label>
        </div>
      </Dialog>,
    );
  };
  const openId = async () => {
    const [f] = await ctx.pick({ title: t("cert.open"), accept: [".p12", ".pfx"] });
    if (!f) return;
    let password = "";
    deps.setDialog(
      <Dialog
        title={t("cert.passwordTitle", { name: f.name })}
        onClose={() => deps.setDialog(null)}
        footer={
          <>
            <button type="button" className={pill} onClick={() => deps.setDialog(null)}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className={cn(pill, primary)}
              onClick={() =>
                void ctx.run(t("cert.open"), async () => {
                  const identity = identityFromP12(f.bytes, password);
                  password = "";
                  const id = `id${identities.length + 1}`;
                  identities.push({ id, label: f.name, identity });
                  setChosen(id);
                  setTick((n) => n + 1);
                  deps.setDialog(null);
                })
              }
            >
              {t("cert.unlock")}
            </button>
          </>
        }
      >
        <label className="flex flex-col gap-1 pt-1">
          {t("cert.password")}
          <input type="password" autoComplete="off" aria-label={t("cert.password")} className={field} onChange={(e) => (password = e.target.value)} />
        </label>
        <p className="text-muted pt-2 leading-relaxed">{t("cert.memoryOnly")}</p>
      </Dialog>,
    );
  };
  const saveId = () => {
    const id = identities.find((i) => i.id === chosen);
    if (!id) return;
    let password = "";
    deps.setDialog(
      <Dialog
        title={t("cert.saveTitle")}
        onClose={() => deps.setDialog(null)}
        footer={
          <>
            <button type="button" className={pill} onClick={() => deps.setDialog(null)}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className={cn(pill, primary)}
              onClick={() =>
                void ctx.run(t("cert.save"), async () => {
                  if (password.length < 8) throw new Error(t("cert.passwordShort"));
                  const bytes = identityToP12(id.identity, password);
                  password = "";
                  await ctx.writeNew(bytes, `${id.label.replace(/[^\w .-]+/g, "")}.p12`, "application/x-pkcs12");
                  deps.setDialog(null);
                })
              }
            >
              {t("cert.save")}
            </button>
          </>
        }
      >
        <p className="text-text-soft pt-1 leading-relaxed">{t("cert.saveText")}</p>
        <label className="flex flex-col gap-1 pt-2">
          {t("cert.newPassword")}
          <input type="password" autoComplete="new-password" aria-label={t("cert.newPassword")} className={field} onChange={(e) => (password = e.target.value)} />
        </label>
      </Dialog>,
    );
  };
  const sign = () =>
    void ctx.run(t("cert.sign"), async () => {
      const identity = idOf();
      if (!identity || !pdf) return;
      const fieldName = where.startsWith("field:") ? where.slice(6) : null;
      await ctx.doc.apply("Sign with certificate", (p) =>
        signWithCertificate(p, {
          identity,
          ...(fieldName ? { field: fieldName } : where === "box" && box ? { page: box.page, rect: box.rect } : {}),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          ...(location.trim() ? { location: location.trim() } : {}),
          ...(authority && stamp ? { timestamp: { url: "/pdf/timestamp", fetch: viaHost } } : {}),
        }),
      );
      setBox(null);
      ctx.setMode(null);
      deps.verify();
    });
  const ready = !!idOf() && (where !== "box" || !!box);
  return {
    tool: where === "box" ? "certbox" : "select",
    gesture: (page, g) => {
      if (where !== "box") return false;
      const rect = g.kind === "rect" ? g.rect : g.kind === "point" ? rectAround(g.at, 200, 56) : null;
      if (rect) setBox({ page, rect });
      return !!rect;
    },
    overlay: (page, vp) => {
      const target = where.startsWith("field:") ? info.signatures.find((s) => s.field === where.slice(6)) : null;
      const r = box?.page === page ? box.rect : target?.page === page ? target.rect : null;
      if (!r) return null;
      return <span data-cert-box="" style={{ position: "absolute", ...boxOf(vp, r), outline: "2px solid var(--accent)", background: "color-mix(in srgb, var(--accent) 10%, transparent)", pointerEvents: "none" }} />;
    },
    bar: (
      <ModeBar ctx={ctx} title={t("hub.certificate")} onCancel={() => ctx.setMode(null)} primaryLabel={t("cert.sign")} onPrimary={sign} primaryDisabled={!ready}>
        <OptionField label={t("cert.id")}>
          {identities.length ? (
            <select aria-label={t("cert.id")} value={chosen} onChange={(e) => setChosen(e.target.value)} className={cn(small, "w-48")}>
              {identities.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-muted">{t("cert.none")}</span>
          )}
        </OptionField>
        <button type="button" className={pill} onClick={createId}>
          {t("cert.createShort")}
        </button>
        <button type="button" className={pill} onClick={() => void openId()}>
          {t("cert.open")}
        </button>
        {idOf() && (
          <button type="button" className={pill} onClick={saveId}>
            {t("cert.save")}
          </button>
        )}
        <OptionsSeparator />
        <OptionField label={t("cert.where")}>
          <select aria-label={t("cert.where")} value={where} onChange={(e) => setWhere(e.target.value)} className={cn(small, "w-44")}>
            {empty.map((s) => (
              <option key={s.field} value={`field:${s.field}`}>
                {t("cert.inField", { name: s.field })}
              </option>
            ))}
            <option value="box">{t("cert.drawBox")}</option>
            <option value="invisible">{t("cert.invisible")}</option>
          </select>
        </OptionField>
        <OptionField label={t("cert.reason")}>
          <input aria-label={t("cert.reason")} value={reason} onChange={(e) => setReason(e.target.value)} className={cn(small, "w-32")} />
        </OptionField>
        <OptionField label={t("cert.location")}>
          <input aria-label={t("cert.location")} value={location} onChange={(e) => setLocation(e.target.value)} className={cn(small, "w-28")} />
        </OptionField>
        {authority && (
          <label className="text-text-soft inline-flex shrink-0 items-center gap-1" title={authority}>
            <input type="checkbox" checked={stamp} onChange={(e) => setStamp(e.target.checked)} />
            {t("cert.timestamp")}
          </label>
        )}
      </ModeBar>
    ),
  };
}

// compare ────────────────────────────────────────────────────────────────────────────────────────────────────────────

function useCompare(ctx: AppCtx, on: boolean): ModeView {
  const { pdf } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [other, setOther] = useState<{ name: string; pdf: Pdf } | null>(null);
  const [result, setResult] = useState<Comparison | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!on) (setOther(null), setResult(null), setPicked(null));
  }, [on]);
  const choose = async () => {
    const [f] = await ctx.pick({ title: t("compare.choose"), accept: [".pdf"], exclude: ctx.props.fileName });
    if (!f) return;
    const o = { name: f.name, pdf: await openPdf(f.bytes) };
    setOther(o);
    await run(o.pdf);
  };
  const run = (older: Pdf) =>
    ctx.run(t("compare.compare"), async () => {
      if (!pdf) return;
      setResult(await compare(older, pdf, { visual: true, dpi: 40 }));
    });
  const W = 420;
  const show = (i: number) => {
    setPicked(i);
    const c = result?.changes[i];
    if (!c) return;
    for (const [side, places] of [[left, c.old], [right, c.new]] as const) {
      const p = places[0];
      if (p) side.current?.querySelector(`[data-compare-page="${p.page + 1}"]`)?.scrollIntoView({ block: "center" });
    }
  };
  const column = (doc: Pdf, which: "old" | "new", ref: RefObject<HTMLDivElement | null>) => (
    <div ref={ref} className="flex min-h-0 flex-1 flex-col items-center gap-3 overflow-y-auto p-4" data-compare-side={which}>
      {[...Array(doc.pageCount).keys()].map((i) => (
        <ComparePage
          key={i}
          pdf={doc}
          index={i}
          width={W}
          which={which}
          rects={[
            ...(result?.changes ?? []).flatMap((c, ci) => c[which].filter((p) => p.page === i).map((p) => ({ rect: p.rect, kind: c.kind, on: ci === picked }))),
            // Where the pixels differ (in the older page's space; the same place on the newer one).
            ...(result?.pages.find((p) => p.page === i)?.regions ?? []).map((rect) => ({ rect, kind: "visual", on: false })),
          ]}
        />
      ))}
    </div>
  );
  const changes = (
    <div className="min-h-0 overflow-y-auto py-1" data-panel="changes">
      {!result ? (
        <div className="text-muted px-3 py-4 text-[12px]">{t("compare.teach")}</div>
      ) : !result.changes.length ? (
        <div className="flex flex-col gap-1 px-3 py-4 text-[12px]">
          <span className="text-text">{result.identical ? t("compare.identical") : t("compare.sameText")}</span>
          {result.pages
            .filter((p) => p.changed)
            .map((p) => (
              <button key={p.page} type="button" className="text-text-soft hover:text-text text-left" onClick={() => right.current?.querySelector(`[data-compare-page="${p.page + 1}"]`)?.scrollIntoView({ block: "center" })}>
                {t("compare.pageDiffers", { page: p.page + 1, share: Math.max(1, Math.round((p.changed ?? 0) * 100)) })}
              </button>
            ))}
        </div>
      ) : (
        result.changes.map((c, i) => (
          <button key={i} type="button" data-change={c.kind} onClick={() => show(i)} className={cn("flex w-full flex-col items-start gap-0.5 px-3 py-1.5 text-left text-[12px]", picked === i ? "bg-accent-soft" : "hover:bg-panel-3")}>
            <span className="text-muted text-[11px]">
              {t(`compare.${c.kind}`)} · {t("comments.page", { page: String((c.new[0] ?? c.old[0])?.page !== undefined ? (c.new[0] ?? c.old[0])!.page + 1 : "") })}
            </span>
            {c.before && <span className="text-text line-through decoration-[color:var(--bad)]">{c.before.slice(0, 140)}</span>}
            {c.after && <span className="text-text">{c.after.slice(0, 140)}</span>}
          </button>
        ))
      )}
    </div>
  );
  return {
    canvas: (
      <div className="bg-panel-2 flex h-full min-h-0 flex-col" data-compare="">
        {!other || !pdf ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[12px]">
            <p className="text-text-soft max-w-sm text-center leading-relaxed">{t("compare.intro")}</p>
            <button type="button" className={cn(pill, primary)} onClick={() => void choose()}>
              {t("compare.choose")}
            </button>
          </div>
        ) : (
          <>
            <div className="text-text-soft flex shrink-0 text-[11.5px]">
              <span className="flex-1 truncate px-4 py-1.5">{t("compare.older", { name: other.name })}</span>
              <span className="flex-1 truncate px-4 py-1.5">{t("compare.newer", { name: ctx.props.fileName })}</span>
            </div>
            <div className="flex min-h-0 flex-1">
              {column(other.pdf, "old", left)}
              {column(pdf, "new", right)}
            </div>
          </>
        )}
      </div>
    ),
    right: { id: "changes", label: t("compare.changes"), icon: "list", content: changes, dot: !!result?.changes.length },
    bar: (
      <ModeBar ctx={ctx} title={t("hub.compare")} status={result ? t("compare.count", { count: result.changes.length }) : null}>
        <button type="button" className={pill} onClick={() => void choose()}>
          {other ? t("compare.another") : t("compare.choose")}
        </button>
      </ModeBar>
    ),
  };
}

function ComparePage({ pdf, index, width, rects, which }: { pdf: Pdf; index: number; width: number; rects: { rect: Rect; kind: string; on: boolean }[]; which: "old" | "new" }) {
  const [vp, setVp] = useState<Viewport | null>(null);
  useEffect(() => {
    if (index >= pdf.pageCount) return;
    void pdf.page(index).then((p) => {
      const v = p.getViewport({ scale: 1, rotation: p.rotate });
      setVp(p.getViewport({ scale: width / v.width, rotation: p.rotate }));
    });
  }, [pdf, index, width]);
  const tone = (kind: string) => (kind === "visual" ? "120 90 230" : which === "old" ? "220 40 40" : "30 150 70");
  return (
    <div className="relative shrink-0 shadow-sm" data-compare-page={index + 1}>
      <PageThumb pdf={pdf} index={index} width={width} />
      {vp &&
        rects.map((r, i) => (
          <span key={i} data-compare-mark={r.kind} style={{ position: "absolute", ...boxOf(vp, r.rect), background: r.kind === "visual" ? undefined : `rgb(${tone(r.kind)} / ${r.on ? 0.38 : 0.2})`, outline: r.kind === "visual" ? `1.5px dashed rgb(${tone(r.kind)})` : r.on ? `1.5px solid rgb(${tone(r.kind)})` : undefined, pointerEvents: "none" }} />
        ))}
    </div>
  );
}

// fill and sign ──────────────────────────────────────────────────────────────────────────────────────────────────────

function useFillSign(ctx: AppCtx, deps: ModeDeps): ModeView {
  const { info } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const fields = info.fields.filter((f) => f.type !== "signature" && f.type !== "button");
  return {
    tool: "select",
    bar: (
      <ModeBar ctx={ctx} title={t("hub.fillsign")} status={fields.length ? t("fill.count", { count: fields.length }) : null}>
        <span className="text-muted shrink-0">{fields.length ? t("fill.hint") : t("fill.noFields")}</span>
        <OptionsSeparator />
        <button type="button" className={pill} onClick={() => ctx.setTool("textbox")}>
          <Icon name="textbox" size={13} />
          {t("fill.addText")}
        </button>
        <button type="button" className={pill} data-sign="signature" onClick={() => (deps.signature ? ctx.setTool("sign") : deps.askSignature(false))}>
          {deps.signature ? <img src={deps.signature.preview} alt="" className="h-4 max-w-16 bg-white object-contain" /> : <Icon name="sign" size={13} />}
          {deps.signature ? t("fill.placeSignature") : t("fill.addSignature")}
        </button>
        <button type="button" className={pill} data-sign="initials" onClick={() => (deps.initials ? ctx.setTool("sign") : deps.askSignature(true))}>
          <Icon name="initials" size={13} />
          {deps.initials ? t("fill.placeInitials") : t("fill.addInitials")}
        </button>
        {(deps.signature || deps.initials) && (
          <button type="button" className={pill} onClick={() => deps.askSignature(false)}>
            {t("fill.newSignature")}
          </button>
        )}
        {!ctx.edits.code && (
          <button type="button" className={pill} onClick={() => ctx.setMode("certificate")}>
            <Icon name="certificate" size={13} />
            {t("hub.certificate")}
          </button>
        )}
      </ModeBar>
    ),
  };
}

export const MODE_ICON: Record<Mode | OperationId, IconName> = {
  export: "export",
  fillsign: "sign",
  edit: "edit",
  create: "create",
  combine: "combine",
  organize: "organize",
  comment: "comment",
  ocr: "ocr",
  protect: "protect",
  redact: "redact",
  compress: "compress",
  headerFooter: "headerFooter",
  bates: "bates",
  deleteLayer: "trash",
  mergeLayer: "combine",
  prepare: "form",
  stamp: "stamp",
  certificate: "certificate",
  compare: "compare",
  split: "split",
  hidden: "eyeOff",
  watermark: "stamp",
  transitions: "single",
};



/**
 * Compress's preview in its op panel: what the file would weigh with the values now. The panel makes it (the
 * operation's `preview`) and Apply writes that same file, so the engine compresses once.
 */
export function CompressPreview({ state }: { state: OperationPanelState }) {
  const t = useTranslations("editors.pdf.pdfApp");
  const r = (state.preview?.value as CompressPreviewed | undefined)?.report;
  return (
    <p className="text-text-soft font-mono text-[11px] tabular-nums" data-op-preview="">
      {r ? t("compress.preview", { before: bytesText(r.before), after: bytesText(r.after), saved: Math.max(0, Math.round((1 - r.after / r.before) * 100)) }) : (state.preview?.failed ?? t("compress.measuring"))}
    </p>
  );
}

"use client";
/**
 * THE RIGHT DOCK'S PANELS (the shell's icon rail, docs/regions.md): Comments, Bookmarks, Pages, Form fields, Layers,
 * Attachments and Properties. Each shows what this version holds and edits it through the app's one edit path
 * (`edits.ts`), so a reply or a moved bookmark is written into the file, or into the code of a `.pdf.tsx`.
 */
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "@cantoo/pdf-lib";
import { Inspector, InspectorEmpty, InspectorSection, FieldRow, IconAction, KitIcon } from "@commandagi/appkit-ui/studio/creative";
import { useFormatter } from "@commandagi/appkit-ui/intl";
import type { AnnotationInfo, Bookmark, Pdf } from "../document.ts";
import { pdfjs } from "../pdfjs.ts";
import { verifySignatures, type SignatureCheck } from "../certificate.ts";
import { addValidationData, type ValidationReport } from "../ltv.ts";
import { setPageLabels, type LabelRange } from "../structure.ts";
import { Icon, type IconName } from "./icons.tsx";
import { PageThumb } from "./Viewer.tsx";
import { useTranslations } from "../messages";
import { cn, pill, primary, field as input, SUBTYPE_KEY, bytesText, css, isComment, sizeText, type AppCtx } from "./app.ts";

const row = "flex min-h-7 items-center gap-2 px-[var(--rdock-inset,14px)] text-[12px]";
const muted = "text-muted";

/** An empty panel that says what would be here and how to make it. */
export function Empty({ title, text, action }: { title: string; text: string; action?: { label: string; run: () => void } }) {
  return (
    <div className="flex flex-col items-start gap-2 px-[var(--rdock-inset,14px)] py-3 text-[11.5px]" data-empty="">
      <div className="text-text font-medium">{title}</div>
      <p className={cn(muted, "leading-relaxed")}>{text}</p>
      {action && (
        <button type="button" className={pill} onClick={action.run}>
          {action.label}
        </button>
      )}
    </div>
  );
}

const ICON_OF: Record<string, IconName> = {
  note: "note",
  textbox: "textbox",
  highlight: "highlight",
  underline: "underline",
  strikeout: "strikeout",
  squiggly: "squiggly",
  draw: "draw",
  rectangle: "rectangle",
  ellipse: "ellipse",
  line: "line",
  polygon: "draw",
  polyline: "draw",
  stamp: "stamp",
  caret: "textbox",
  attachment: "paperclip",
};

type Formatter = ReturnType<typeof useFormatter>;

export function when(raw: string | null, format: Formatter): string {
  if (!raw) return "";
  const d = pdfjs.PDFDateString.toDateObject(raw);
  return d ? format.dateTime(d, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
}

// ── comments ───────────────────────────────────────────────────────────────────────────────────────────────────────

interface Thread {
  root: AnnotationInfo;
  replies: AnnotationInfo[];
  resolved: boolean;
}

export function threadsOf(annotations: AnnotationInfo[]): Thread[] {
  const comments = annotations.filter(isComment);
  const byId = new Map(comments.map((a) => [a.id, a]));
  const rootOf = (a: AnnotationInfo): AnnotationInfo => {
    let x = a;
    for (let i = 0; i < 20 && x.inReplyTo && byId.has(x.inReplyTo); i++) x = byId.get(x.inReplyTo)!;
    return x;
  };
  const threads = new Map<string, Thread>();
  for (const a of comments) if (!a.inReplyTo) threads.set(a.id, { root: a, replies: [], resolved: false });
  for (const a of comments) {
    if (!a.inReplyTo) continue;
    const t = threads.get(rootOf(a).id);
    if (t) t.replies.push(a);
  }
  for (const t of threads.values()) {
    t.replies.sort((a, b) => (a.modified ?? "").localeCompare(b.modified ?? ""));
    const states = t.replies.filter((r) => r.state);
    t.resolved = states.at(-1)?.state === "Completed";
  }
  return [...threads.values()].sort((a, b) => a.root.page - b.root.page || b.root.rect[3] - a.root.rect[3]);
}

export function CommentsPanel({ ctx, selected, onSelect, focusReply }: { ctx: AppCtx; selected: string | null; onSelect: (id: string | null) => void; focusReply: number }) {
  const { info, edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [query, setQuery] = useState("");
  const [showResolved, setShowResolved] = useState(true);
  const [draft, setDraft] = useState("");
  const threads = useMemo(() => threadsOf(info.annotations), [info.annotations]);
  const q = query.trim().toLowerCase();
  const shown = threads.filter((th) => (showResolved || !th.resolved) && (!q || [th.root, ...th.replies].some((a) => `${a.contents} ${a.author}`.toLowerCase().includes(q))));
  const pages = [...new Set(shown.map((th) => th.root.page))];
  const label = (p: number) => info.pages[p]?.label ?? String(p + 1);
  const post = () => {
    const text = draft.trim();
    if (!text || !ctx.pdf) return;
    const page = info.pages[ctx.current];
    if (!page) return;
    // A note near the page's top right corner, as printcraft's "Add a comment" puts it.
    const at: [number, number] = [page.origin[0] + page.width - 48, page.origin[1] + page.height - 56];
    void ctx.run(t("comments.add"), () => edits.annotate(ctx.current, { type: "note", at, contents: text, ...(ctx.author ? { author: ctx.author } : {}) }, "Note")).then(() => setDraft(""));
  };
  return (
    <div className="flex min-h-0 flex-col" data-panel="comments">
      <div className="flex flex-col gap-2 px-[var(--rdock-inset,14px)] pb-2 pt-2">
        <textarea
          aria-label={t("comments.addOn", { page: label(ctx.current) })}
          placeholder={t("comments.addOn", { page: label(ctx.current) })}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), post());
          }}
          rows={draft ? 3 : 1}
          className={cn(input, "h-auto resize-none py-1.5")}
        />
        {threads.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="relative min-w-0 flex-1">
              <span className="text-muted pointer-events-none absolute left-2 top-1.5">
                <KitIcon.Search size={12} />
              </span>
              <input aria-label={t("comments.search")} placeholder={t("comments.search")} value={query} onChange={(e) => setQuery(e.target.value)} className={cn(input, "pl-6")} />
            </span>
            {threads.some((th) => th.resolved) && (
              <label className="text-text-soft flex shrink-0 items-center gap-1 text-[11.5px]">
                <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
                {t("comments.showResolved")}
              </label>
            )}
          </div>
        )}
      </div>
      {!threads.length ? (
        <Empty title={t("comments.emptyTitle")} text={t("comments.emptyText")} />
      ) : (
        <div className="min-h-0 overflow-y-auto pb-3">
          {pages.map((p) => {
            const mine = shown.filter((th) => th.root.page === p);
            return (
              <section key={p} aria-label={t("comments.page", { page: label(p) })}>
                <header className="text-text-soft flex h-7 items-center justify-between px-[var(--rdock-inset,14px)] text-[11.5px] font-medium">
                  <span>{t("comments.page", { page: label(p) })}</span>
                  <span className="text-muted font-mono tabular-nums">{mine.length}</span>
                </header>
                {mine.map((th) => (
                  <ThreadView key={th.root.id} ctx={ctx} th={th} on={selected === th.root.id} onSelect={() => onSelect(th.root.id)} focusReply={selected === th.root.id ? focusReply : 0} />
                ))}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ThreadView({ ctx, th, on, onSelect, focusReply }: { ctx: AppCtx; th: Thread; on: boolean; onSelect: () => void; focusReply: number }) {
  const { edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const format = useFormatter();
  const [reply, setReply] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const box = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (on) box.current?.scrollIntoView({ block: "nearest" });
  }, [on]);
  useEffect(() => {
    if (focusReply) field.current?.focus();
  }, [focusReply]);
  const kind = SUBTYPE_KEY[th.root.subtype] ?? "note";
  const send = () => {
    const text = reply.trim();
    if (!text) return;
    void ctx.run(t("comments.reply"), () => edits.reply(th.root.id, text, ctx.author || undefined)).then(() => setReply(""));
  };
  const person = (a: AnnotationInfo) => a.author || t("comments.anonymous");
  const textOf = (a: AnnotationInfo) =>
    editing === a.id ? (
      <textarea
        autoFocus
        aria-label={t("comments.editText")}
        defaultValue={a.contents}
        rows={3}
        className={cn(input, "mt-1 h-auto resize-none py-1")}
        onKeyDown={(e) => {
          if (e.key === "Escape") setEditing(null);
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            const v = e.currentTarget.value;
            setEditing(null);
            void ctx.run(t("comments.editText"), () => edits.setText(a, v));
          }
        }}
        onBlur={() => setEditing(null)}
      />
    ) : a.contents ? (
      <p className="text-text mt-0.5 whitespace-pre-wrap break-words leading-snug">{a.contents}</p>
    ) : null;
  return (
    <article
      ref={box}
      data-thread={th.root.id}
      data-resolved={th.resolved || undefined}
      aria-label={`${t(`kinds.${kind}`)} ${person(th.root)}`}
      onClick={onSelect}
      className={cn("group mx-1.5 mb-1 rounded-sm px-2 py-2 text-[12px]", on ? "bg-accent-soft" : "hover:bg-panel-3", th.resolved && !on && "opacity-60")}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full" style={{ background: css(th.root.color, 0.22), color: "var(--text)" }}>
          <Icon name={ICON_OF[kind] ?? "note"} size={13} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <span className="text-text-strong truncate font-medium">{person(th.root)}</span>
            {th.resolved && <span className="text-muted ml-1 shrink-0 text-[10.5px]">{t("comments.resolved")}</span>}
            <span className="ml-auto flex shrink-0 items-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" style={on ? { opacity: 1 } : undefined}>
              {edits.threads(th.root.id) && (
                <button
                  type="button"
                  title={th.resolved ? t("comments.reopen") : t("comments.resolve")}
                  aria-label={th.resolved ? t("comments.reopen") : t("comments.resolve")}
                  className="text-muted hover:text-text grid h-6 w-6 place-items-center"
                  onClick={(e) => {
                    e.stopPropagation();
                    void ctx.run(t("comments.resolve"), () => edits.review(th.root.id, th.resolved ? "None" : "Completed", ctx.author || undefined));
                  }}
                >
                  <Icon name={th.resolved ? "rotateCcw" : "check"} size={13} />
                </button>
              )}
              <button type="button" title={t("comments.editText")} aria-label={t("comments.editText")} className="text-muted hover:text-text grid h-6 w-6 place-items-center" onClick={(e) => (e.stopPropagation(), setEditing(th.root.id))}>
                <Icon name="edit" size={13} />
              </button>
              <button
                type="button"
                title={t("comments.delete")}
                aria-label={t("comments.delete")}
                className="text-muted hover:text-text grid h-6 w-6 place-items-center"
                onClick={(e) => {
                  e.stopPropagation();
                  void ctx.run(t("comments.delete"), () => edits.remove([th.root.id], "Delete comment"));
                }}
              >
                <Icon name="trash" size={13} />
              </button>
            </span>
          </div>
          <div className="text-muted text-[11px]">
            {t(`kinds.${kind}`)}
            {th.root.modified ? ` · ${when(th.root.modified, format)}` : ""}
          </div>
          {textOf(th.root)}
          {th.replies.map((r) =>
            r.state ? (
              <div key={r.id} className="text-muted mt-1.5 text-[11px]" data-reply-state={r.state}>
                {r.state === "Completed" ? t("comments.resolvedBy", { name: person(r) }) : r.state === "None" ? t("comments.reopenedBy", { name: person(r) }) : t("comments.stateBy", { state: r.state, name: person(r) })}
              </div>
            ) : (
              <div key={r.id} className="border-line mt-2 border-l-2 pl-2" data-reply={r.id}>
                <div className="flex items-center gap-1">
                  <span className="text-text font-medium">{person(r)}</span>
                  <span className="text-muted text-[11px]">{when(r.modified, format)}</span>
                </div>
                {textOf(r)}
              </div>
            ),
          )}
          {(on || th.replies.length > 0) && edits.threads(th.root.id) && (
            <input
              ref={field}
              aria-label={t("comments.replyTo", { name: person(th.root) })}
              placeholder={t("comments.replyPlaceholder")}
              value={reply}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.preventDefault(), send());
              }}
              className={cn(input, "mt-2", !on && "hidden group-hover:block")}
            />
          )}
        </div>
      </div>
    </article>
  );
}

// ── bookmarks ──────────────────────────────────────────────────────────────────────────────────────────────────────

type Path = number[];
const at = (bs: Bookmark[], p: Path): Bookmark | undefined => p.reduce<Bookmark | undefined>((b, i, n) => (n === 0 ? bs[i] : b?.children[i]), undefined);
function without(bs: Bookmark[], p: Path): [Bookmark[], Bookmark] {
  const copy = structuredClone(bs);
  const parent = p.length > 1 ? at(copy, p.slice(0, -1))!.children : copy;
  const [taken] = parent.splice(p[p.length - 1]!, 1);
  return [copy, taken!];
}
function insertAt(bs: Bookmark[], parentPath: Path, index: number, b: Bookmark): Bookmark[] {
  const copy = structuredClone(bs);
  const list = parentPath.length ? at(copy, parentPath)!.children : copy;
  list.splice(index, 0, b);
  return copy;
}
const samePrefix = (a: Path, b: Path) => a.length <= b.length && a.every((x, i) => x === b[i]);

export function BookmarksPanel({ ctx }: { ctx: AppCtx }) {
  const { info, edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ from: Path; over: Path | null; where: "before" | "inside" | "after" } | null>(null);
  const tree = info.outline;
  const write = (next: Bookmark[], label: string) => ctx.run(label, () => edits.outline(next));
  // A new bookmark is named before it is written: one write, with its title.
  const [adding, setAdding] = useState<string | null>(null);
  const add = (title: string) => {
    setAdding(null);
    if (!title.trim()) return;
    const b: Bookmark = { title: title.trim(), page: ctx.current, children: [] };
    const path = selected ? selected.split(".").map(Number) : null;
    const next = path ? insertAt(tree, path.slice(0, -1), path[path.length - 1]! + 1, b) : [...structuredClone(tree), b];
    void write(next, t("bookmarks.add")).then(() => setSelected(path ? [...path.slice(0, -1), path[path.length - 1]! + 1].join(".") : String(tree.length)));
  };
  const remove = (p: Path) => void write(without(tree, p)[0], t("bookmarks.delete"));
  const rename = (p: Path, title: string) => {
    const copy = structuredClone(tree);
    const b = at(copy, p);
    if (!b || !title.trim() || b.title === title) return;
    b.title = title.trim();
    void write(copy, t("bookmarks.rename"));
  };
  const drop = () => {
    if (!drag?.over || samePrefix(drag.from, drag.over)) return setDrag(null);
    const [rest, moving] = without(tree, drag.from);
    // The target's path after the removal: an earlier sibling's removal shifts it.
    const target = [...drag.over];
    const d = drag.from.length - 1;
    if (target.length > d && samePrefix(drag.from.slice(0, -1), target.slice(0, d)) && target[d]! > drag.from[d]!) target[d]!--;
    const next = drag.where === "inside" ? insertAt(rest, target, at(rest, target)?.children.length ?? 0, moving) : insertAt(rest, target.slice(0, -1), target[target.length - 1]! + (drag.where === "after" ? 1 : 0), moving);
    setDrag(null);
    void write(next, t("bookmarks.move"));
  };
  const rows: ReactNode[] = [];
  const visit = (bs: Bookmark[], path: Path) =>
    bs.forEach((b, i) => {
      const p = [...path, i], id = p.join(".");
      const kids = b.children.length > 0, isOpen = open.has(id) || (!!b.open && !open.has(`-${id}`));
      const over = drag?.over?.join(".") === id ? drag.where : null;
      rows.push(
        <div
          key={id}
          role="treeitem"
          aria-level={p.length}
          aria-expanded={kids ? isOpen : undefined}
          aria-selected={selected === id}
          tabIndex={selected === id || (!selected && id === "0") ? 0 : -1}
          data-bookmark={b.title}
          draggable={renaming !== id}
          onDragStart={(e: DragEvent) => {
            e.dataTransfer.effectAllowed = "move";
            setDrag({ from: p, over: null, where: "after" });
          }}
          onDragOver={(e: DragEvent<HTMLDivElement>) => {
            if (!drag) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect(), y = (e.clientY - r.top) / r.height;
            setDrag({ ...drag, over: p, where: y < 0.25 ? "before" : y > 0.75 ? "after" : "inside" });
          }}
          onDrop={(e) => (e.preventDefault(), drop())}
          onDragEnd={() => setDrag(null)}
          onClick={() => {
            setSelected(id);
            if (b.page !== null) ctx.goTo(b.page, { top: b.top ?? null });
          }}
          onDoubleClick={() => setRenaming(id)}
          onKeyDown={(e: KeyboardEvent) => {
            if (renaming) return;
            if (e.key === "F2") setRenaming(id);
            else if (e.key === "Delete" || e.key === "Backspace") remove(p);
            else if (e.key === "ArrowRight" && kids) setOpen((s) => new Set([...s, id]));
            else if (e.key === "ArrowLeft" && kids) setOpen((s) => new Set([...s].filter((x) => x !== id)).add(`-${id}`));
            else if (e.key === "Enter" && b.page !== null) ctx.goTo(b.page, { top: b.top ?? null });
          }}
          className={cn(
            "relative flex h-7 cursor-default items-center gap-1 pr-2 text-[12px] outline-none",
            selected === id ? "bg-accent-soft text-text-strong" : "text-text hover:bg-panel-3",
            over === "inside" && "ring-accent ring-1 ring-inset",
          )}
          style={{ paddingLeft: 8 + (p.length - 1) * 14 }}
        >
          {over === "before" && <span aria-hidden className="bg-accent absolute inset-x-2 top-0 h-0.5" />}
          {over === "after" && <span aria-hidden className="bg-accent absolute inset-x-2 bottom-0 h-0.5" />}
          <button
            type="button"
            tabIndex={-1}
            aria-hidden={!kids}
            className={cn("text-muted grid h-5 w-4 place-items-center", !kids && "invisible")}
            onClick={(e) => {
              e.stopPropagation();
              setOpen((s) => {
                const n = new Set(s);
                if (isOpen) (n.delete(id), n.add(`-${id}`));
                else (n.add(id), n.delete(`-${id}`));
                return n;
              });
            }}
          >
            {isOpen ? <KitIcon.ChevronDown size={11} /> : <KitIcon.ChevronRight size={11} />}
          </button>
          {renaming === id ? (
            <input
              autoFocus
              aria-label={t("bookmarks.rename")}
              defaultValue={b.title}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") (rename(p, e.currentTarget.value), setRenaming(null));
                if (e.key === "Escape") setRenaming(null);
              }}
              onBlur={(e) => (rename(p, e.currentTarget.value), setRenaming(null))}
              className={input}
            />
          ) : (
            <span className={cn("min-w-0 flex-1 truncate", b.bold && "font-semibold", b.italic && "italic")}>{b.title}</span>
          )}
          {b.page !== null && renaming !== id && <span className="text-muted shrink-0 font-mono text-[10.5px] tabular-nums">{info.pages[b.page]?.label ?? b.page + 1}</span>}
        </div>,
      );
      if (kids && isOpen) visit(b.children, p);
    });
  visit(tree, []);
  const selPath = selected ? selected.split(".").map(Number) : null;
  return (
    <div className="flex min-h-0 flex-col" data-panel="bookmarks">
      <div className="bg-panel sticky top-0 z-[1] flex h-8 shrink-0 items-center gap-1 px-[var(--rdock-inset,14px)]">
        {adding === null ? (
          <IconAction label={t("bookmarks.add")} onClick={() => setAdding(t("bookmarks.untitled", { page: info.pages[ctx.current]?.label ?? String(ctx.current + 1) }))}>
            <Icon name="bookmarkAdd" size={15} />
          </IconAction>
        ) : (
          <input
            autoFocus
            aria-label={t("bookmarks.title")}
            value={adding}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") add(adding);
              if (e.key === "Escape") setAdding(null);
            }}
            className={input}
          />
        )}
        {selPath && at(tree, selPath) && (
          <button type="button" aria-label={t("bookmarks.delete")} title={t("bookmarks.delete")} className="text-muted hover:text-text ml-auto grid h-6 w-6 place-items-center" onClick={() => (remove(selPath), setSelected(null))}>
            <Icon name="trash" size={13} />
          </button>
        )}
      </div>
      {!tree.length && adding === null ? (
        <Empty title={t("bookmarks.emptyTitle")} text={t("bookmarks.emptyText")} />
      ) : (
        <div role="tree" aria-label={t("panels.bookmarks")} className="min-h-0 overflow-y-auto pb-2">
          {rows}
        </div>
      )}
    </div>
  );
}

// ── pages ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export function PagesPanel({ ctx, rotation }: { ctx: AppCtx; rotation: number }) {
  const { pdf, info } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector(`[data-thumb-page="${ctx.current + 1}"]`)?.scrollIntoView({ block: "nearest" });
  }, [ctx.current]);
  if (!pdf) return null;
  return (
    <div ref={list} className="grid min-h-0 justify-center gap-3 overflow-y-auto px-3 py-3" data-panel="pages">
      {info.pages.filter((p) => p.index < pdf.pageCount).map((p) => (
        <button key={p.index} type="button" data-thumb-page={p.index + 1} onClick={() => ctx.goTo(p.index)} aria-label={t("thumbs.go", { page: p.label })} className="flex flex-col items-center gap-1">
          <span className={cn("rounded-sm border", p.index === ctx.current ? "border-accent shadow-[0_0_0_2px_var(--accent)]" : "border-line")}>
            <PageThumb pdf={pdf} index={p.index} width={112} rotate={rotation} />
          </span>
          <span className={cn("font-mono text-[11px] tabular-nums", p.index === ctx.current ? "text-text" : "text-muted")}>{p.label}</span>
        </button>
      ))}
    </div>
  );
}

// ── attachments ────────────────────────────────────────────────────────────────────────────────────────────────────

export function AttachmentsPanel({ ctx }: { ctx: AppCtx }) {
  const { info, edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const add = async () => {
    const [file] = await ctx.pick({ title: t("attachments.add"), accept: [] });
    if (!file) return;
    await ctx.run(t("attachments.add"), () => edits.attach(file.name, file.bytes));
  };
  return (
    <div className="flex min-h-0 flex-col" data-panel="attachments">
      {edits.files && (
        <div className="flex h-8 items-center px-[var(--rdock-inset,14px)]">
          <IconAction label={t("attachments.add")} onClick={() => void add()}>
            <Icon name="attachAdd" size={15} />
          </IconAction>
        </div>
      )}
      {!info.attachments.length ? (
        <Empty title={t("attachments.emptyTitle")} text={t("attachments.emptyText")} />
      ) : (
        <div className="min-h-0 overflow-y-auto pb-2">
          {info.attachments.map((a) => (
            <div key={a.name} className={cn(row, "hover:bg-panel-3 group")} data-attachment={a.name}>
              <span className="text-text-soft">
                <Icon name="paperclip" size={13} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="text-text block truncate">{a.name}</span>
                {a.description && <span className="text-muted block truncate text-[11px]">{a.description}</span>}
              </span>
              <span className="text-muted font-mono text-[10.5px] tabular-nums">{bytesText(a.bytes.length)}</span>
              <button type="button" title={t("attachments.save")} aria-label={t("attachments.save")} className="text-muted hover:text-text grid h-6 w-6 place-items-center" onClick={() => void ctx.run(t("attachments.save"), () => ctx.writeNew(a.bytes, a.name, "application/octet-stream"))}>
                <Icon name="export" size={13} />
              </button>
              {edits.files && (
                <button type="button" title={t("attachments.remove")} aria-label={t("attachments.remove")} className="text-muted hover:text-text grid h-6 w-6 place-items-center opacity-0 group-hover:opacity-100" onClick={() => void ctx.run(t("attachments.remove"), () => edits.removeAttachment(a.name))}>
                  <Icon name="trash" size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── properties ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The fonts the pages use: name, kind, and whether the file carries it. */
async function fontsOf(pdf: Pdf): Promise<{ name: string; kind: string; embedded: boolean }[]> {
  const doc = await PDFDocument.load(pdf.bytes, { updateMetadata: false, ...(pdf.password !== undefined ? { password: pdf.password } : { ignoreEncryption: true }) });
  const seen = new Map<string, { name: string; kind: string; embedded: boolean }>();
  const text = (o: unknown) => (o instanceof PDFName ? o.decodeText() : "");
  const visit = (res: unknown, depth: number) => {
    if (!(res instanceof PDFDict) || depth > 4) return;
    const fonts = res.lookup(PDFName.of("Font"));
    if (fonts instanceof PDFDict)
      for (const [, ref] of fonts.entries()) {
        const f = doc.context.lookup(ref);
        if (!(f instanceof PDFDict)) continue;
        const name = text(f.lookup(PDFName.of("BaseFont"))) || "?";
        const kind = text(f.lookup(PDFName.of("Subtype")));
        let desc = f.lookup(PDFName.of("FontDescriptor"));
        const kids = f.lookup(PDFName.of("DescendantFonts"));
        if (!desc && kids instanceof PDFArray) {
          const kid = doc.context.lookup(kids.get(0));
          if (kid instanceof PDFDict) desc = kid.lookup(PDFName.of("FontDescriptor"));
        }
        const embedded = desc instanceof PDFDict && ["FontFile", "FontFile2", "FontFile3"].some((k) => (desc as PDFDict).has(PDFName.of(k)));
        seen.set(`${name}|${kind}`, { name: name.replace(/^[A-Z]{6}\+/, ""), kind, embedded });
      }
    const xo = res.lookup(PDFName.of("XObject"));
    if (xo instanceof PDFDict)
      for (const [, ref] of xo.entries()) {
        const x = doc.context.lookup(ref) as { dict?: unknown } | undefined;
        if (x?.dict instanceof PDFDict) visit(x.dict.lookup(PDFName.of("Resources")), depth + 1);
      }
  };
  for (const p of doc.getPages()) visit(p.node.Resources(), 0);
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const STYLES: LabelRange["style"][] = ["D", "r", "R", "a", "A"];

export function PropertiesPanel({ ctx, checks, onVerify }: { ctx: AppCtx; checks: SignatureCheck[] | null; onVerify: () => void }) {
  const { info, pdf, doc, edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [fonts, setFonts] = useState<{ name: string; kind: string; embedded: boolean }[] | null>(null);
  const [labels, setLabels] = useState<{ from: number; style: LabelRange["style"]; prefix: string; start: number }[] | null>(null);
  useEffect(() => setFonts(null), [pdf]);
  const format = useFormatter();
  if (!pdf) return null;
  const m = info.metadata;
  const meta = (key: "title" | "author" | "subject" | "keywords") => (
    <FieldRow label={t(`props.${key}`)}>
      <input
        key={`${key}:${m?.[key] ?? ""}`}
        aria-label={t(`props.${key}`)}
        defaultValue={m?.[key] ?? ""}
        onBlur={(e) => {
          const v = e.currentTarget.value;
          if (v !== (m?.[key] ?? "")) void ctx.run(t("props.edit"), () => edits.metadata({ [key]: v }));
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className={input}
      />
    </FieldRow>
  );
  const fact = (label: string, value: ReactNode) =>
    value === undefined || value === "" || value === null ? null : (
      <FieldRow label={label}>
        <span className="text-text min-w-0 truncate text-[12px]" title={typeof value === "string" ? value : undefined}>
          {value}
        </span>
      </FieldRow>
    );
  const date = (iso?: string) => (iso ? format.dateTime(iso, { dateStyle: "medium", timeStyle: "short" }) : undefined);
  const first = info.pages[ctx.current];
  const rights = info.rights;
  const perms = rights?.permissions;
  const labelRanges = () => {
    const out: { from: number; style: LabelRange["style"]; prefix: string; start: number }[] = [];
    const ls = info.labels;
    if (!ls) return [{ from: 1, style: "D" as const, prefix: "", start: 1 }];
    // Each place the labels stop counting on is a range (a guess good enough to edit).
    ls.forEach((l, i) => {
      const m2 = /^(.*?)(\d+|[ivxlcdm]+|[IVXLCDM]+|[a-z]+|[A-Z]+)?$/.exec(l) ?? [l, l, ""];
      const style: LabelRange["style"] = !m2[2] ? undefined : /^\d+$/.test(m2[2]) ? "D" : /^[ivxlcdm]+$/.test(m2[2]) ? "r" : /^[IVXLCDM]+$/.test(m2[2]) ? "R" : /^[a-z]+$/.test(m2[2]) ? "a" : "A";
      const prev = out.at(-1);
      if (!prev || prev.style !== style || prev.prefix !== (m2[1] ?? "")) out.push({ from: i + 1, style, prefix: m2[1] ?? "", start: style === "D" ? Number(m2[2]) : 1 });
    });
    return out;
  };
  return (
    <Inspector label={t("panels.properties")}>
      <InspectorSection title={t("props.description")}>
        {meta("title")}
        {meta("author")}
        {meta("subject")}
        {meta("keywords")}
        {fact(t("props.creator"), m?.creator)}
        {fact(t("props.producer"), m?.producer)}
        {fact(t("props.created"), date(m?.created))}
        {fact(t("props.modified"), date(m?.modified))}
      </InspectorSection>
      <InspectorSection title={t("props.file")}>
        {fact(t("props.name"), ctx.props.fileName)}
        {fact(t("props.size"), bytesText(pdf.bytes.length))}
        {fact(t("props.version"), m?.pdfVersion ? `PDF ${m.pdfVersion}` : undefined)}
        {fact(t("props.pages"), String(pdf.pageCount))}
        {first && fact(t("props.pageSize"), sizeText(first.width, first.height))}
      </InspectorSection>
      <InspectorSection title={t("props.labels")} defaultOpen={!!info.labels}>
        {labels ? (
          <div className="flex flex-col gap-1.5 pb-1 text-[12px]">
            {labels.map((l, i) => (
              <div key={i} className="flex items-center gap-1">
                <input aria-label={t("props.labelFrom")} type="number" min={1} max={pdf.pageCount} value={l.from} onChange={(e) => setLabels(labels.map((x, j) => (j === i ? { ...x, from: Number(e.target.value) } : x)))} className={cn(input, "w-0 flex-[2] font-mono")} />
                <select aria-label={t("props.labelStyle")} value={l.style ?? ""} onChange={(e) => setLabels(labels.map((x, j) => (j === i ? { ...x, style: (e.target.value || undefined) as LabelRange["style"] } : x)))} className={cn(input, "w-0 flex-[4]")}>
                  <option value="">{t("props.styleNone")}</option>
                  {STYLES.map((s) => (
                    <option key={s} value={s}>
                      {t(`props.style${s}`)}
                    </option>
                  ))}
                </select>
                <input aria-label={t("props.labelPrefix")} placeholder={t("props.labelPrefix")} value={l.prefix} onChange={(e) => setLabels(labels.map((x, j) => (j === i ? { ...x, prefix: e.target.value } : x)))} className={cn(input, "w-0 flex-[3]")} />
                <input aria-label={t("props.labelStart")} type="number" min={1} value={l.start} onChange={(e) => setLabels(labels.map((x, j) => (j === i ? { ...x, start: Number(e.target.value) } : x)))} className={cn(input, "w-0 flex-[2] font-mono")} />
                <IconAction label={t("props.labelRemove")} onClick={() => setLabels(labels.filter((_, j) => j !== i))}>
                  <Icon name="x" size={12} />
                </IconAction>
              </div>
            ))}
            <div className="flex items-center gap-1.5 pt-1">
              <IconAction label={t("props.labelAdd")} onClick={() => setLabels([...labels, { from: Math.min(pdf.pageCount, (labels.at(-1)?.from ?? 0) + 1), style: "D", prefix: "", start: 1 }])}>
                <KitIcon.Plus size={14} />
              </IconAction>
              <span className="flex-1" />
              <button type="button" className={pill} onClick={() => setLabels(null)}>
                {t("cancel")}
              </button>
              <button
                type="button"
                className={cn(pill, primary)}
                onClick={() => {
                  const ranges = [...labels].sort((a, b) => a.from - b.from);
                  setLabels(null);
                  void ctx.run(t("props.labels"), async () => {
                    if (doc.isCode) await doc.editCode({ ...doc.codeDoc!, labels: ranges.map((r) => ({ from: r.from, ...(r.style ? { style: r.style } : {}), ...(r.prefix ? { prefix: r.prefix } : {}), ...(r.start > 1 ? { start: r.start } : {}) })) });
                    else await doc.apply("Page labels", (p) => setPageLabels(p, ranges.map((r) => ({ from: r.from - 1, ...(r.style ? { style: r.style } : {}), ...(r.prefix ? { prefix: r.prefix } : {}), ...(r.start > 1 ? { start: r.start } : {}) }))));
                  });
                }}
              >
                {t("apply")}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 pb-1 text-[12px]">
            <span className="text-text min-w-0 flex-1 truncate font-mono text-[11px]">{info.labels ? `${info.labels[0]} … ${info.labels.at(-1)}` : t("props.labelsNone")}</span>
            <IconAction label={t("props.labelsEdit")} onClick={() => setLabels(labelRanges())}>
              <Icon name="pencil" size={13} />
            </IconAction>
          </div>
        )}
      </InspectorSection>
      <InspectorSection title={t("props.security")} defaultOpen={!!rights?.encrypted}>
        {fact(t("props.protection"), rights?.encrypted ? t("props.encrypted", { cipher: rights.cipher ?? "" }) : t("props.notEncrypted"))}
        {rights?.encrypted && fact(t("props.openedWith"), rights.owner ? t("props.ownerPassword") : t("props.userPassword"))}
        {perms && rights?.encrypted && (
          <ul className="pb-1 text-[11.5px]">
            {(["printing", "copying", "modifying", "annotating", "fillingForms", "documentAssembly", "contentAccessibility"] as const).map((k) => (
              <li key={k} className="flex h-6 items-center gap-2">
                <span className={perms[k] ? "text-text-soft" : "text-muted"}>
                  <Icon name={perms[k] ? "check" : "x"} size={12} />
                </span>
                <span className={perms[k] ? "text-text" : "text-muted"}>{t(`perms.${k}`)}</span>
              </li>
            ))}
          </ul>
        )}
      </InspectorSection>
      {info.signatures.length > 0 && (
        <InspectorSection title={t("props.signatures")} actions={
            <IconAction label={t("sig.verify")} onClick={onVerify}>
              <Icon name="certificate" size={13} />
            </IconAction>
          }>
          {info.signatures.map((s, i) => {
            const c = checks?.[i];
            return (
              <div key={s.field} className="flex flex-col gap-0.5 pb-2 text-[12px]" data-signature={s.field}>
                <div className="flex items-center gap-1.5">
                  <span className={c?.integrity === "broken" ? "text-[color:var(--bad)]" : "text-text-soft"}>
                    <Icon name={!s.signed ? "sign" : c?.integrity === "intact" ? "certificate" : c?.integrity === "broken" ? "warning" : "sign"} size={13} />
                  </span>
                  <span className="text-text font-medium">{s.signed ? s.name || s.field : t("sig.empty", { field: s.field })}</span>
                </div>
                {s.signed && <span className="text-muted text-[11px]">{[s.signedAt ? format.dateTime(s.signedAt, { dateStyle: "medium", timeStyle: "short" }) : "", s.reason, s.location].filter(Boolean).join(" · ")}</span>}
                {c && c.integrity !== "unsigned" && (
                  <span className="text-text-soft text-[11.5px]" data-integrity={c.integrity}>
                    {c.integrity === "intact" ? (c.coversWholeFile ? t("sig.intact") : t("sig.intactChanged")) : c.integrity === "broken" ? t("sig.broken") : t("sig.unsupported", { why: c.why ?? "" })}
                    {c.signer && ` ${c.signer.selfSigned ? t("sig.selfSigned") : t("sig.issuedBy", { issuer: c.signer.issuer })}${c.signer.trusted ? "" : ` ${t("sig.notTrusted")}`}`}
                  </span>
                )}
                {c?.timestamp && (
                  <span className="text-text-soft text-[11.5px]" data-timestamp={c.timestamp.intact ? "intact" : "broken"}>
                    {c.timestamp.intact ? t("sig.timestamped", { time: format.dateTime(c.timestamp.time, { dateStyle: "medium", timeStyle: "short" }), authority: c.timestamp.authority }) : t("sig.timestampBroken", { why: c.timestamp.why ?? "" })}
                  </span>
                )}
                {/* The judgement: a revoked certificate or one outside its dates is what a reader must see. */}
                {c?.validation?.revocation.status === "revoked" && (
                  <span className="text-[11.5px] text-[color:var(--bad)]" data-validation="revoked">
                    {t("sig.revoked", { at: c.validation.revocation.at ? format.dateTime(c.validation.revocation.at, { dateStyle: "medium", timeStyle: "short" }) : "" })}
                  </span>
                )}
                {c?.validation && c.validation.certificate !== "valid" && (
                  <span className="text-[11.5px] text-[color:var(--bad)]" data-validation={c.validation.certificate}>
                    {c.validation.certificate === "expired" ? t("sig.certificateExpired") : t("sig.certificateNotYetValid")}
                  </span>
                )}
              </div>
            );
          })}
          {!doc.isCode && !info.rights?.encrypted && info.signatures.some((s) => s.signed) && (
            <button
              type="button"
              className={pill}
              title={t("sig.validationHint")}
              onClick={() =>
                void ctx.run(t("sig.addValidation"), async () => {
                  let report: ValidationReport | null = null;
                  await doc.apply("Add validation data", async (p) => {
                    const r = await addValidationData(p);
                    report = r.report;
                    return r.pdf;
                  });
                  const r = report as ValidationReport | null;
                  if (r) ctx.notify(`${t("sig.validationAdded", { certs: r.certs, crls: r.crls, ocsps: r.ocsps })}${r.failed.length ? ` ${t("sig.validationFailed", { count: r.failed.length, url: r.failed[0]!.url, why: r.failed[0]!.why })}` : ""}`);
                })
              }
            >
              {t("sig.addValidation")}
            </button>
          )}
        </InspectorSection>
      )}
      <InspectorSection title={t("props.fonts")} defaultOpen={false} onOpenChange={(o) => o && !fonts && void fontsOf(pdf).then(setFonts, () => setFonts([]))}>
        {!fonts ? (
          <InspectorEmpty>{t("props.fontsReading")}</InspectorEmpty>
        ) : !fonts.length ? (
          <InspectorEmpty>{t("props.fontsNone")}</InspectorEmpty>
        ) : (
          <ul className="pb-1 text-[11.5px]">
            {fonts.map((f) => (
              <li key={`${f.name}${f.kind}`} className="flex h-6 items-center gap-2">
                <span className="text-text min-w-0 flex-1 truncate">{f.name}</span>
                <span className="text-muted shrink-0">{f.kind}</span>
                <span className="text-muted shrink-0">{f.embedded ? t("props.embedded") : t("props.notEmbedded")}</span>
              </li>
            ))}
          </ul>
        )}
      </InspectorSection>
    </Inspector>
  );
}

export async function verify(pdf: Pdf): Promise<SignatureCheck[]> {
  return verifySignatures(pdf);
}

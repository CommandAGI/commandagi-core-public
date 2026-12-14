"use client";

// DocEditor — the docs editor: a page of typed blocks (paragraph, headings, list items, to-do, quote, code, rule,
// image), each block its own contentEditable. It reads as a word processor (docs/creative-apps.md § docs and decks):
// paper sheets on a quiet ground, the format bar above them (style, B I U S, alignment, lists, link), the right dock
// as an icon rail (Properties, Outline, Pages), and the status bar (page n / N, zoom, words, the hint line). Every
// command is in Ctrl+K and the shell's palette.
//
// A page is code (`<name>.page.tsx`, `.py` or `.rs`, docs/formats.md § a workbook, a page and a deck in code): the
// file runs in the sandbox, the page it declares is the document, and each edit is written back into the file in its
// language (`../code-source.ts`) when typing pauses, where the autosave would save. A change to the file from elsewhere
// is shown. A new page starts empty and becomes a file at its first save. A markdown file (`.md`) opens here as
// itself: it is read as blocks and saved as markdown, with pasted images written as files beside it; markdown has no
// words for an alignment or a page setup, so those controls are the code's alone.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icons, cn, type DropMenuItem } from "@commandagi/ui";
import {
  blockText,
  docToHtml,
  docToMarkdown,
  externalizeImages,
  internalizeImages,
  isRelativeImagePath,
  makeBlock,
  docFromMarkdown,
  pageFontStack,
  PAPER_SIZES,
  safeLinkHref,
  sanitizeInlineHtml,
} from "@commandagi/app-docs/document";
import { ALIGNED_TYPES, type BlockAlign, type DocBlock, type DocBlockType, type DocDocument, type PageFont, type PageSetup, type Paper } from "@commandagi/app-docs/types";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { useCodeSession, useCodeWatch, type CodeSessionState, type CodeShow } from "@commandagi/appkit-ui/codeSession";
import { CodeSourceBanners } from "@commandagi/appkit-ui";
import { runInWorker } from "@commandagi/document/code";
import { CODE_PAGE, pageCode, pageFile, type DeclaredPage } from "@commandagi/app-docs/code-source";
import { docxToPage } from "../import-docx";
import { usePublishDeixisPicker, pickDomTargets } from "@commandagi/appkit-ui/editorDeixis";
import { usePublishEditorAnnotations, useEditorAnnotationsState } from "@commandagi/appkit-ui/editorAnnotations";
import { FocusFrame, ImportNotice, toast, toastError } from "@commandagi/appkit-ui";
import { LoadingScreen } from "@commandagi/appkit-ui";
import { OpPanel, OperationPanelBody, useDeclaredCommands, type PickContext, type PickSource } from "@commandagi/appkit-ui";
import type { OperationPanelState } from "@commandagi/appkit-ui/operations";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { DOCS_OPERATIONS, type DocsOperationContext } from "../operations";
import { SelectionPalette, resolveSelectionPalette, track } from "@commandagi/appkit-ui";
import {
  FieldRow,
  Inspector,
  InspectorEmpty,
  InspectorSection,
  KitIcon,
  OptionsBar,
  OptionsSeparator,
  QuickActions,
  SegmentedField,
  SelectField,
  StatusBar,
  ToolSearch,
  showShortcut,
  useCommands,
  type StudioCommand,
} from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../messages";
import { BlockView } from "./blocks";
import { DocGlyph } from "./glyphs";
import { usePagination } from "./usePagination";
import { withoutGaps } from "./sheets";
import { PrintSheets, type PrintReady } from "./PrintSheets";
import { pdfOfLayout, sheetsToPages } from "./exportPdf";
import { BETWEEN, BLOCK_GAP, printSetup } from "./printSetup";
import { createDocsSelectionPalette, type DocsSelection } from "./selectionPalette";

type LoadPhase = { phase: "loading" } | { phase: "ready" } | { phase: "error"; message: string };

/** What a page in code needs from the editor that shows it: the page shown, and how to show another. */
interface CodeLink {
  code: CodeSessionState<DocDocument, DeclaredPage>;
  doc: { current: DocDocument | null };
  show: { current: ((doc: DocDocument, why: CodeShow) => void) | null };
}

export default function DocEditor(props: EditorSurfaceProps) {
  const { fileName, url, onClose } = props;
  const t = useTranslations("editors.docs.editor");
  // A Word document opened here: read into a page, saved as a new `<stem>.page.tsx` beside it (the .docx stays).
  const docxFile = /\.docx$/i.test(fileName);

  const [load, setLoad] = useState<LoadPhase>({ phase: "loading" });
  // Where each image read from a file came from, so a save names it there again (never a copy).
  const imagePaths = useRef(new Map<string, string>());
  const [initialDoc, setInitialDoc] = useState<DocDocument | null>(null);
  const codeFile = CODE_PAGE.test(fileName);
  const docRef = useRef<DocDocument | null>(null);
  const showRef = useRef<((doc: DocDocument, why: CodeShow) => void) | null>(null);
  const adapter = useMemo(() => pageCode(stem(fileName).replace(/\.page$/i, "") || "Page", fileName), [fileName]);
  const writeSibling = props.writeSibling;
  const code = useCodeSession<DocDocument, DeclaredPage>({
    enabled: codeFile,
    fileName,
    untitled: props.untitled,
    saveNew: (text) => props.onSave(text, "text/plain"),
    nameNew: props.nameDocument,
    read: async (path) => (await props.readSibling?.(path)) ?? null,
    write: writeSibling,
    watchFile: props.watchFile,
    run: async (text) => adapter.declared(text.trim() ? await runInWorker({ path: fileName, source: text, inputs: {} }) : null),
    view: adapter.view,
    writeBack: adapter.writeBack,
    adopt: adapter.adopt,
    same: adapter.same,
    shown: () => docRef.current,
    show: (doc, _declared, why) => showRef.current?.(doc, why),
  });
  const codeRef = useRef(code);
  codeRef.current = code;
  useCodeWatch(code.session, codeFile && load.phase === "ready");

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (codeFile) {
          const opened = await codeRef.current.open();
          if (!alive) return;
          docRef.current = opened;
          setInitialDoc(opened);
          setLoad({ phase: "ready" });
          return;
        }
        const res = await fetch(url);
        if (!res.ok) throw new Error(t("error.loadFailed", { status: res.status }));
        if (docxFile) {
          const { doc: imported, losses } = docxToPage(new Uint8Array(await res.arrayBuffer()), stem(fileName));
          if (!alive) return;
          setInitialDoc(imported);
          if (losses.length) toast(t("error.docxLosses", { parts: losses.map((l) => t(`losses.${l.kind}`, { count: l.count })).join("; ") }), "info");
          setLoad({ phase: "ready" });
          return;
        }
        const text = await res.text();
        // Images the markdown names by a relative path (its own `<stem>.assets/` files) are held as data URLs
        // while editing; a save writes them back out (externalizeImages).
        const { doc: loaded, missing, known } = await internalizeImages(
          docFromMarkdown(text, stem(fileName)),
          props.readSibling ?? (async () => null),
        );
        if (!alive) return;
        if (missing.length) toastError(t("error.imagesMissing", { paths: missing.join(", ") }));
        imagePaths.current = known;
        setInitialDoc(loaded);
        setLoad({ phase: "ready" });
      } catch (err) {
        if (!alive) return;
        setLoad({ phase: "error", message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => {
      alive = false;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, codeFile, docxFile]);

  if (load.phase === "error") {
    return <ErrorShell fileName={fileName} url={url} message={load.message} onClose={onClose} />;
  }
  if (load.phase === "loading" || !initialDoc) {
    return <LoadingShell fileName={fileName} onClose={onClose} />;
  }

  return (
    <DocEditorInner
      {...props}
      canEdit={props.canEdit && (!codeFile || !!props.untitled || !!writeSibling)}
      initialDoc={initialDoc}
      imagePaths={imagePaths.current}
      codeLink={codeFile ? { code, doc: docRef, show: showRef } : null}
    />
  );
}

/** The room around the stack of sheets, in CSS px (the ground between sheets and blocks: printSetup.ts). */
const AROUND = 32;
/** Below this width the page is one column that fills the pane: a sheet scaled to a phone is unreadable. */
const NARROW = 560;
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
/** Edits closer together than this are one undo step (a word typed, a drag). */
const COALESCE_MS = 600;
/** Whether two documents say the same: each block field by field, everything else by reference. */
function sameDoc(a: DocDocument, b: DocDocument): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof DocDocument>;
  for (const k of keys) if (k !== "blocks" && a[k] !== b[k]) return false;
  if (a.blocks.length !== b.blocks.length) return false;
  return a.blocks.every((x, i) => {
    const y = b.blocks[i]! as unknown as Record<string, unknown>, xr = x as unknown as Record<string, unknown>;
    const fields = new Set([...Object.keys(xr), ...Object.keys(y)]);
    return [...fields].every((f) => xr[f] === y[f]);
  });
}
/** The text styles a block can have, in the order of the Style menu. */
const STYLES: readonly DocBlockType[] = ["p", "h1", "h2", "h3", "quote", "code", "ul", "ol", "todo"];
const TEXT_TYPES = new Set<DocBlockType>(STYLES);
type Marks = { bold: boolean; italic: boolean; underline: boolean; strike: boolean };
const NO_MARKS: Marks = { bold: false, italic: false, underline: false, strike: false };

function DocEditorInner(
  props: EditorSurfaceProps & { initialDoc: DocDocument; imagePaths: ReadonlyMap<string, string>; codeLink: CodeLink | null },
) {
  const { fileId, fileName, canEdit, capability, importedFrom, onSave, onRename, onExport, onClose, initialDoc, imagePaths, codeLink, onOpenPart } = props;
  const t = useTranslations("editors.docs.editor");
  /** A Word document opened here: its page is saved as a new `<stem>.page.tsx` beside it. */
  const docxFile = /\.docx$/i.test(fileName);
  const tFull = useFullKeys("");

  const [doc, setDoc] = useState<DocDocument>(initialDoc);
  // A PAGE IN CODE: the page the code shows replaces the editables (they are uncontrolled, so `seed` re-keys them).
  const [seed, setSeed] = useState(0);
  // THE PAGE'S OWN UNDO: the document before each edit (edits closer together than COALESCE_MS are one step). The
  // browser's undo of an editable does not survive what happens around it (a dialog, the shell's redraw, a block
  // written again by a shortcut), so the page keeps its own. A page shown from its code is not an edit.
  const past = useRef<DocDocument[]>([]);
  const future = useRef<DocDocument[]>([]);
  const recorded = useRef(initialDoc);
  const lastEdit = useRef(0);
  const notAnEdit = useRef(false);
  const [, setHistoryTick] = useState(0);
  if (codeLink) {
    codeLink.doc.current = doc;
    codeLink.show.current = (next, why) => {
      notAnEdit.current = true;
      // Another author's change: the history starts again (an undo would also take that change back).
      if (why === "outside") (past.current = []), (future.current = []);
      codeLink.doc.current = next;
      setDoc(next);
      setSeed((n) => n + 1);
      setDirty(false);
    };
  }
  const writtenImages = useRef(new Set<string>());
  const [dirty, setDirty] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [busy, setBusy] = useState(false);
  // The block that holds the caret: what the format bar and Properties act on.
  const [activeId, setActiveId] = useState<string | null>(initialDoc.blocks[0]?.id ?? null);
  const [marks, setMarks] = useState<Marks>(NO_MARKS);
  const [rightTab, setRightTab] = useState<"properties" | "outline" | "pages">("properties");
  const [palette, setPalette] = useState<{ selection: DocsSelection; anchor: { top: number; left: number; width: number; height: number } } | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const imageRefs = useRef<Map<string, HTMLElement>>(new Map());
  const registerImageRef = useCallback((id: string, el: HTMLElement | null) => {
    if (el) imageRefs.current.set(id, el);
    else imageRefs.current.delete(id);
  }, []);
  // The last selection inside the page: a command run from Ctrl+K or a dock field acts on it after the focus left.
  const lastRange = useRef<Range | null>(null);

  // DEIXIS (docs/architecture/platform/SERVERLESS_OS.md §2g): resolve a gesture to the BLOCKS it actually covers —
  // every block already carries `data-block-id`, so circling three paragraphs reports those three. Falls
  // back to the caret's block ("this paragraph") when the gesture covered nothing.
  const describeBlock = useCallback((block: DocBlock) => {
    const text = blockText(block).trim().slice(0, 60);
    return { node: block.id, label: text ? `${block.type}: ${text}` : block.type, kind: block.type };
  }, []);
  usePublishDeixisPicker(`doc:${fileId}`, (region) => {
    const hits = pickDomTargets(region, {
      selector: "[data-block-id]",
      toTarget: (el) => {
        const id = (el as HTMLElement).dataset.blockId;
        const block = id ? doc.blocks.find((b) => b.id === id) : undefined;
        return block ? describeBlock(block) : null;
      },
    });
    if (hits.length) return hits;
    const active = activeId ? doc.blocks.find((b) => b.id === activeId) : undefined;
    return active ? [describeBlock(active)] : [];
  });

  // Live refs to each block's editable DOM node, for focus management on Enter/Backspace.
  const editableRefs = useRef<Map<string, HTMLElement>>(new Map());
  const registerRef = useCallback((id: string, el: HTMLElement | null) => {
    if (el) editableRefs.current.set(id, el);
    else editableRefs.current.delete(id);
  }, []);

  // Universal Annotations (doc style): text quote + block line anchor, inline highlights, scroll-to-quote jump.
  const annState = useEditorAnnotationsState();
  useEffect(() => {
    const annotatedBlocks = new Set<string>();
    for (const item of annState.items) {
      if (item.resolved) continue;
      if (item.element) annotatedBlocks.add(item.element);
      else if (item.anchor?.kind === "text") {
        if (item.anchor.line && doc.blocks[item.anchor.line - 1]) annotatedBlocks.add(doc.blocks[item.anchor.line - 1]!.id);
        else if (item.anchor.quote) {
          const hit = doc.blocks.find((b) => blockText(b).includes(item.anchor!.kind === "text" ? (item.anchor!.quote ?? "") : ""));
          if (hit) annotatedBlocks.add(hit.id);
        }
      }
    }
    for (const [id, el] of editableRefs.current) {
      const host = el.closest("[data-block-id]") ?? el;
      if (annotatedBlocks.has(id)) host.setAttribute("data-doc-annotated", "true");
      else host.removeAttribute("data-doc-annotated");
    }
  }, [annState.items, doc.blocks]);

  usePublishEditorAnnotations({
    id: `doc:${fileId}`,
    style: "doc",
    captureSelection() {
      const sel = window.getSelection?.();
      const quote = sel?.toString?.().trim().slice(0, 400) || "";
      const anchorNode = sel?.anchorNode ?? null;
      const hostEl = anchorNode instanceof Element ? anchorNode.closest("[data-block-id]") : anchorNode?.parentElement?.closest("[data-block-id]");
      const blockId = (hostEl as HTMLElement | null)?.dataset?.blockId ?? activeId ?? doc.blocks[0]?.id ?? null;
      const idx = blockId ? doc.blocks.findIndex((b) => b.id === blockId) : -1;
      const line = idx >= 0 ? idx + 1 : 1;
      const fallbackQuote = idx >= 0 ? blockText(doc.blocks[idx]!).trim().slice(0, 120) : "";
      const finalQuote = quote || fallbackQuote;
      const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
      const r = range?.getBoundingClientRect?.() ?? (blockId ? editableRefs.current.get(blockId)?.getBoundingClientRect() : null);
      return {
        anchor: {
          kind: "text",
          line,
          ...(finalQuote ? { quote: finalQuote } : {}),
        },
        ...(blockId ? { element: blockId } : {}),
        ...(r && (r.width || r.height) ? { clientPoint: { x: r.right, y: r.bottom } } : {}),
      };
    },
    jumpTo(item) {
      let blockId = item.element ?? null;
      if (!blockId && item.anchor?.kind === "text") {
        if (item.anchor.line && doc.blocks[item.anchor.line - 1]) blockId = doc.blocks[item.anchor.line - 1]!.id;
        else if (item.anchor.quote) {
          const q = item.anchor.quote;
          blockId = doc.blocks.find((b) => blockText(b).includes(q))?.id ?? null;
        }
      }
      if (!blockId) return;
      const el = editableRefs.current.get(blockId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.focus({ preventScroll: true });
      }
    },
  });

  const focusBlock = useCallback((id: string, toEnd = true) => {
    // Defer to the next frame so a just-inserted block is mounted before we focus it.
    requestAnimationFrame(() => {
      const el = editableRefs.current.get(id);
      if (!el) return;
      el.focus();
      if (!toEnd) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
  }, []);

  const markDirty = useCallback(() => setDirty(true), []);
  const active = activeId ? doc.blocks.find((b) => b.id === activeId) : undefined;

  // ── Block mutations ──
  const setBlockHtml = useCallback(
    (id: string, html: string) => {
      // The editable is uncontrolled: the html goes onto the model without re-seeding the DOM (keyed on id only).
      setDoc((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === id ? { ...b, html: b.type === "code" ? codeHtml(html) : sanitizeInlineHtml(html) } : b)) }));
      markDirty();
    },
    [markDirty],
  );

  const toggleCheck = useCallback(
    (id: string) => {
      if (!canEdit) return;
      setDoc((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === id ? { ...b, checked: !b.checked } : b)) }));
      markDirty();
    },
    [canEdit, markDirty],
  );

  const setBlockType = useCallback(
    (id: string, type: DocBlockType) => {
      setDoc((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === id ? { ...b, type } : b)) }));
      markDirty();
      // Type switch keeps the id, so the editable doesn't re-seed — re-focus to keep the caret with it.
      focusBlock(id);
    },
    [markDirty, focusBlock],
  );

  const setBlockAlign = useCallback(
    (id: string, align: BlockAlign) => {
      setDoc((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === id ? { ...b, align: align === "left" ? undefined : align } : b)) }));
      markDirty();
    },
    [markDirty],
  );

  const setPage = useCallback(
    (patch: PageSetup) => {
      setDoc((d) => {
        const page = { ...d.page, ...patch };
        if (page.paper === "letter") delete page.paper;
        if (page.font === "sans") delete page.font;
        return { ...d, page };
      });
      markDirty();
    },
    [markDirty],
  );

  const insertBlock = useCallback(
    (type: DocBlockType, afterId?: string, focus = true) => {
      const nb = makeBlock(type);
      setDoc((d) => {
        const idx = afterId ? d.blocks.findIndex((b) => b.id === afterId) : d.blocks.length - 1;
        const blocks = [...d.blocks];
        blocks.splice(idx < 0 ? blocks.length : idx + 1, 0, nb);
        return { ...d, blocks };
      });
      markDirty();
      setActiveId(nb.id);
      if (focus) focusBlock(nb.id);
      return nb.id;
    },
    [markDirty, focusBlock],
  );

  const deleteBlock = useCallback(
    (id: string, focusPrev = true) => {
      setDoc((d) => {
        if (d.blocks.length <= 1) return d; // never empty the document
        const idx = d.blocks.findIndex((b) => b.id === id);
        const blocks = d.blocks.filter((b) => b.id !== id);
        if (focusPrev) {
          const prev = blocks[Math.max(0, idx - 1)];
          if (prev) focusBlock(prev.id);
        }
        return { ...d, blocks };
      });
      markDirty();
    },
    [markDirty, focusBlock],
  );

  const moveBlock = useCallback(
    (id: string, dir: -1 | 1) => {
      setDoc((d) => {
        const idx = d.blocks.findIndex((b) => b.id === id);
        const to = idx + dir;
        if (idx < 0 || to < 0 || to >= d.blocks.length) return d;
        const blocks = [...d.blocks];
        const [moved] = blocks.splice(idx, 1);
        blocks.splice(to, 0, moved!);
        return { ...d, blocks };
      });
      markDirty();
      focusBlock(id);
    },
    [markDirty, focusBlock],
  );

  // ── Keyboard: Enter splits, Backspace at the start merges or deletes ──
  const onBlockKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>, id: string) => {
      if (!canEdit) return;
      const at = doc.blocks.findIndex((b) => b.id === id);
      const block = doc.blocks[at];
      if (!block) return;

      // In a code block Enter is a new line; Enter on an empty last line leaves the block for a paragraph.
      if (e.key === "Enter" && block.type === "code") {
        e.preventDefault();
        const el = e.currentTarget;
        const sel = window.getSelection();
        let atEnd = false;
        if (sel?.rangeCount) {
          const rest = document.createRange();
          rest.selectNodeContents(el);
          rest.setStart(sel.getRangeAt(0).endContainer, sel.getRangeAt(0).endOffset);
          const after = rest.cloneContents();
          atEnd = !after.textContent && [...after.querySelectorAll("*")].every((n) => n.tagName === "BR" || n.hasAttribute("data-page-gap"));
        }
        const text = codeHtml(withoutGaps(el));
        if (atEnd && !e.shiftKey && text.endsWith("\n")) {
          el.innerHTML = text.slice(0, -1);
          setBlockHtml(id, el.innerHTML);
          insertBlock("p", id);
          return;
        }
        document.execCommand("insertLineBreak");
        setBlockHtml(id, withoutGaps(el));
        return;
      }

      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const isEmpty = e.currentTarget.textContent?.trim() === "";
        // Enter on an empty list/todo item converts it back to a paragraph instead of nesting.
        if (isEmpty && (block.type === "ul" || block.type === "ol" || block.type === "todo")) {
          setBlockType(id, "p");
          return;
        }
        // New paragraphs continue list/todo context; everything else drops to a paragraph.
        insertBlock(block.type === "ul" || block.type === "ol" || block.type === "todo" ? block.type : "p", id);
        return;
      }

      if (e.key === "Backspace") {
        const sel = window.getSelection();
        if (!sel || !sel.isCollapsed || !sel.rangeCount) return;
        const before = document.createRange();
        before.selectNodeContents(e.currentTarget);
        before.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
        if (before.toString().length > 0) return;
        const prev = doc.blocks[at - 1];
        // A rule or a picture above the caret has no caret of its own: Backspace removes it.
        if (prev && (prev.type === "divider" || prev.type === "image")) {
          e.preventDefault();
          deleteBlock(prev.id, false);
          return;
        }
        if ((e.currentTarget.textContent ?? "").length === 0 && doc.blocks.length > 1) {
          e.preventDefault();
          // A non-paragraph empty block first demotes to paragraph; a paragraph deletes & moves up.
          if (block.type !== "p") setBlockType(id, "p");
          else deleteBlock(id);
        }
      }
    },
    [canEdit, doc.blocks, insertBlock, deleteBlock, setBlockType, setBlockHtml],
  );

  // ── Save / export ──
  const doSave = useCallback(
    async (explicit = false) => {
      setBusy(true);
      try {
        // A page in code: the edit is written into the file (images stay where the code names them). A new page is
        // named at its explicit save; until then its edits are held.
        if (codeLink) {
          codeLink.code.edited(doc);
          await (explicit ? codeLink.code.save() : codeLink.code.settled());
          // Typing during the write made another edit: it stays to be written.
          if (codeLink.doc.current === doc) setDirty(false);
          flash(setSavedFlash);
          return;
        }
        // A Word document opened here stays as it is: the page is written as a new `<stem>.page.tsx` beside it, and
        // that file opens (the same rule as the sheets editor's .xlsx).
        if (docxFile) {
          const made = await props.onExportFile?.(pageFile(doc, stem(fileName)), `${stem(fileName)}.page.tsx`, "text/plain");
          if (!made) throw new Error(t("error.cannotWritePage"));
          props.onOpenPart?.(made.id, "docs");
          setDirty(false);
          flash(setSavedFlash);
          return;
        }
        // Embedded images land as files the document owns, written before the document that names them.
        const { doc: onDisk, files } = externalizeImages(doc, fileName, imagePaths);
        const owned = Object.entries(files);
        if (owned.length && !props.writeSibling) throw new Error(t("error.cannotWriteImages", { count: owned.length }));
        // Names come from the bytes, so a file this editor already wrote holds exactly these bytes.
        for (const [path, bytes] of owned)
          if (!writtenImages.current.has(path)) {
            await props.writeSibling!(path, bytes, "application/octet-stream");
            writtenImages.current.add(path);
          }
        await onSave(docToMarkdown(onDisk), "text/markdown");
        setDirty(false);
        flash(setSavedFlash);
      } catch (err) {
        toastError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [onSave, doc, fileId, fileName, imagePaths, props.writeSibling, props.onExportFile, props.onOpenPart, docxFile, t, codeLink],
  );

  const exportHtml = useCallback(async () => {
    await onExport(docToHtml(doc), `${stem(fileName)}.html`, "text/html");
  }, [onExport, doc, fileName]);

  const exportMarkdown = useCallback(async () => {
    await onExport(docToMarkdown(doc), `${stem(fileName)}.md`, "text/markdown");
  }, [onExport, doc, fileName]);

  // The PDF: the page laid out again out of sight, at zoom 1, with the editor's pagination (PrintSheets), and drawn
  // where it was laid out. Its sheets are the editor's sheets.
  const [printing, setPrinting] = useState<((ready: PrintReady) => void) | null>(null);
  const exportPdf = useCallback(async () => {
    const ready = await new Promise<PrintReady>((resolve) => setPrinting(() => resolve));
    try {
      const pages = await sheetsToPages(ready.column, printSetup(doc).geometry(ready.layout.pages));
      const name = stem(fileName).replace(/\.page$/i, "") || "Page";
      const bytes = await pdfOfLayout(pages, doc.meta?.title ?? name);
      await onExport(bytes, `${name}.pdf`, "application/pdf");
    } catch (err) {
      toastError(err instanceof Error ? err.message : String(err));
    } finally {
      setPrinting(null);
    }
  }, [doc, fileName, onExport]);

  // Debounced autosave (800ms after the last edit), in addition to the explicit Save. A Word document opened here is
  // not autosaved: its save writes a NEW page file beside it, so it waits for the person's save (as an imported
  // workbook does in the sheets editor).
  useEffect(() => {
    if (!dirty || !canEdit || docxFile) return;
    const timer = setTimeout(() => void doSave(), 800);
    return () => clearTimeout(timer);
  }, [dirty, canEdit, doSave, docxFile]);

  // ⌘S / Ctrl-S saves.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // A host that saves on this key itself (the workbench's pane) has taken it.
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (canEdit) void doSave(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit, doSave]);

  // ── Inline formatting: execCommand on the live selection, or on the last one in the page ──
  const blockOf = (node: Node | null | undefined): HTMLElement | null => {
    let el: HTMLElement | null = node instanceof HTMLElement ? node : (node?.parentElement ?? null);
    while (el && !el.dataset.blockId) el = el.parentElement;
    return el;
  };
  const restoreSelection = useCallback(() => {
    const sel = window.getSelection();
    const inPage = sel && sel.rangeCount > 0 && pageRef.current?.contains(sel.getRangeAt(0).commonAncestorContainer);
    if (inPage || !lastRange.current) return;
    blockOf(lastRange.current.startContainer)?.focus();
    sel?.removeAllRanges();
    sel?.addRange(lastRange.current);
  }, []);

  const readMarks = useCallback(() => {
    setMarks({
      bold: document.queryCommandState("bold"),
      italic: document.queryCommandState("italic"),
      underline: document.queryCommandState("underline"),
      strike: document.queryCommandState("strikeThrough"),
    });
  }, []);

  const exec = useCallback(
    (cmd: string, value?: string) => {
      restoreSelection();
      document.execCommand(cmd, false, value);
      // The command changed the DOM itself; the block's html goes back into the model.
      const el = blockOf(window.getSelection()?.anchorNode);
      if (el?.dataset.blockId) setBlockHtml(el.dataset.blockId, withoutGaps(el));
      readMarks();
    },
    [restoreSelection, setBlockHtml, readMarks],
  );

  const inlineCode = useCallback(() => {
    restoreSelection();
    const text = window.getSelection()?.toString() ?? "";
    if (text) exec("insertHTML", `<code>${escapeForHtml(text)}</code>`);
  }, [exec, restoreSelection]);

  // ── Operations (docs/operations-and-tools.md): Link's panel acts on the selection the page kept (`lastRange`) ──
  const docRef = useRef(doc);
  docRef.current = doc;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  // Each change of the document is an edit, unless it was an undo, a redo or a page shown from its code.
  useEffect(() => {
    if (doc === recorded.current) return;
    // A block's text read back unchanged (on blur) is a new object, not an edit.
    if (!notAnEdit.current && sameDoc(doc, recorded.current)) {
      recorded.current = doc;
      return;
    }
    if (notAnEdit.current) {
      notAnEdit.current = false;
      recorded.current = doc;
      return;
    }
    const now = Date.now();
    if (now - lastEdit.current > COALESCE_MS || !past.current.length) {
      past.current.push(recorded.current);
      setHistoryTick((n) => n + 1);
    }
    lastEdit.current = now;
    future.current = [];
    recorded.current = doc;
  }, [doc]);
  /** Undo (`from` = past) or redo (`from` = future): show that document, the caret at the end of the block it changes. */
  const step = useCallback(
    (from: { current: DocDocument[] }, to: { current: DocDocument[] }) => {
      const target = from.current.pop();
      if (!target) return;
      const now = docRef.current;
      to.current.push(now);
      notAnEdit.current = true;
      lastEdit.current = 0;
      const changed = target.blocks.find((b, i) => now.blocks[i]?.id !== b.id || now.blocks[i]?.html !== b.html)?.id ?? target.blocks.at(-1)?.id;
      setDoc(target);
      // The editables are uncontrolled: the document shown again re-seeds them.
      setSeed((n) => n + 1);
      markDirty();
      setHistoryTick((n) => n + 1);
      if (changed) focusBlock(changed);
    },
    [focusBlock, markDirty],
  );
  const undo = useCallback(() => step(past, future), [step]);
  const redo = useCallback(() => step(future, past), [step]);
  // Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y in the page's text step through the page's history, not the browser's.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || !(e.target instanceof HTMLElement) || !e.target.isContentEditable) return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      e.preventDefault();
      e.stopPropagation();
      if (key === "y" || e.shiftKey) redo();
      else undo();
    };
    root.addEventListener("keydown", onKey, true);
    return () => root.removeEventListener("keydown", onKey, true);
  }, [undo, redo]);
  const opContext = useMemo<DocsOperationContext>(
    () => ({
      doc: () => docRef.current,
      activeBlock: () => {
        const at = docRef.current.blocks.findIndex((b) => b.id === activeIdRef.current);
        return at < 0 ? undefined : at + 1;
      },
      edit: (change) => {
        setDoc((d) => change(d));
        // The editables are uncontrolled: a change made outside them re-seeds them.
        setSeed((n) => n + 1);
        markDirty();
      },
      linkSelection: ({ text, href }) => {
        if (lastRange.current?.toString() !== text) return false;
        exec("createLink", safeLinkHref(href));
        return true;
      },
    }),
    [exec, markDirty],
  );
  const opPick = useMemo<PickContext>(
    () => ({ text: { value: () => lastRange.current?.toString() || undefined, describe: (v) => `“${String(v)}”` } }),
    [],
  );
  const [openOp, setOpenOp] = useState<string | null>(null);
  const opPanel = (id: string, icon: ReactNode) => {
    const op = DOCS_OPERATIONS.find((o) => o.id === id)!;
    const finding = id === "findReplace";
    return (
      <OpPanel
        id={op.id}
        label={tFull(op.label)}
        title={tFull(op.label)}
        icon={icon}
        buttonClassName="grid h-6 min-w-6 place-items-center rounded-sm px-1 text-[12.5px] text-text-soft transition-colors hover:bg-panel-3 hover:text-text disabled:opacity-35 [&.active]:bg-accent-soft [&.active]:text-text-strong"
        disabled={id === "link" ? !textActive : !canEdit}
        open={openOp === id}
        onOpenChange={(open) => setOpenOp(open ? id : null)}
        render={(close) => (
          <OperationPanelBody
            op={op}
            ctx={opContext}
            pick={{ ...opPick, image: imagePick }}
            onDone={close}
            // The count of matches is of the page as it is now: an edit beside the open panel counts again.
            {...(finding ? { revision: doc, aside: (_params: Record<string, unknown>, state: OperationPanelState) => <FindReplaceCount state={state} /> } : {})}
          />
        )}
      />
    );
  };

  // The selection inside the page: kept for commands, and its marks shown pressed in the format bar.
  useEffect(() => {
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (!pageRef.current?.contains(range.commonAncestorContainer)) return;
      lastRange.current = range.cloneRange();
      const id = blockOf(range.startContainer)?.dataset.blockId;
      if (id) setActiveId(id);
      readMarks();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [readMarks]);

  // ── Image selection: the floating bar under a picked image (copy, replace, delete) ──
  const selectImageBlock = useCallback((id: string) => {
    const el = imageRefs.current.get(id);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setActiveId(id);
    setPalette({ selection: { kind: "image", count: 1, blockId: id }, anchor: { top: rect.top, left: rect.left, width: rect.width, height: rect.height } });
  }, []);

  useEffect(() => {
    if (!palette) return;
    const id = palette.selection.blockId;
    const reposition = () => {
      const el = imageRefs.current.get(id);
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setPalette((cur) => (cur && cur.selection.blockId === id ? { ...cur, anchor: { top: rect.top, left: rect.left, width: rect.width, height: rect.height } } : cur));
    };
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [palette?.selection]);

  const dismissPalette = useCallback(() => setPalette(null), []);

  const copyImageBlock = useCallback((id: string) => {
    const el = imageRefs.current.get(id);
    if (!el) return;
    const range = document.createRange();
    range.selectNode(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.execCommand("copy");
    sel?.removeAllRanges();
  }, []);

  // ── Pictures: a page in code names each by a ref beside it, read here for the browser to show ──
  const [pictures, setPictures] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const readSibling = props.readSibling;
  useEffect(() => {
    for (const b of doc.blocks) {
      const src = b.type === "image" ? b.src : undefined;
      if (!src || !isRelativeImagePath(src) || asked.current.has(src)) continue;
      asked.current.add(src);
      void readSibling(src)
        .then((buf) => buf && setPictures((p) => ({ ...p, [src]: URL.createObjectURL(new Blob([buf], { type: pictureType(src) })) })))
        .catch(() => asked.current.delete(src));
    }
  }, [doc.blocks, readSibling]);
  const picturesRef = useRef(pictures);
  picturesRef.current = pictures;
  useEffect(() => () => Object.values(picturesRef.current).forEach((u) => URL.revokeObjectURL(u)), []);
  const imageSrc = useCallback((b: DocBlock) => (b.type === "image" && b.src ? pictures[b.src] : undefined), [pictures]);

  // The system's file chooser, answered through an input in the page (so a journey can answer it too).
  const pictureInput = useRef<HTMLInputElement | null>(null);
  const picked = useRef<((file: File | null) => void) | null>(null);
  const pickPicture = useCallback(
    () =>
      new Promise<File | null>((resolve) => {
        const input = pictureInput.current;
        if (!input) return resolve(null);
        picked.current = resolve;
        input.value = "";
        input.click();
      }),
    [],
  );

  /** The picture as a page names it: a page in code, by a file written beside it; markdown, held until its save. */
  const placePicture = useCallback(
    async (file: File): Promise<string> => {
      if (!codeLink) {
        return await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("unreadable")));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
      }
      if (!props.writeSibling) throw new Error(t("error.cannotWriteImage"));
      const bytes = new Uint8Array(await file.arrayBuffer());
      const name = await freeName(pictureName(file), bytes, readSibling);
      await props.writeSibling(name, bytes, file.type || pictureType(name));
      asked.current.add(name);
      setPictures((p) => ({ ...p, [name]: URL.createObjectURL(file) }));
      return name;
    },
    [codeLink, props.writeSibling, readSibling, t],
  );

  /** A picture pasted into a block: placed as Insert image places one, then written as an image block after it. */
  const pasteImage = useCallback(
    async (file: File, afterId: string) => {
      if (!canEdit) return;
      try {
        const src = await placePicture(file);
        const nb = { ...makeBlock("image"), src };
        setDoc((d) => {
          const at = d.blocks.findIndex((b) => b.id === afterId);
          const blocks = [...d.blocks];
          blocks.splice(at < 0 ? blocks.length : at + 1, 0, nb);
          return { ...d, blocks };
        });
        markDirty();
      } catch (err) {
        toastError(err instanceof Error ? err.message : String(err));
      }
    },
    [canEdit, markDirty, placePicture],
  );

  const replaceImageBlock = useCallback(
    async (id: string) => {
      const file = await pickPicture();
      if (!file) return;
      try {
        const src = await placePicture(file);
        setDoc((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === id ? { ...b, src } : b)) }));
        markDirty();
      } catch (err) {
        toastError(err instanceof Error ? err.message : String(err));
      }
    },
    [markDirty, pickPicture, placePicture],
  );

  // Insert image's picked field: the system's file chooser, then the file is written beside the page and named.
  const pictureNames = useRef(new Map<string, string>());
  const imagePick = useMemo<PickSource>(
    () => ({
      value: () => undefined,
      choose: async () => {
        const file = await pickPicture();
        if (!file) return undefined;
        try {
          const src = await placePicture(file);
          pictureNames.current.set(src, file.name);
          return src;
        } catch (err) {
          toastError(err instanceof Error ? err.message : String(err));
          return undefined;
        }
      },
      describe: (v) => pictureNames.current.get(String(v)) ?? (/^data:/i.test(String(v)) ? t("insert.picture") : String(v)),
    }),
    [pickPicture, placePicture, t],
  );

  const paletteSource = useMemo(
    () =>
      createDocsSelectionPalette({
        labels: { copy: t("selectionPalette.copy"), replaceWith: t("selectionPalette.replaceWith"), replaceUpload: t("selectionPalette.replaceUpload"), deleteBlock: t("block.delete") },
        onCopyImage: copyImageBlock,
        onReplaceImage: (id) => void replaceImageBlock(id),
        onDeleteBlock: (id) => {
          deleteBlock(id);
          dismissPalette();
        },
      }),
    [t, copyImageBlock, replaceImageBlock, deleteBlock, dismissPalette],
  );
  const paletteActions = useMemo(() => resolveSelectionPalette(paletteSource, palette?.selection ?? null), [paletteSource, palette?.selection]);
  const paletteKind = palette?.selection.kind;
  useEffect(() => {
    if (paletteKind) track("selection_made", { editorId: "docs", kind: paletteKind });
  }, [paletteKind]);

  // ── Pages: measured block heights, broken into sheets of the page's paper ──
  const paper = PAPER_SIZES[doc.page?.paper ?? "letter"];
  const [view, setView] = useState({ width: 0, height: 0, top: 0 });
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const read = () => setView({ width: el.clientWidth, height: el.clientHeight, top: el.scrollTop });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = view.width > 0 && view.width < NARROW;
  const [zoomSet, setZoomSet] = useState<number | null>(null);
  const fit = view.width ? Math.min(1, Math.floor(((view.width - 2 * AROUND) / paper.width) * 100) / 100) : 1;
  const zoom = narrow ? 1 : (zoomSet ?? fit);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // Pinch-to-zoom gesture on the document viewport: handles trackpad pinch (`wheel` with `ctrlKey`),
  // Safari's `gesturestart`/`gesturechange`, and two-finger touch pinch, anchoring around the pointer.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || narrow) return;
    const MIN_ZOOM = 0.25;
    const MAX_ZOOM = 4;
    const clampZoom = (z: number) => Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) * 1000) / 1000;

    const zoomAround = (nextRaw: number, clientX: number, clientY: number) => {
      const prev = zoomRef.current;
      const next = clampZoom(nextRaw);
      if (Math.abs(next - prev) < 0.001) return;
      const rect = el.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const ratio = next / prev;
      const nextLeft = (el.scrollLeft + px) * ratio - px;
      const nextTop = (el.scrollTop + py) * ratio - py;
      zoomRef.current = next;
      setZoomSet(next);
      requestAnimationFrame(() => {
        el.scrollLeft = Math.max(0, nextLeft);
        el.scrollTop = Math.max(0, nextTop);
      });
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      // Normalize trackpad pinch deltaY (pixel vs line mode) into a smooth multiplicative scale.
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const factor = Math.exp(-dy * 0.01);
      zoomAround(zoomRef.current * factor, e.clientX, e.clientY);
    };

    // Safari trackpad pinch gesture events
    let gestureBaseZoom = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureBaseZoom = zoomRef.current;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (typeof ge.scale !== "number") return;
      const rect = el.getBoundingClientRect();
      const cx = typeof ge.clientX === "number" ? ge.clientX : rect.left + rect.width / 2;
      const cy = typeof ge.clientY === "number" ? ge.clientY : rect.top + rect.height / 2;
      zoomAround(gestureBaseZoom * ge.scale, cx, cy);
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      gestureBaseZoom = zoomRef.current;
    };

    // Two-finger touch pinch
    let touchBaseDist = 0;
    let touchBaseZoom = 1;
    const touchDist = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        touchBaseDist = touchDist(e.touches);
        touchBaseZoom = zoomRef.current;
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || touchBaseDist <= 0) return;
      e.preventDefault();
      const dist = touchDist(e.touches);
      const cx = (e.touches[0]!.clientX + e.touches[1]!.clientX) / 2;
      const cy = (e.touches[0]!.clientY + e.touches[1]!.clientY) / 2;
      zoomAround(touchBaseZoom * (dist / touchBaseDist), cx, cy);
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) touchBaseDist = 0;
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
    };
  }, [narrow]);
  const content = paper.height - 2 * paper.margin;
  const metrics = useMemo(() => (narrow ? { content: Infinity, margin: 0, between: 0, gap: BLOCK_GAP } : { content, margin: paper.margin, between: BETWEEN, gap: BLOCK_GAP }), [narrow, content, paper.margin]);
  const { layout, registerRow, rows: rowRefs } = usePagination(doc.blocks, metrics);
  const pitch = paper.height + BETWEEN;
  const pageInView = narrow ? 0 : Math.min(layout.pages - 1, Math.max(0, Math.floor((view.top + view.height / 3 - AROUND) / (pitch * zoom))));
  const goToPage = useCallback(
    (n: number) => scrollRef.current?.scrollTo({ top: (n - 1) * pitch * zoom, behavior: "smooth" }),
    [pitch, zoom],
  );

  // ── Outline: the headings, nested, the one the caret is under marked ──
  const outline = useMemo(
    () => doc.blocks.flatMap((b, i) => (b.type === "h1" || b.type === "h2" || b.type === "h3" ? [{ id: b.id, index: i, type: b.type, text: blockText(b) || t("outline.untitledHeading") }] : [])),
    [doc.blocks, t],
  );
  const activeIndex = active ? doc.blocks.indexOf(active) : -1;
  const currentHeading = [...outline].reverse().find((h) => h.index <= activeIndex)?.id;
  const goToBlock = useCallback(
    (id: string) => {
      editableRefs.current.get(id)?.scrollIntoView({ behavior: "smooth", block: "center" });
      setActiveId(id);
      focusBlock(id);
    },
    [focusBlock],
  );

  const words = useMemo(() => doc.blocks.reduce((n, b) => n + blockText(b).split(/\s+/).filter(Boolean).length, 0), [doc.blocks]);

  const setTitle = useCallback(
    (title: string) => {
      setDoc((d) => ({ ...d, meta: { ...d.meta, title: title || undefined } }));
      markDirty();
    },
    [markDirty],
  );

  // A click on a sheet below the last block puts the caret at the end of the page (a new paragraph after a rule or picture).
  const clickPage = useCallback(
    (e: React.MouseEvent) => {
      if (!canEdit || e.target !== e.currentTarget) return;
      dismissPalette();
      const last = doc.blocks[doc.blocks.length - 1];
      const lastRow = last ? rowRefs.get(last.id) : undefined;
      if (lastRow && e.clientY < lastRow.getBoundingClientRect().bottom) return;
      e.preventDefault();
      if (!last || !TEXT_TYPES.has(last.type)) insertBlock("p", last?.id);
      else focusBlock(last.id);
    },
    [canEdit, doc.blocks, dismissPalette, insertBlock, focusBlock],
  );

  // ── Commands: the format bar, Properties and Ctrl+K reach the same handlers ──
  const textActive = !!active && TEXT_TYPES.has(active.type) && canEdit;
  const alignable = !!codeLink && textActive && ALIGNED_TYPES.includes(active!.type);
  const styleLabel = (type: DocBlockType) =>
    ({ p: t("styles.text"), h1: t("styles.heading1"), h2: t("styles.heading2"), h3: t("styles.heading3"), quote: t("styles.quote"), code: t("styles.code"), ul: t("styles.bulleted"), ol: t("styles.numbered"), todo: t("styles.checklist"), divider: t("styles.text"), image: t("styles.text") })[type];
  const alignLabel = (a: BlockAlign) => ({ left: t("align.left"), center: t("align.center"), right: t("align.right"), justify: t("align.justify") })[a];
  const toggleList = (type: "ul" | "ol" | "todo") => active && setBlockType(active.id, active.type === type ? "p" : type);
  const groups = { format: t("groups.format"), paragraph: t("groups.paragraph"), insert: t("groups.insert"), view: t("groups.view"), file: t("groups.file") };
  // Link's palette entry opens the same panel as its button in the format bar.
  const declared = useDeclaredCommands({ operations: DOCS_OPERATIONS, ctx: opContext, open: (op) => setOpenOp(op.id) });
  const commandList: StudioCommand[] = [
    { id: "format.bold", label: t("format.bold"), group: groups.format, enabled: textActive, run: () => exec("bold") },
    { id: "format.italic", label: t("format.italic"), group: groups.format, enabled: textActive, run: () => exec("italic") },
    { id: "format.underline", label: t("format.underline"), group: groups.format, enabled: textActive, run: () => exec("underline") },
    { id: "format.strike", label: t("format.strikethrough"), group: groups.format, shortcut: "Alt+Shift+5", enabled: textActive, run: () => exec("strikeThrough") },
    { id: "format.code", label: t("format.inlineCode"), group: groups.format, enabled: textActive, run: inlineCode },
    ...declared.map((c) => ({ ...c, enabled: c.id === "operation.link" ? textActive : canEdit })),
    ...STYLES.map((type, i): StudioCommand => ({
      id: `style.${type}`,
      label: styleLabel(type),
      group: groups.paragraph,
      shortcut: ({ p: "Mod+Alt+0", h1: "Mod+Alt+1", h2: "Mod+Alt+2", h3: "Mod+Alt+3", ul: "Mod+Shift+8", ol: "Mod+Shift+7", todo: "Mod+Shift+9" } as Partial<Record<DocBlockType, string>>)[type],
      keywords: i ? "style" : "style normal body paragraph",
      enabled: textActive,
      run: () => (type === "ul" || type === "ol" || type === "todo" ? toggleList(type) : active && setBlockType(active.id, type)),
    })),
    ...(["left", "center", "right", "justify"] as const).map((a): StudioCommand => ({
      id: `align.${a}`,
      label: alignLabel(a),
      group: groups.paragraph,
      shortcut: { left: "Mod+Shift+L", center: "Mod+Shift+E", right: "Mod+Shift+R", justify: "Mod+Shift+J" }[a],
      enabled: alignable,
      run: () => active && setBlockAlign(active.id, a),
    })),
    { id: "block.up", label: t("block.moveUp"), group: groups.paragraph, shortcut: "Alt+Shift+ArrowUp", enabled: canEdit && activeIndex > 0, run: () => active && moveBlock(active.id, -1) },
    { id: "block.down", label: t("block.moveDown"), group: groups.paragraph, shortcut: "Alt+Shift+ArrowDown", enabled: canEdit && activeIndex >= 0 && activeIndex < doc.blocks.length - 1, run: () => active && moveBlock(active.id, 1) },
    { id: "block.delete", label: t("block.delete"), group: groups.paragraph, enabled: canEdit && !!active && doc.blocks.length > 1, run: () => active && deleteBlock(active.id) },
    { id: "insert.rule", label: t("insert.rule"), group: groups.insert, keywords: "divider line hr", enabled: canEdit, run: () => insertBlock("divider", activeId ?? undefined, false) },
    { id: "view.properties", label: t("panels.properties"), group: groups.view, run: () => setRightTab("properties") },
    { id: "view.outline", label: t("panels.outline"), group: groups.view, run: () => setRightTab("outline") },
    { id: "view.pages", label: t("panels.pages"), group: groups.view, run: () => setRightTab("pages") },
    { id: "file.pdf", label: t("menu.exportPdf"), group: groups.file, keywords: "print", enabled: !printing, run: () => void exportPdf() },
    { id: "file.html", label: t("menu.exportHtml"), group: groups.file, run: () => void exportHtml() },
    { id: "file.markdown", label: t("menu.exportMarkdown"), group: groups.file, run: () => void exportMarkdown() },
  ];
  const commands = useCommands(commandList, { scope: rootRef });

  const menu: DropMenuItem[] = useMemo(
    () => [
      { label: t("menu.exportPdf"), onSelect: () => void exportPdf() },
      { label: t("menu.exportHtml"), onSelect: () => void exportHtml() },
      { label: t("menu.exportMarkdown"), onSelect: () => void exportMarkdown() },
    ],
    [t, exportPdf, exportHtml, exportMarkdown],
  );

  // ── The format bar (the options bar of a word processor) ──
  const toolbar = canEdit ? (
    <OptionsBar label={t("formatBar")}>
      <SelectField
        label={t("format.style")}
        value={textActive ? active!.type : "p"}
        options={STYLES.map((type) => ({ value: type, label: styleLabel(type) }))}
        onChange={(type) => active && (type === "ul" || type === "ol" || type === "todo" ? toggleList(type) : setBlockType(active.id, type))}
        className="w-[124px]"
      />
      <OptionsSeparator />
      <span className="inline-flex items-center gap-0.5">
        <MarkButton label={t("format.bold")} on={marks.bold} disabled={!textActive} onPress={() => exec("bold")}>
          <b>B</b>
        </MarkButton>
        <MarkButton label={t("format.italic")} on={marks.italic} disabled={!textActive} onPress={() => exec("italic")}>
          <i className="font-serif">I</i>
        </MarkButton>
        <MarkButton label={t("format.underline")} on={marks.underline} disabled={!textActive} onPress={() => exec("underline")}>
          <u>U</u>
        </MarkButton>
        <MarkButton label={t("format.strikethrough")} on={marks.strike} disabled={!textActive} onPress={() => exec("strikeThrough")}>
          <s>S</s>
        </MarkButton>
        <MarkButton label={t("format.inlineCode")} disabled={!textActive} onPress={inlineCode}>
          <span className="font-mono text-[10.5px]">{"<>"}</span>
        </MarkButton>
      </span>
      {codeLink && (
        <>
          <OptionsSeparator />
          <span className="inline-flex items-center gap-0.5">
            {(["left", "center", "right", "justify"] as const).map((a) => (
              <MarkButton key={a} label={alignLabel(a)} on={alignable && (active!.align ?? "left") === a} disabled={!alignable} onPress={() => active && setBlockAlign(active.id, a)}>
                {{ left: <DocGlyph.AlignLeft />, center: <DocGlyph.AlignCenter />, right: <DocGlyph.AlignRight />, justify: <DocGlyph.AlignJustify /> }[a]}
              </MarkButton>
            ))}
          </span>
        </>
      )}
      <OptionsSeparator />
      <span className="inline-flex items-center gap-0.5">
        <MarkButton label={t("styles.bulleted")} on={active?.type === "ul"} disabled={!textActive} onPress={() => toggleList("ul")}>
          <DocGlyph.Bullets />
        </MarkButton>
        <MarkButton label={t("styles.numbered")} on={active?.type === "ol"} disabled={!textActive} onPress={() => toggleList("ol")}>
          <DocGlyph.Numbered />
        </MarkButton>
        <MarkButton label={t("styles.checklist")} on={active?.type === "todo"} disabled={!textActive} onPress={() => toggleList("todo")}>
          <DocGlyph.Checklist />
        </MarkButton>
      </span>
      <OptionsSeparator />
      {opPanel("link", <DocGlyph.Link />)}
      {opPanel("insertImage", <DocGlyph.Image />)}
      {opPanel("findReplace", <DocGlyph.Find />)}
    </OptionsBar>
  ) : undefined;

  // ── The right dock: Properties, Outline, Pages ──
  const properties = (
    <Inspector label={t("panels.properties")}>
      {!textActive && !canEdit && <InspectorEmpty>{t("properties.readOnly")}</InspectorEmpty>}
      {textActive && (
        <InspectorSection title={t("properties.paragraph")} id="paragraph">
          <FieldRow label={t("format.style")}>
            <SelectField
              label={t("format.style")}
              value={active!.type}
              options={STYLES.map((type) => ({ value: type, label: styleLabel(type) }))}
              onChange={(type) => setBlockType(active!.id, type)}
              className="w-full"
            />
          </FieldRow>
          {alignable && (
            <FieldRow label={t("properties.align")}>
              <SegmentedField
                label={t("properties.align")}
                value={active!.align ?? "left"}
                options={(["left", "center", "right", "justify"] as const).map((a) => ({
                  value: a,
                  label: alignLabel(a),
                  icon: { left: <DocGlyph.AlignLeft />, center: <DocGlyph.AlignCenter />, right: <DocGlyph.AlignRight />, justify: <DocGlyph.AlignJustify /> }[a],
                }))}
                onChange={(a) => setBlockAlign(active!.id, a)}
              />
            </FieldRow>
          )}
        </InspectorSection>
      )}
      {codeLink && canEdit && (
        <InspectorSection title={t("properties.page")} id="page">
          <FieldRow label={t("properties.paper")}>
            <SegmentedField<Paper>
              label={t("properties.paper")}
              value={doc.page?.paper ?? "letter"}
              options={[
                { value: "letter", label: t("paper.letter") },
                { value: "a4", label: t("paper.a4") },
              ]}
              onChange={(paper) => setPage({ paper })}
            />
          </FieldRow>
          <FieldRow label={t("properties.typeface")}>
            <SegmentedField<PageFont>
              label={t("properties.typeface")}
              value={doc.page?.font ?? "sans"}
              options={(["sans", "serif", "mono"] as const).map((f) => ({
                value: f,
                label: { sans: t("typeface.sans"), serif: t("typeface.serif"), mono: t("typeface.mono") }[f],
                icon: <span style={{ fontFamily: pageFontStack(f) }}>{{ sans: t("typeface.sans"), serif: t("typeface.serif"), mono: t("typeface.mono") }[f]}</span>,
              }))}
              onChange={(font) => setPage({ font })}
            />
          </FieldRow>
          <FieldRow label={t("properties.title")}>
            <input
              aria-label={t("properties.title")}
              value={doc.meta?.title ?? ""}
              placeholder={stem(fileName).replace(/\.page$/i, "")}
              onChange={(e) => setTitle(e.target.value)}
              className="border-line hover:border-line-strong focus:border-accent text-text placeholder:text-muted h-6 w-full min-w-0 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none"
            />
          </FieldRow>
        </InspectorSection>
      )}
      {canEdit && (
        <QuickActions
          actions={[
            { id: "insert.rule", label: t("insert.rule"), icon: <DocGlyph.Rule />, run: () => commands.run("insert.rule") },
            ...([
              ["block.up", <KitIcon.MoveUp />],
              ["block.down", <KitIcon.MoveDown />],
              ["block.delete", <KitIcon.Trash />],
            ] as const)
              .filter(([id]) => commands.get(id)?.enabled !== false)
              .map(([id, icon]) => ({ id, label: commands.get(id)!.label, icon, run: () => commands.run(id) })),
          ]}
        />
      )}
    </Inspector>
  );

  const outlinePanel = outline.length ? (
    <nav aria-label={t("panels.outline")} className="flex flex-col gap-0.5 px-2 py-1.5 text-[12.5px]" data-outline="">
      {outline.map((h) => (
        <button
          key={h.id}
          type="button"
          aria-current={h.id === currentHeading ? "location" : undefined}
          onClick={() => goToBlock(h.id)}
          // ComputaCo inset rounded-rect row: each deeper heading level steps in by 12px.
          style={{ paddingInlineStart: `${10 + (h.type === "h1" ? 0 : h.type === "h2" ? 12 : 24)}px` }}
          className={cn(
            "flex min-h-8 w-full items-center truncate rounded-lg py-1 pr-2.5 text-left transition-colors",
            h.id === currentHeading
              ? "bg-panel-2 text-text-strong font-medium"
              : "text-text-soft hover:bg-panel-2/60 hover:text-text-strong",
            h.type === "h1" ? "font-medium" : h.type === "h3" ? "text-[12px]" : "",
          )}
        >
          {h.text}
        </button>
      ))}
    </nav>
  ) : (
    <InspectorEmpty>{t("outline.empty")}</InspectorEmpty>
  );

  const pagesPanel = (
    <div role="list" aria-label={t("panels.pages")} className="flex flex-col items-center gap-3 overflow-y-auto py-3" data-pages="">
      {Array.from({ length: layout.pages }, (_, p) => {
        return (
          <button
            key={p}
            type="button"
            role="listitem"
            aria-label={t("status.pageOf", { page: p + 1, count: layout.pages })}
            aria-current={p === pageInView ? "page" : undefined}
            onClick={() => goToPage(p + 1)}
            className="group flex flex-col items-center gap-1"
          >
            <PageThumb blocks={doc.blocks.filter((_, i) => layout.page[i]! <= p && p <= layout.endPage[i]!)} paper={paper} on={p === pageInView} />
            <span className={cn("font-mono text-[10.5px] tabular-nums", p === pageInView ? "text-text" : "text-muted")}>{p + 1}</span>
          </button>
        );
      })}
    </div>
  );

  // In a code block Enter is a new line (onBlockKeyDown).
  const hints =
    active?.type === "code"
      ? [
          { keys: t("hints.enterKeys"), text: t("hints.newLine") },
          { keys: t("hints.leaveCodeKeys"), text: t("hints.leaveCode") },
          { keys: showShortcut("Mod+K"), text: t("hints.commands") },
        ]
      : [
          { keys: t("hints.enterKeys"), text: t("hints.enter") },
          { keys: t("hints.shiftEnterKeys"), text: t("hints.shiftEnter") },
          { keys: showShortcut("Mod+K"), text: t("hints.commands") },
        ];

  const rows = doc.blocks.map((block, i) => (
    <BlockRow
      key={`${seed}:${block.id}`}
      block={block}
      ordinal={ordinalFor(doc.blocks, i)}
      marginTop={layout.marginTop[i] ?? 0}
      canEdit={canEdit}
      onHtml={setBlockHtml}
      onToggleCheck={toggleCheck}
      onKeyDown={onBlockKeyDown}
      registerRef={registerRef}
      registerRow={registerRow}
      onFocusBlock={(id) => {
        setActiveId(id);
        if (palette) dismissPalette();
      }}
      onSelectImage={selectImageBlock}
      onPasteImage={pasteImage}
      registerImageRef={registerImageRef}
      imageSelected={palette?.selection.blockId === block.id}
      imageSrc={imageSrc(block)}
    />
  ));

  return (
    <div ref={rootRef} className="relative flex h-full min-h-0 flex-col" data-op-root="">
      <FocusFrame
        fileName={fileName}
        kind="Document"
        onExit={onClose}
        onRename={canEdit ? onRename : undefined}
        onSave={canEdit ? () => void doSave(true) : undefined}
        saveState={busy ? "saving" : savedFlash ? "saved" : dirty ? "idle" : "saved"}
        canSave={canEdit}
        onUndo={canEdit ? undo : undefined}
        onRedo={canEdit ? redo : undefined}
        canUndo={past.current.length > 0}
        canRedo={future.current.length > 0}
        toolbar={toolbar}
        right={rightTab === "outline" ? outlinePanel : rightTab === "pages" ? pagesPanel : properties}
        rightTabs={[
          { id: "properties", label: t("panels.properties"), icon: "sliders" },
          { id: "outline", label: t("panels.outline"), icon: "list" },
          { id: "pages", label: t("panels.pages"), icon: "doc" },
        ]}
        rightActiveTab={rightTab}
        onRightTabChange={(id) => setRightTab(id as typeof rightTab)}
        status={
          <StatusBar
            zoom={narrow ? undefined : { value: zoom, onChange: setZoomSet, onFit: () => setZoomSet(null), presets: ZOOMS }}
            navigator={narrow ? undefined : { index: pageInView + 1, count: layout.pages, onChange: goToPage, label: t("status.page") }}
            hints={canEdit ? hints : undefined}
            facts={[t("status.words", { count: words }), ...(layout.pages === 1 && !narrow ? [t("status.onePage")] : [])]}
          />
        }
        menu={menu}
      >
        <div
          ref={scrollRef}
          className="cagi-scroll bg-panel-2 h-full overflow-auto"
          // The ground, as the gaps of a split block paint it (inside the paper the tokens are the paper's).
          style={{ ["--doc-ground" as string]: "var(--panel-2)" }}
          onScroll={(e) => {
            const top = e.currentTarget.scrollTop;
            setView((v) => ({ ...v, top }));
          }}
          onMouseDown={(e) => e.target === e.currentTarget && dismissPalette()}
        >
          {docxFile && (
            <div className="sticky left-0 top-0 z-10">
              <ImportNotice capability={capability} importedFrom={importedFrom} native=".page.tsx" />
            </div>
          )}
          {codeLink && (
            <div className="sticky left-0 top-0 z-10">
              <CodeSourceBanners
                file={codeLink.code.file}
                problem={codeLink.code.problem}
                problemKind={codeLink.code.problemKind}
                blocked={codeLink.code.blocked}
                onOpen={onOpenPart && codeLink.code.file ? () => onOpenPart(codeLink.code.file!, "code") : undefined}
                onDismissProblem={codeLink.code.dismissProblem}
                onDismissBlocked={codeLink.code.dismissBlocked}
              />
            </div>
          )}
          {narrow ? (
            <div
              className="doc-paper min-h-full px-5 py-6"
              style={{ fontFamily: pageFontStack(doc.page?.font) }}
              onMouseDown={clickPage}
            >
              <div ref={pageRef}>{rows}</div>
            </div>
          ) : (
            <div className="relative mx-auto" style={{ width: paper.width * zoom, height: (layout.pages * pitch - BETWEEN) * zoom, margin: `${AROUND}px auto` }}>
              <div className="doc-paper absolute left-0 top-0" style={{ width: paper.width, transform: `scale(${zoom})`, transformOrigin: "0 0", fontFamily: pageFontStack(doc.page?.font) }}>
                {Array.from({ length: layout.pages }, (_, p) => (
                  <div key={p} data-sheet={p + 1} className="doc-sheet absolute left-0" style={{ top: p * pitch, width: paper.width, height: paper.height }} onMouseDown={clickPage} />
                ))}
                <div ref={pageRef} className="relative" style={{ left: paper.margin, top: paper.margin, width: paper.width - 2 * paper.margin }} onMouseDown={clickPage}>
                  {rows}
                </div>
              </div>
            </div>
          )}
        </div>
        {canEdit && (
          <SelectionPalette actions={paletteActions} anchorRect={palette?.anchor ?? null} onDismiss={dismissPalette} editorId="docs" selectionKind={palette?.selection.kind ?? ""} />
        )}
        <ToolSearch commands={commands} />
        <BlockEditorStyles />
        <input
          ref={pictureInput}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          data-docs-picture=""
          onChange={(e) => {
            picked.current?.(e.currentTarget.files?.[0] ?? null);
            picked.current = null;
          }}
        />
        {printing && (
          <PrintSheets
            blocks={doc.blocks}
            metrics={printSetup(doc).metrics}
            width={printSetup(doc).width}
            font={doc.page?.font}
            imageSrc={imageSrc}
            onReady={printing}
          />
        )}
      </FocusFrame>
    </div>
  );
}

// ── A block row: the block, its alignment, and its place on its page ──────────────────────────────────────────────
function BlockRow({
  block,
  ordinal,
  marginTop,
  canEdit,
  onHtml,
  onToggleCheck,
  onKeyDown,
  registerRef,
  registerRow,
  onFocusBlock,
  onSelectImage,
  onPasteImage,
  registerImageRef,
  imageSelected,
  imageSrc,
}: {
  block: DocBlock;
  ordinal: number;
  marginTop: number;
  canEdit: boolean;
  onHtml: (id: string, html: string) => void;
  onToggleCheck: (id: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>, id: string) => void;
  registerRef: (id: string, el: HTMLElement | null) => void;
  registerRow: (id: string, el: HTMLElement | null) => void;
  onFocusBlock: (id: string) => void;
  /** An image has no DOM selection: a click selects it, which opens its floating bar. */
  onSelectImage: (id: string) => void;
  onPasteImage: (file: File, afterId: string) => void;
  registerImageRef: (id: string, el: HTMLElement | null) => void;
  imageSelected: boolean;
  imageSrc?: string;
}) {
  const view = (
    <BlockView block={block} ordinal={ordinal} canEdit={canEdit} onHtml={onHtml} onToggleCheck={onToggleCheck} onKeyDown={onKeyDown} registerRef={registerRef} onFocusBlock={onFocusBlock} onPasteImage={onPasteImage} imageSrc={imageSrc} />
  );
  return (
    // A paragraph's direction is its own text's: an Arabic sentence reads right to left in an English window, and
    // an English one keeps its left-to-right order in an Arabic one. `auto` takes the first strong character, and
    // a block the person aligned says its own side.
    <div dir="auto" ref={(el) => registerRow(block.id, el)} style={{ marginTop, textAlign: block.align && ALIGNED_TYPES.includes(block.type) ? block.align : undefined }}>
      {block.type === "image" && canEdit ? (
        <div
          ref={(el) => registerImageRef(block.id, el)}
          data-block-id={block.id}
          role="button"
          tabIndex={0}
          onClick={() => onSelectImage(block.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelectImage(block.id);
            }
          }}
          className={cn("cursor-pointer rounded-sm outline-none transition", imageSelected ? "ring-accent ring-2" : "focus-visible:ring-accent/50 focus-visible:ring-2")}
        >
          {view}
        </div>
      ) : (
        view
      )}
    </div>
  );
}

/** One format bar button: a mark or a paragraph setting, pressed when the selection has it. */
function MarkButton({ label, on, disabled, onPress, children }: { label: string; on?: boolean; disabled?: boolean; onPress: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      // On mousedown, so the page keeps its selection for the command.
      onMouseDown={(e) => {
        e.preventDefault();
        if (!disabled) onPress();
      }}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !disabled && (e.preventDefault(), onPress())}
      disabled={disabled}
      aria-label={label}
      aria-pressed={on}
      title={label}
      className={cn(
        "grid h-6 min-w-6 place-items-center rounded-[4px] px-1.5 text-[12px] transition-colors disabled:opacity-35",
        on ? "bg-accent-soft text-text-strong ring-line-strong ring-1 ring-inset" : "text-text-soft hover:bg-panel-3 hover:text-text",
      )}
    >
      {children}
    </button>
  );
}

/** A page in the Pages panel: a small sheet with a bar per block (a heading's bar is darker and thicker). */
function PageThumb({ blocks, paper, on }: { blocks: DocBlock[]; paper: { width: number; height: number; margin: number }; on: boolean }) {
  const w = 96;
  const h = Math.round((w * paper.height) / paper.width);
  const pad = Math.round((w * paper.margin) / paper.width);
  return (
    <span
      className={cn("doc-sheet relative block overflow-hidden", on ? "shadow-[0_0_0_2px_var(--accent)]" : "group-hover:shadow-[0_0_0_1px_var(--line-strong)]")}
      style={{ width: w, height: h, padding: pad }}
    >
      {blocks.slice(0, 18).map((b) => {
        const heading = b.type === "h1" || b.type === "h2" || b.type === "h3";
        const len = Math.min(1, Math.max(0.2, blockText(b).length / 90));
        return b.type === "divider" ? (
          <span key={b.id} className="mb-1 block h-px w-full bg-[#d8d8d2]" />
        ) : b.type === "image" ? (
          <span key={b.id} className="mb-1 block h-6 w-full rounded-[1px] bg-[#e4e4de]" />
        ) : (
          <span key={b.id} className="mb-1 block rounded-[1px]" style={{ height: heading ? 3 : 2, width: `${len * 100}%`, background: heading ? "#3a3a36" : "#b9b9b2" }} />
        );
      })}
    </span>
  );
}

// ── The page is paper: light whatever the theme, as it prints ─────────────────────────────────────────────────────
function BlockEditorStyles() {
  return (
    <style>{`
      .doc-paper {
        --text: #1d1d1b; --text-strong: #0b0b0a; --text-soft: #4b4b47; --muted: #8b8b85;
        --line: #deded8; --line-strong: #c6c6bf; --panel: #ffffff; --panel-2: #f4f4f0;
        color: var(--text); color-scheme: light;
      }
      .doc-sheet { background: #fff; box-shadow: 0 0 0 1px rgba(0,0,0,.06), 0 1px 3px rgba(0,0,0,.14); }
      .doc-editable:empty:before {
        content: attr(data-placeholder);
        color: var(--muted);
        pointer-events: none;
      }
      .doc-editable a { text-decoration: underline; }
      .doc-editable code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.9em;
        padding: 0.05em 0.3em;
        border-radius: 0.3em;
        background: var(--panel-2);
      }
    `}</style>
  );
}

// ── shells ──────────────────────────────────────────────────────────────────
function LoadingShell({ fileName, onClose }: { fileName: string; onClose: () => void }) {
  const t = useTranslations("editors.docs.editor");
  return (
    <FocusFrame fileName={fileName} kind="Document" onExit={onClose}>
      <LoadingScreen label={t("loading")} />
    </FocusFrame>
  );
}

function ErrorShell({ fileName, url, message, onClose }: { fileName: string; url: string; message: string; onClose: () => void }) {
  const t = useTranslations("editors.docs.editor");
  return (
    <FocusFrame fileName={fileName} kind="Document" onExit={onClose}>
      <div className="grid h-full place-items-center p-6">
        <div className="text-muted flex max-w-md flex-col items-center gap-3 text-center">
          <Icons.Info className="h-7 w-7" />
          <p className="text-text text-sm">{message}</p>
          <div className="mt-1 flex items-center gap-2">
            <a
              href={url}
              download={fileName}
              className="rounded-pill border-line bg-panel text-text hover:bg-panel-2 inline-flex items-center gap-1.5 border px-4 py-2 text-sm transition"
            >
              <Icons.FileText className="h-3.5 w-3.5" /> {t("download")}
            </a>
            <button type="button" onClick={onClose} className="rounded-pill border-line text-text hover:bg-panel border px-4 py-2 text-sm transition">
              {t("close")}
            </button>
          </div>
        </div>
      </div>
    </FocusFrame>
  );
}

// ── small helpers ─────────────────────────────────────────────────────────────
function flash(set: (v: boolean) => void) {
  set(true);
  setTimeout(() => set(false), 1500);
}

function stem(name: string): string {
  const base = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  return base.includes(".") ? base.slice(0, base.lastIndexOf(".")) : base || "Document";
}

const PICTURE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const pictureType = (name: string) => PICTURE_TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

/** A picked picture's file name, as a ref may hold it: plain characters and its kind's extension. */
function pictureName(file: File): string {
  const ext = Object.entries(PICTURE_TYPES).find(([, type]) => type === file.type)?.[0] ?? file.name.split(".").pop()?.toLowerCase() ?? "png";
  const base = file.name.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N} _-]+/gu, "-").replace(/^[-\s]+|[-\s]+$/g, "") || "picture";
  return `${base}.${ext in PICTURE_TYPES ? ext : "png"}`;
}

/** `name`, or `name-2`, `name-3` … : the first that is free beside the page or already holds these bytes. */
async function freeName(name: string, bytes: Uint8Array, read: (path: string) => Promise<ArrayBuffer | null>): Promise<string> {
  const dot = name.lastIndexOf(".");
  for (let k = 1; ; k++) {
    const candidate = k === 1 ? name : `${name.slice(0, dot)}-${k}${name.slice(dot)}`;
    const there = await read(candidate).catch(() => null);
    if (!there) return candidate;
    const held = new Uint8Array(there);
    if (held.length === bytes.length && held.every((v, i) => v === bytes[i])) return candidate;
  }
}

/**
 * A code block's editable html as the block keeps it: its text, escaped, a line break a newline. Chrome writes a line
 * break as `<br>` and keeps one more at the end so an empty last line shows: that last one is not a line.
 */
function codeHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>\s*$/i, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(div|p)>\s*<(div|p)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
}

function escapeForHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 1-based ordinal of a block within its current run of `ol` items (for the numbered-list marker). */
function ordinalFor(blocks: DocBlock[], i: number): number {
  if (blocks[i]?.type !== "ol") return 0;
  let n = 1;
  for (let j = i - 1; j >= 0 && blocks[j]?.type === "ol"; j--) n++;
  return n;
}

/** Under Find and replace's form: how many matches the page has now, and what the last Apply replaced. */
function FindReplaceCount({ state }: { state: OperationPanelState }) {
  const t = useTranslations("editors.docs.editor");
  const matches = (state.preview?.value as { matches: number } | undefined)?.matches;
  const replaced = (state.result as { replaced: number } | undefined)?.replaced;
  return (
    <p className="text-muted flex justify-between gap-2 text-[11px] tabular-nums" aria-live="polite" data-find-count={matches ?? ""} data-replaced={replaced ?? ""}>
      <span>{state.preview?.pending ? t("findReplace.counting") : matches !== undefined ? t("findReplace.matches", { count: matches }) : ""}</span>
      <span>{replaced !== undefined ? t("findReplace.replaced", { count: replaced }) : ""}</span>
    </p>
  );
}

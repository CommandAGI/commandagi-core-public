"use client";
/**
 * HEADER & FOOTER AND BATES NUMBERING in their op panels (Acrobat's dialogs of the same names): what the panels show
 * beside the declared forms (declarations.ts `headerFooter`, `bates`), and what a file holds, for a panel to open on
 * and for Remove to be offered. On a `.pdf.tsx` they are its `<header>`, `<footer>` and `<bates>`.
 */
import { useEffect, useRef, useState } from "react";
import type { OperationPanelState } from "@commandagi/appkit-ui/operations";
import type { Pdf } from "../document.ts";
import { batesNumber, batesParams, headerFooterParams, paginationOf, type Bates, type HeaderFooter } from "../pagination.ts";
import { watermarkOf, watermarkParams, type WatermarkInfo } from "../watermark.ts";
import type { PdfDoc } from "../code.ts";
import { useTranslations } from "../messages";
import { pill } from "./app.ts";

const TOKENS = ["page", "pages", "date", "file"] as const;
const SLOT = /^(header|footer)(Left|Center|Right)$/;

/** The header and footer, the Bates numbers and the watermark a document holds now. */
export interface Held {
  headerFooter: HeaderFooter | null;
  bates: Bates | null;
  watermark: WatermarkInfo | null;
}

const read = new WeakMap<Pdf, Promise<Held>>();

/** What the open version holds: a `.pdf.tsx` says it in its code; a file is read once per version. */
export function heldBy(pdf: Pdf | null, code: PdfDoc | null): Promise<Held> {
  if (code) return Promise.resolve({ headerFooter: code.header || code.footer ? { ...(code.header ? { header: code.header } : {}), ...(code.footer ? { footer: code.footer } : {}) } : null, bates: code.bates ?? null, watermark: null });
  if (!pdf) return Promise.resolve({ headerFooter: null, bates: null, watermark: null });
  let p = read.get(pdf);
  if (!p) {
    p = Promise.all([paginationOf(pdf, "header-footer"), paginationOf(pdf, "bates"), watermarkOf(pdf)]).then(([hf, b, w]) => ({ headerFooter: hf as HeaderFooter | null, bates: b as Bates | null, watermark: w }));
    read.set(pdf, p);
  }
  return p;
}

/** `heldBy` for the version open now, for what is offered (Remove); null while it is read. */
export function useHeld(pdf: Pdf | null, code: PdfDoc | null): Held | null {
  const [held, setHeld] = useState<{ pdf: Pdf | null; code: PdfDoc | null; held: Held } | null>(null);
  useEffect(() => {
    let live = true;
    void heldBy(pdf, code).then(
      (h) => live && setHeld({ pdf, code, held: h }),
      () => live && setHeld({ pdf, code, held: { headerFooter: null, bates: null, watermark: null } }),
    );
    return () => {
      live = false;
    };
  }, [pdf, code]);
  return held && held.pdf === pdf && held.code === code ? held.held : null;
}

/** The values a panel opens with: what the file holds, so Apply updates it. */
export const openingValues = (id: "headerFooter" | "bates" | "watermark", held: Held): Record<string, unknown> | undefined =>
  id === "headerFooter" ? (held.headerFooter ? headerFooterParams(held.headerFooter) : undefined) : id === "watermark" ? (held.watermark ? watermarkParams(held.watermark) : undefined) : held.bates ? batesParams(held.bates) : undefined;

/**
 * The tokens of a header or footer, put in at the caret of the slot typed in last. The panel's form owns the fields,
 * so this follows focus inside the panel and sets the slot through the panel (`state.set`).
 */
export function HeaderFooterTokens({ params, state }: { params: Record<string, unknown>; state: OperationPanelState }) {
  const t = useTranslations("editors.pdf.pdfApp");
  const box = useRef<HTMLDivElement | null>(null);
  const last = useRef<{ field: string; el: HTMLInputElement } | null>(null);
  useEffect(() => {
    const form = box.current?.closest<HTMLElement>("[data-operation]");
    if (!form) return;
    const slotOf = (el: EventTarget | null) => {
      const field = el instanceof HTMLInputElement ? el.closest<HTMLElement>("[data-field]")?.dataset.field : undefined;
      return field && SLOT.test(field) ? { field, el: el as HTMLInputElement } : null;
    };
    const onFocus = (e: FocusEvent) => {
      const slot = slotOf(e.target);
      if (slot) last.current = slot;
    };
    last.current = slotOf(document.activeElement) ?? last.current;
    form.addEventListener("focusin", onFocus);
    return () => form.removeEventListener("focusin", onFocus);
  }, []);
  const insert = (token: string) => {
    const at = last.current;
    if (!at) return;
    const value = typeof params[at.field] === "string" ? (params[at.field] as string) : "";
    const s = Math.min(at.el.selectionStart ?? value.length, value.length), e = Math.min(at.el.selectionEnd ?? s, value.length);
    state.set(at.field, `${value.slice(0, s)}{${token}}${value.slice(e)}`);
    const caret = s + token.length + 2;
    requestAnimationFrame(() => (at.el.focus(), at.el.setSelectionRange(caret, caret)));
  };
  return (
    <div ref={box} className="flex flex-wrap items-center gap-1.5 py-1" aria-label={t("hf.insert")} role="group">
      <span className="text-text-soft mr-1 text-[11px]">{t("hf.insert")}</span>
      {TOKENS.map((k) => (
        // The slot keeps its focus and its caret while a token's button is pressed.
        <button key={k} type="button" className={pill} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(k)} data-token={k}>
          {t(`hf.${k}`)}
        </button>
      ))}
    </div>
  );
}

/** The first and the last number the open file's pages get with the values now. */
export function BatesRange({ params, pages }: { params: Record<string, unknown>; pages: number }) {
  const start = typeof params.start === "number" ? params.start : 1;
  const spec = { prefix: String(params.prefix ?? ""), suffix: String(params.suffix ?? ""), digits: typeof params.digits === "number" ? params.digits : 6 };
  return (
    <p className="text-text-soft py-1 font-mono text-[11.5px] tabular-nums" data-bates-preview="">
      {batesNumber(spec, start)} – {batesNumber(spec, start + Math.max(pages, 1) - 1)}
    </p>
  );
}

"use client";

// Block rendering for the Document editor (DocEditor.tsx).
//
// Each DocBlock is rendered as a single contentEditable element appropriate to its type. The crucial
// detail is CARET STABILITY: a controlled `dangerouslySetInnerHTML` re-seeds the DOM on every keystroke
// and the caret jumps to the start. So we seed the editable's innerHTML EXACTLY ONCE per DOM node, leaving it
// uncontrolled thereafter — React never touches the inner HTML while the user types. We read the html back out on
// input (debounced by the parent) and on blur. Changing a block's *type* keeps its id but may change the element's
// name, which makes a new node: that node is seeded from the block, so the text survives the type switch.

import {
  createElement,
  useEffect,
  useRef,
  type ClipboardEvent,
  type DragEvent,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { cn } from "@commandagi/ui";
import type { DocBlock } from "@commandagi/app-docs/types";
import { escapeHtml, isRelativeImagePath, sanitizeInlineHtml } from "@commandagi/app-docs/document";
import { useTranslations } from "../messages";
import { withoutGaps } from "./sheets";

export interface BlockViewProps {
  block: DocBlock;
  canEdit: boolean;
  /** 1-based ordinal within the current run of `ol` items (for the numbered-list marker). */
  ordinal?: number;
  /** Read the current inner HTML back into state (called on input + blur). */
  onHtml: (id: string, html: string) => void;
  /** Toggle a todo's checked state. */
  onToggleCheck: (id: string) => void;
  /** Keydown on the editable (Enter / Backspace handling lives in the parent). */
  onKeyDown: (e: KeyboardEvent<HTMLElement>, id: string) => void;
  /** Register the editable DOM node so the parent can focus/measure it. */
  registerRef: (id: string, el: HTMLElement | null) => void;
  /** Track which block currently holds the selection (drives the format toolbar target). */
  onFocusBlock: (id: string) => void;
  /** A picture pasted into the block: put beside the page and named, an image block after `id`. Absent: read-only. */
  onPasteImage?: (file: File, afterId: string) => void;
  /** An image's picture as the browser can show it (a relative `src` read beside the page); absent: not read yet. */
  imageSrc?: string;
}

/** A single uncontrolled contentEditable that seeds its html once per DOM node. */
function Editable({
  block,
  canEdit,
  tag,
  className,
  placeholder,
  onHtml,
  onKeyDown,
  registerRef,
  onFocusBlock,
  onPasteImage,
}: BlockViewProps & {
  tag: "div" | "h1" | "h2" | "h3" | "li" | "blockquote";
  className: string;
  placeholder?: string;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const seeded = useRef<{ el: HTMLElement; id: string } | null>(null);

  // Seed the html ONCE per node and block id. A type switch (a paragraph to a heading) makes a new node for the same
  // block id, and a different block may take this slot on the same node. Never re-seed from typing, or the caret jumps.
  useEffect(() => {
    const el = ref.current;
    if (!el || (seeded.current?.el === el && seeded.current.id === block.id)) return;
    el.innerHTML = block.html ?? "";
    seeded.current = { el, id: block.id };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block.id, tag]);

  // Render the chosen tag via createElement so the dynamic tag name stays well-typed (a plain
  // intrinsic element, no union-of-JSX inference). All props are standard HTML attributes/handlers.
  return createElement(tag, {
    ref: (el: HTMLElement | null) => {
      ref.current = el;
      registerRef(block.id, el);
    },
    "data-block-id": block.id,
    "data-placeholder": placeholder,
    // A page is content, not chrome: each block takes the direction of its own first strong character, so an English
    // paragraph stays left to right in a right-to-left shell (and an Arabic one right to left in an English shell).
    // An empty block has no strong character and keeps the page's direction.
    dir: "auto",
    contentEditable: canEdit,
    suppressContentEditableWarning: true,
    spellCheck: true,
    role: "textbox",
    "aria-multiline": "false",
    className: cn(
      "doc-editable min-w-0 outline-none focus:outline-none",
      canEdit ? "cursor-text" : "cursor-default",
      className,
    ),
    onInput: (e: FormEvent<HTMLElement>) => onHtml(block.id, withoutGaps(e.currentTarget)),
    onBlur: (e: FocusEvent<HTMLElement>) => onHtml(block.id, withoutGaps(e.currentTarget)),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => onKeyDown(e, block.id),
    onFocus: () => onFocusBlock(block.id),
    onPaste: (e: ClipboardEvent<HTMLElement>) => {
      // A picture on the clipboard is a file: it is placed beside the page and named, as Insert image places one.
      const picture = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
      if (picture && onPasteImage) {
        e.preventDefault();
        onPasteImage(picture, block.id);
        return;
      }
      e.preventDefault();
      const rich = e.clipboardData.getData("text/html");
      const html = rich
        ? sanitizeInlineHtml(rich)
        : escapeHtml(e.clipboardData.getData("text/plain")).replace(/\r?\n/g, "<br/>");
      document.execCommand("insertHTML", false, html);
      onHtml(block.id, withoutGaps(e.currentTarget));
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      // A browser drop may inject arbitrary HTML/files into contentEditable. Treat it as text; image
      // insertion belongs to the explicit image-block flow.
      e.preventDefault();
      const text = e.dataTransfer.getData("text/plain");
      if (text) document.execCommand("insertHTML", false, escapeHtml(text));
      onHtml(block.id, withoutGaps(e.currentTarget));
    },
  });
}

/** Render one block by type. Divider/image are not contentEditable. */
export function BlockView(props: BlockViewProps) {
  const { block, canEdit, onToggleCheck } = props;
  const t = useTranslations("editors.docs.blocks");

  switch (block.type) {
    case "h1":
      return (
        <Editable
          {...props}
          tag="h1"
          placeholder={t("placeholder.heading1")}
          className="text-text-strong text-3xl font-bold leading-tight"
        />
      );
    case "h2":
      return (
        <Editable
          {...props}
          tag="h2"
          placeholder={t("placeholder.heading2")}
          className="text-text-strong text-2xl font-semibold leading-tight"
        />
      );
    case "h3":
      return (
        <Editable
          {...props}
          tag="h3"
          placeholder={t("placeholder.heading3")}
          className="text-text-strong text-xl font-semibold leading-snug"
        />
      );
    case "quote":
      // A centred or right-aligned quote has no rule at its left: the rule marks a left edge it does not have.
      return (
        <div className={block.align === "center" || block.align === "right" ? "px-4" : "border-line border-l-2 pl-4"}>
          <Editable
            {...props}
            tag="blockquote"
            placeholder={t("placeholder.quote")}
            className="text-text-soft text-base italic"
          />
        </div>
      );
    case "code":
      return (
        <pre className="bg-panel-2 overflow-x-auto rounded-xl p-3 text-sm">
          <Editable
            {...props}
            tag="div"
            placeholder={t("placeholder.code")}
            className="text-text whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed"
          />
        </pre>
      );
    case "ul":
      return (
        <div className="flex gap-2">
          <span
            aria-hidden
            className="bg-text-soft mt-[0.55em] h-1.5 w-1.5 shrink-0 rounded-full"
          />
          <Editable
            {...props}
            tag="li"
            placeholder={t("placeholder.listItem")}
            className="text-text flex-1 list-none text-base leading-relaxed"
          />
        </div>
      );
    case "ol":
      return (
        <div className="flex gap-2">
          <span aria-hidden className="text-text-soft mt-[0.1em] shrink-0 text-base tabular-nums">
            {props.ordinal ?? 1}.
          </span>
          <Editable
            {...props}
            tag="li"
            placeholder={t("placeholder.listItem")}
            className="text-text flex-1 list-none text-base leading-relaxed"
          />
        </div>
      );
    case "todo":
      return (
        <div className="flex gap-2">
          <button
            type="button"
            disabled={!canEdit}
            onClick={() => onToggleCheck(block.id)}
            aria-label={block.checked ? t("markNotDone") : t("markDone")}
            aria-pressed={!!block.checked}
            className={cn(
              "mt-[0.2em] grid h-5 w-5 shrink-0 place-items-center rounded-md border transition",
              block.checked
                ? "border-accent bg-accent text-[var(--btn-primary-fg)]"
                : "border-line bg-panel hover:bg-panel-2",
            )}
          >
            {block.checked && (
              <svg
                viewBox="0 0 16 16"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
              >
                <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>
          <Editable
            {...props}
            tag="div"
            placeholder={t("placeholder.todo")}
            className={cn(
              "flex-1 text-base leading-relaxed",
              block.checked ? "text-muted line-through" : "text-text",
            )}
          />
        </div>
      );
    case "divider":
      return <hr className="border-line my-2 border-0 border-t" />;
    case "image": {
      const src = props.imageSrc ?? (block.src && !isRelativeImagePath(block.src) ? block.src : undefined);
      return src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={block.alt ?? ""}
          className="mx-auto max-h-[600px] max-w-full rounded-xl"
        />
      ) : (
        <div className="border-line bg-panel-2 text-muted grid place-items-center rounded-xl border border-dashed px-4 py-8 text-sm">
          {t("image")}
        </div>
      );
    }
    default:
      return (
        <Editable
          {...props}
          tag="div"
          placeholder={t("placeholder.paragraph")}
          className="text-text text-base leading-relaxed"
        />
      );
  }
}

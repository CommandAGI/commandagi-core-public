"use client";

import * as React from "react";
import { useTranslations } from "../intl";
import { cn, Toggle, Select } from "@commandagi/ui";
import type { NGWidget } from "../types";
import { renameCaseRow } from "../caseTable";

/**
 * Inline parameter widgets — the controls that make this a real editor, not a diagram. Each renders a
 * single `NGWidget` and calls `onChange(value)` (→ `binding.setParam`). Scrubbing is coalesced to
 * animation frames so a drag doesn't spam the store. All monochrome + token-driven.
 */

export function WidgetControl({
  widget,
  disabled,
  onChange,
}: {
  widget: NGWidget;
  disabled?: boolean;
  onChange: (value: unknown) => void;
}) {
  const t = useTranslations("app.nodegraph.widgets");
  switch (widget.kind) {
    case "number":
      return <NumberWidget widget={widget} disabled={disabled} onChange={(v) => onChange(v)} />;
    case "text":
      return <TextWidget widget={widget} disabled={disabled} onChange={(v) => onChange(v)} />;
    case "toggle":
      return (
        <div className="flex items-center justify-between gap-2">
          {widget.label && <span className="text-text-soft truncate text-xs">{widget.label}</span>}
          <Toggle
            checked={widget.value}
            disabled={disabled}
            onChange={(v) => onChange(v)}
            label={widget.label}
          />
        </div>
      );
    case "select":
      return (
        <LabeledRow label={widget.label}>
          <Select
            value={widget.value}
            onChange={(v) => onChange(v)}
            options={widget.options}
            placeholder={t("selectPlaceholder")}
            disabled={disabled}
            className="h-7 w-full text-xs"
          />
        </LabeledRow>
      );
    case "color":
      return <ColorWidget widget={widget} disabled={disabled} onChange={(v) => onChange(v)} />;
    case "file":
      return <FileWidget widget={widget} disabled={disabled} onChange={(v) => onChange(v)} />;
    case "cases":
      return <CaseTableWidget widget={widget} disabled={disabled} onChange={(v) => onChange(v)} />;
    default:
      return null;
  }
}

// ── cases: the named alternatives arriving at a port ────────────────────────────────────────────

/**
 * A CASE TABLE. One row per wire, and the only editable field is the NAME.
 *
 * That asymmetry is the whole design. The obvious widget — an "add case" button and a node picker per
 * row — lets a person author a case with no wire and a wire with no case, which are the two states the
 * domain refuses; the table would spend most of its life in an error the person did not knowingly
 * cause. Deriving the rows from the fan-in removes both states from existence: the gesture that adds an
 * alternative is dragging a wire, which is also the gesture that shows it on the canvas.
 *
 * So the branch column is not a control. It is a statement of which node the row belongs to, and it is
 * how a reader connects a name to a wire they can see.
 */
function CaseTableWidget({
  widget,
  disabled,
  onChange,
}: {
  widget: Extract<NGWidget, { kind: "cases" }>;
  disabled?: boolean;
  onChange: (v: unknown) => void;
}) {
  const t = useTranslations("app.nodegraph.widgets");
  const port = widget.sourceName ?? widget.sourcePort;
  if (!widget.rows.length) {
    return (
      <LabeledRow label={widget.label}>
        <div className="border-line text-text-soft rounded-md border border-dashed px-2 py-1.5 text-xs leading-snug">
          {t("noAlternativesYet")} <span className="text-text">{port}</span> {t("eachBecomesCase")}
        </div>
      </LabeledRow>
    );
  }
  return (
    <LabeledRow label={widget.label}>
      <div className="flex flex-col gap-1">
        {widget.rows.map((row) => (
          <CaseRow
            key={row.node}
            name={row.name}
            branch={widget.titles?.[row.node] ?? row.node}
            disabled={disabled}
            onRename={(next) => onChange(renameCaseRow(widget.rows, row.node, next))}
          />
        ))}
      </div>
    </LabeledRow>
  );
}

function CaseRow({
  name,
  branch,
  disabled,
  onRename,
}: {
  name: string;
  branch: string;
  disabled?: boolean;
  onRename: (name: string) => void;
}) {
  const t = useTranslations("app.nodegraph.widgets");
  const [draft, setDraft] = React.useState(name);
  React.useEffect(() => setDraft(name), [name]);
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="text"
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={() => draft !== name && onRename(draft)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setDraft(name);
        }}
        className="border-line bg-bg text-text focus:border-accent h-7 min-w-0 flex-1 rounded-md border px-2 text-xs focus:outline-none disabled:opacity-50"
        aria-label={t("caseNameLabel", { branch })}
      />
      <span className="text-text-soft max-w-[45%] shrink-0 truncate text-[10.5px]" title={branch}>
        {branch}
      </span>
    </div>
  );
}

// ── file: inline media upload for a GenNode input (read to a data URI) ──────────────────────────────

function FileWidget({
  widget,
  disabled,
  onChange,
}: {
  widget: Extract<NGWidget, { kind: "file" }>;
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  const t = useTranslations("app.nodegraph.widgets");
  const ref = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState(false);
  const has = !!widget.value;
  const pick = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000)
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      onChange(`data:${file.type || "application/octet-stream"};base64,${btoa(bin)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-1.5" onPointerDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => ref.current?.click()}
        className={cn(
          "border-line flex h-7 flex-1 items-center justify-center gap-1 rounded-md border px-2 text-xs",
          has ? "bg-panel text-text-soft" : "bg-bg text-text hover:border-line-strong",
          (disabled || busy) && "opacity-50",
        )}
      >
        {busy ? t("loading") : has ? t("replaceFile") : (widget.label ?? "Upload file")}
      </button>
      {has && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange("")}
          className="text-text-soft text-xs underline"
          title={t("clear")}
        >
          {t("clear")}
        </button>
      )}
      <input
        ref={ref}
        type="file"
        accept={widget.accept}
        className="hidden"
        onChange={(e) => {
          void pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function LabeledRow({ label, children }: { label?: string; children: React.ReactNode }) {
  if (!label) return <>{children}</>;
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-text-soft truncate text-xs uppercase tracking-wide">{label}</span>
      {children}
    </label>
  );
}

// ── number: drag-to-scrub + type-in ──────────────────────────────────────────────────────────────

function NumberWidget({
  widget,
  disabled,
  onChange,
}: {
  widget: Extract<NGWidget, { kind: "number" }>;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  const t = useTranslations("app.nodegraph.widgets");
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const scrub = React.useRef<{ startX: number; startVal: number; moved: boolean } | null>(null);
  const raf = React.useRef<number | null>(null);
  const pending = React.useRef<number | null>(null);
  const step = widget.step ?? 1;

  const flush = React.useCallback(() => {
    raf.current = null;
    if (pending.current != null) {
      onChange(pending.current);
      pending.current = null;
    }
  }, [onChange]);

  const commit = React.useCallback(
    (v: number) => {
      let next = v;
      if (widget.min != null) next = Math.max(widget.min, next);
      if (widget.max != null) next = Math.min(widget.max, next);
      // snap to step precision to avoid float dust
      const decimals = (String(step).split(".")[1] ?? "").length;
      next = Number(next.toFixed(Math.min(6, decimals + 2)));
      pending.current = next;
      if (raf.current == null) raf.current = requestAnimationFrame(flush);
    },
    [flush, step, widget.min, widget.max],
  );

  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled || editing) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    scrub.current = { startX: e.clientX, startVal: widget.value, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = scrub.current;
    if (!s) return;
    const dx = e.clientX - s.startX;
    if (Math.abs(dx) > 2) s.moved = true;
    // fine scrub with shift; ~1 step per 6px otherwise.
    const perPx = (e.shiftKey ? step / 10 : step) / 6;
    commit(s.startVal + dx * perPx);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = scrub.current;
    scrub.current = null;
    if (raf.current != null) {
      cancelAnimationFrame(raf.current);
      flush();
    }
    if (s && !s.moved) {
      // a click (no drag) → enter type-in mode
      setDraft(String(widget.value));
      setEditing(true);
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    }
  };

  if (editing) {
    return (
      <div className="flex items-center gap-1.5">
        {widget.label && <span className="text-text-soft truncate text-xs">{widget.label}</span>}
        <input
          autoFocus
          type="number"
          value={draft}
          step={step}
          onChange={(e) => setDraft(e.target.value)}
          onPointerDown={(e) => e.stopPropagation()}
          onBlur={() => {
            const v = Number(draft);
            if (Number.isFinite(v)) commit(v);
            setEditing(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const v = Number(draft);
              if (Number.isFinite(v)) commit(v);
              setEditing(false);
            } else if (e.key === "Escape") setEditing(false);
          }}
          className="border-line bg-bg text-text focus:border-accent h-7 w-full min-w-0 rounded-md border px-2 text-xs tabular-nums focus:outline-none"
        />
      </div>
    );
  }

  return (
    <div
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      className={cn(
        "border-line bg-panel text-text flex h-7 select-none items-center justify-between gap-2 rounded-md border px-2 text-xs",
        disabled ? "opacity-50" : "hover:border-line-strong cursor-ew-resize",
      )}
      style={{ touchAction: "none" }}
      title={t("dragToScrub")}
    >
      {widget.label && <span className="text-text-soft truncate text-xs">{widget.label}</span>}
      <span className="tabular-nums">{formatNum(widget.value)}</span>
    </div>
  );
}

function formatNum(v: number): string {
  if (!Number.isFinite(v)) return "—";
  if (Number.isInteger(v)) return String(v);
  return v.toFixed(Math.abs(v) < 1 ? 3 : 2).replace(/'.?0+$/, "");
}

// ── text ──────────────────────────────────────────────────────────────────────────────────────

function TextWidget({
  widget,
  disabled,
  onChange,
}: {
  widget: Extract<NGWidget, { kind: "text" }>;
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  const [draft, setDraft] = React.useState(widget.value);
  React.useEffect(() => setDraft(widget.value), [widget.value]);
  return (
    <LabeledRow label={widget.label}>
      <input
        type="text"
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={() => draft !== widget.value && onChange(draft)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        className="border-line bg-bg text-text focus:border-accent h-7 w-full min-w-0 rounded-md border px-2 text-xs focus:outline-none disabled:opacity-50"
      />
    </LabeledRow>
  );
}

// ── color (monochrome-safe: a neutral swatch + hex field; status hues never live here) ─────────────

function ColorWidget({
  widget,
  disabled,
  onChange,
}: {
  widget: Extract<NGWidget, { kind: "color" }>;
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  const t = useTranslations("app.nodegraph.widgets");
  const ref = React.useRef<HTMLInputElement>(null);
  return (
    <LabeledRow label={widget.label}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={disabled}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => ref.current?.click()}
          className="border-line h-7 w-7 shrink-0 rounded-md border"
          style={{ background: widget.value }}
          aria-label={t("pickColor")}
        />
        <input
          ref={ref}
          type="color"
          value={/^#/.test(widget.value) ? widget.value : "#000000"}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onPointerDown={(e) => e.stopPropagation()}
          className="sr-only"
        />
        <input
          type="text"
          value={widget.value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onPointerDown={(e) => e.stopPropagation()}
          className="border-line bg-bg text-text focus:border-accent h-7 w-full min-w-0 rounded-md border px-2 text-xs tabular-nums focus:outline-none disabled:opacity-50"
        />
      </div>
    </LabeledRow>
  );
}

"use client";
/**
 * THE FORM FIELDS PANEL. Reading or filling: the fields by page with their values. Preparing a form (Acrobat's Prepare
 * Form): the fields of each page in their tab order (drag a row to move it; the page's rule above), and the picked
 * field's properties under the list: name, tooltip, default, options, required, read-only. Every change is one edit
 * of the file, or of the code on a `.pdf.tsx`.
 */
import { useEffect, useState, type DragEvent } from "react";
import { FieldRow, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import type { FieldInfo } from "../document.ts";
import { tabOrder, type TabOrder } from "../forms.ts";
import { Icon, type IconName } from "./icons.tsx";
import { Empty } from "./panels.tsx";
import { useTranslations } from "../messages";
import { cn, field as input, type AppCtx } from "./app.ts";

const row = "flex min-h-7 items-center gap-2 px-[var(--rdock-inset,14px)] text-[12px]";
const FIELD_ICON: Record<string, IconName> = { text: "form", checkbox: "checkbox", radio: "radio", dropdown: "dropdown", list: "list", button: "rectangle", signature: "sign" };

type Order = { page: number; rule: TabOrder | null; fields: string[] }[];

export function FieldsPanel({ ctx, preparing }: { ctx: AppCtx; preparing: boolean }) {
  const { info, pdf } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [order, setOrder] = useState<Order | null>(null);
  const [drag, setDrag] = useState<{ name: string; page: number; over: string | null } | null>(null);
  useEffect(() => {
    if (!preparing || !pdf) return setOrder(null);
    let alive = true;
    void tabOrder(pdf).then((o) => alive && setOrder(o), () => alive && setOrder(null));
    return () => {
      alive = false;
    };
  }, [preparing, pdf]);
  if (!info.fields.length) return <Empty title={t("fields.emptyTitle")} text={t(preparing ? "fields.emptyPreparing" : "fields.emptyText")} action={preparing ? undefined : { label: t("hub.prepare"), run: () => ctx.setMode("prepare") }} />;
  const value = (f: FieldInfo) => (f.type === "checkbox" ? (f.value ? t("fields.on") : t("fields.off")) : Array.isArray(f.value) ? f.value.join(", ") : typeof f.value === "string" ? f.value : f.type === "signature" ? (info.signatures.find((s) => s.field === f.name)?.signed ? t("fields.signed") : t("fields.unsigned")) : "");
  const pageOf = (f: FieldInfo) => f.widgets[0]?.page ?? -1;
  const pages = [...new Set(info.fields.map(pageOf))].sort((a, b) => a - b);
  // Preparing, a page lists its fields in tab order (what the file says), the rest after.
  const onPage = (p: number) => {
    const here = info.fields.filter((f) => pageOf(f) === p);
    const tab = order?.find((o) => o.page === p)?.fields ?? [];
    const rank = (f: FieldInfo) => (tab.includes(f.name) ? tab.indexOf(f.name) : tab.length);
    return preparing ? [...here].sort((a, b) => rank(a) - rank(b)) : here;
  };
  const drop = (p: number, before: string | null) => {
    const d = drag;
    setDrag(null);
    if (!d || d.page !== p || d.name === before) return;
    const names = onPage(p).map((f) => f.name).filter((n) => n !== d.name);
    const at = before ? names.indexOf(before) : names.length;
    names.splice(at < 0 ? names.length : at, 0, d.name);
    void ctx.run(t("fields.tabOrder"), () => ctx.edits.tabOrder(p, names));
  };
  const picked = preparing ? info.fields.find((f) => f.name === ctx.field) ?? null : null;
  return (
    <div className="flex min-h-0 flex-col" data-panel="fields">
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {pages.map((p) => {
          const rule = order?.find((o) => o.page === p)?.rule ?? null;
          return (
            <section key={p} data-fields-page={p}>
              <header className="text-text-soft flex h-7 items-center gap-2 px-[var(--rdock-inset,14px)] text-[11.5px] font-medium">
                <span className="min-w-0 flex-1 truncate">{p >= 0 ? t("comments.page", { page: info.pages[p]?.label ?? String(p + 1) }) : t("fields.nowhere")}</span>
                {preparing && p >= 0 && !ctx.edits.code && (
                  <select
                    aria-label={t("fields.tabOrder")}
                    title={t("fields.tabOrder")}
                    value={rule ?? "listed"}
                    onChange={(e) => {
                      const v = e.target.value;
                      void ctx.run(t("fields.tabOrder"), () => ctx.edits.tabOrder(p, v === "listed" ? onPage(p).map((f) => f.name) : (v as TabOrder)));
                    }}
                    className="text-text-soft h-6 rounded-sm bg-transparent text-[11px] outline-none"
                  >
                    <option value="listed">{t("fields.orderListed")}</option>
                    <option value="row">{t("fields.orderRow")}</option>
                    <option value="column">{t("fields.orderColumn")}</option>
                    <option value="structure">{t("fields.orderStructure")}</option>
                  </select>
                )}
              </header>
              {onPage(p).map((f) => {
                const on = picked?.name === f.name;
                return (
                  <div
                    key={f.name}
                    data-field={f.name}
                    aria-selected={preparing ? on : undefined}
                    draggable={preparing && p >= 0}
                    onDragStart={(e: DragEvent) => {
                      e.dataTransfer.effectAllowed = "move";
                      setDrag({ name: f.name, page: p, over: null });
                    }}
                    onDragOver={(e) => {
                      if (drag?.page !== p) return;
                      e.preventDefault();
                      if (drag.over !== f.name) setDrag({ ...drag, over: f.name });
                    }}
                    onDrop={(e) => (e.preventDefault(), drop(p, f.name))}
                    onDragEnd={() => setDrag(null)}
                    className={cn(row, "group cursor-default", on ? "bg-accent-soft" : "hover:bg-panel-3", drag?.over === f.name && drag.name !== f.name && "shadow-[inset_0_2px_0_var(--accent)]")}
                    onClick={() => {
                      if (preparing) ctx.setField(f.name);
                      if (f.widgets[0]) ctx.goTo(f.widgets[0].page, { rect: f.widgets[0].rect });
                    }}
                  >
                    {preparing && p >= 0 && (
                      <span className="text-muted -ml-1 cursor-grab opacity-0 group-hover:opacity-100" aria-hidden="true">
                        <Icon name="grip" size={12} />
                      </span>
                    )}
                    <span className="text-text-soft">
                      <Icon name={FIELD_ICON[f.type] ?? "form"} size={13} />
                    </span>
                    <span className="text-text min-w-0 flex-1 truncate">{f.name}</span>
                    {f.required && <span className="text-muted text-[11px]" title={t("fields.required")}>*</span>}
                    <span className="text-muted max-w-[45%] truncate text-right text-[11.5px]">{preparing && f.type === "radio" ? t("fields.buttons", { count: f.widgets.length }) : value(f)}</span>
                    {preparing && (
                      <button
                        type="button"
                        aria-label={t("fields.remove", { name: f.name })}
                        title={t("fields.remove", { name: f.name })}
                        className="text-muted hover:text-text grid h-6 w-6 place-items-center opacity-0 group-hover:opacity-100"
                        onClick={(e) => {
                          e.stopPropagation();
                          void ctx.run(t("fields.remove", { name: f.name }), () => ctx.edits.removeFields([f.name], []));
                        }}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    )}
                  </div>
                );
              })}
              {preparing && drag?.page === p && (
                <div className="h-3" onDragOver={(e) => (e.preventDefault(), drag.over !== null && setDrag({ ...drag, over: null }))} onDrop={(e) => (e.preventDefault(), drop(p, null))} />
              )}
            </section>
          );
        })}
      </div>
      {picked && <FieldInspector key={`${picked.name}:${JSON.stringify(picked)}`} ctx={ctx} f={picked} />}
    </div>
  );
}

/** The picked field's properties (Acrobat's field Properties, as an inspector section under the list). */
function FieldInspector({ ctx, f }: { ctx: AppCtx; f: FieldInfo }) {
  const t = useTranslations("editors.pdf.pdfApp");
  const set = (props: Parameters<AppCtx["edits"]["setField"]>[1]) => void ctx.run(t("fields.properties"), () => ctx.edits.setField(f.name, props));
  const text = (label: string, value: string, commit: (v: string) => void, extra: { placeholder?: string; name?: string } = {}) => (
    <FieldRow label={label}>
      <input
        aria-label={label}
        defaultValue={value}
        placeholder={extra.placeholder}
        data-field-prop={extra.name}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        onBlur={(e) => e.currentTarget.value !== value && commit(e.currentTarget.value)}
        className={cn(input, "h-6")}
      />
    </FieldRow>
  );
  const check = (label: string, on: boolean, commit: (v: boolean) => void, name: string) => (
    <FieldRow label={label}>
      <input type="checkbox" aria-label={label} data-field-prop={name} checked={on} onChange={(e) => commit(e.target.checked)} />
    </FieldRow>
  );
  const dflt = Array.isArray(f.default) ? f.default.join(", ") : (f.default ?? "");
  return (
    <div className="border-line shrink-0 border-t" data-field-inspector={f.name}>
      <InspectorSection title={t("fields.properties")}>
        {text(t("prepare.name"), f.name, (v) => v.trim() && void ctx.run(t("fields.rename"), async () => {
          await ctx.edits.renameField(f.name, v.trim());
          ctx.setField(f.name.includes(".") ? `${f.name.slice(0, f.name.lastIndexOf(".") + 1)}${v.trim()}` : v.trim());
        }), { name: "name" })}
        {f.type !== "signature" && text(t("fields.tooltip"), f.tooltip ?? "", (v) => set({ tooltip: v }), { name: "tooltip" })}
        {f.type === "radio" || f.type === "dropdown" ? (
          <FieldRow label={t("fields.default")}>
            <select aria-label={t("fields.default")} data-field-prop="default" value={typeof f.default === "string" ? f.default : ""} onChange={(e) => set({ default: e.target.value })} className={cn(input, "h-6")}>
              <option value="" />
              {(f.options ?? []).map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </FieldRow>
        ) : f.type === "text" ? (
          text(t("fields.default"), dflt, (v) => set({ default: v }), { name: "default" })
        ) : null}
        {(f.type === "dropdown" || f.type === "list") && (
          <FieldRow label={t("prepare.options")}>
            <textarea
              aria-label={t("prepare.options")}
              data-field-prop="options"
              defaultValue={(f.options ?? []).join("\n")}
              rows={Math.min(6, Math.max(2, (f.options ?? []).length))}
              onBlur={(e) => {
                const next = e.currentTarget.value.split("\n").map((s) => s.trim()).filter(Boolean);
                if (next.join("\n") !== (f.options ?? []).join("\n")) set({ options: next });
              }}
              className={cn(input, "h-auto py-1")}
            />
          </FieldRow>
        )}
        {f.type === "text" && check(t("fields.multiline"), !!f.multiline, (v) => set({ multiline: v }), "multiline")}
        {f.type !== "signature" && check(t("prepare.required"), f.required, (v) => set({ required: v }), "required")}
        {check(t("fields.readOnly"), f.readOnly, (v) => set({ readOnly: v }), "readOnly")}
      </InspectorSection>
    </div>
  );
}

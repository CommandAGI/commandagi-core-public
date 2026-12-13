"use client";
/**
 * WHAT A FILE CARRIES BEYOND ITS PAGES. Remove hidden information (Acrobat's and printcraft's tool): the right dock
 * lists each kind the file has, with what it holds, before anything is written; Remove writes once. And the
 * redaction's confirmation: where the file repeats the words under the marks (a title, a bookmark, a comment …), with
 * the choice to remove those too.
 */
import { useEffect, useState } from "react";
import { HIDDEN_CATEGORIES, removeHidden, repeatsOf, scanHidden, type HiddenCategory, type HiddenFound, type Repeat } from "../hidden.ts";
import { textUnderMarks, type RedactOptions, type RedactionMark } from "../redact.ts";
import { Icon } from "./icons.tsx";
import { Dialog, ModeBar } from "./tasks.tsx";
import { useTranslations } from "../messages";
import { cn, pill, primary, type AppCtx } from "./app.ts";
import type { ModeView } from "./tasks.tsx";

export function useHidden(ctx: AppCtx, on: boolean): ModeView {
  const { pdf } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [found, setFound] = useState<HiddenFound[] | null>(null);
  const [chosen, setChosen] = useState<Set<HiddenCategory>>(new Set());
  const [open, setOpen] = useState<HiddenCategory | null>(null);
  useEffect(() => {
    if (!on || !pdf) return setFound(null);
    let alive = true;
    void scanHidden(pdf).then(
      (f) => {
        if (!alive) return;
        const present = f.filter((x) => x.count > 0);
        setFound(present);
        setChosen(new Set(present.map((x) => x.category)));
      },
      () => alive && setFound([]),
    );
    return () => {
      alive = false;
    };
  }, [on, pdf]);
  const total = (found ?? []).filter((f) => chosen.has(f.category)).reduce((n, f) => n + f.count, 0);
  const remove = () =>
    void ctx.run(t("hidden.remove"), async () => {
      const cats = HIDDEN_CATEGORIES.filter((c) => chosen.has(c));
      let removed: Partial<Record<HiddenCategory, number>> = {};
      await ctx.doc.apply("Remove hidden information", async (p) => {
        const r = await removeHidden(p, cats);
        removed = r.report;
        return r.pdf;
      });
      ctx.setMode(null);
      ctx.notify(t("hidden.done", { count: Object.values(removed).reduce((n, x) => n + (x ?? 0), 0) }));
    });
  const list = (
    <div className="flex min-h-0 flex-col" data-panel="hidden">
      {found === null ? (
        <div className="text-muted px-3 py-4 text-[12px]">{t("hidden.scanning")}</div>
      ) : !found.length ? (
        <div className="px-3 py-4 text-[12px]" data-empty="">
          <div className="text-text font-medium">{t("hidden.noneTitle")}</div>
          <p className="text-muted leading-relaxed">{t("hidden.noneText")}</p>
        </div>
      ) : (
        <div className="min-h-0 overflow-y-auto py-1">
          {found.map((f) => (
            <section key={f.category} data-hidden={f.category}>
              <div className="hover:bg-panel-3 flex h-7 items-center gap-2 px-3 text-[12px]">
                <input type="checkbox" aria-label={t(`hidden.${f.category}`)} checked={chosen.has(f.category)} onChange={(e) => setChosen((s) => (e.target.checked ? new Set([...s, f.category]) : new Set([...s].filter((x) => x !== f.category))))} />
                <button type="button" className="text-text flex min-w-0 flex-1 items-center gap-1 text-left" aria-expanded={open === f.category} onClick={() => setOpen(open === f.category ? null : f.category)} disabled={!f.items.length}>
                  <span className="truncate">{t(`hidden.${f.category}`)}</span>
                  {f.items.length > 0 && <Icon name={open === f.category ? "up" : "down"} size={11} />}
                </button>
                <span className="text-muted font-mono text-[10.5px] tabular-nums">{f.count}</span>
              </div>
              {open === f.category && (
                <ul className="text-text-soft pb-1 pl-9 pr-3 text-[11.5px]">
                  {f.items.map((item, i) => (
                    <li key={i} className="truncate leading-5" title={item}>
                      {item}
                    </li>
                  ))}
                  {f.count > f.items.length && <li className="text-muted leading-5">{t("hidden.more", { count: f.count - f.items.length })}</li>}
                </ul>
              )}
            </section>
          ))}
          <p className="text-muted px-3 pt-2 text-[11px] leading-relaxed">{t("hidden.note")}</p>
        </div>
      )}
    </div>
  );
  return {
    right: { id: "hidden", label: t("hub.hidden"), icon: "eyeOff", content: list, dot: !!found?.length },
    bar: <ModeBar ctx={ctx} title={t("hub.hidden")} onCancel={() => ctx.setMode(null)} primaryLabel={t("hidden.remove")} onPrimary={remove} primaryDisabled={!total} status={found ? t("hidden.count", { count: total }) : undefined} />,
  };
}

/** The redaction's confirmation: what goes, and where the file repeats the words. */
export function RedactConfirm({ ctx, marks, opts, onClose, onDone }: { ctx: AppCtx; marks: (RedactionMark & { text?: string })[]; opts: RedactOptions; onClose: () => void; onDone: () => void }) {
  const { pdf, edits } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [repeats, setRepeats] = useState<Repeat[] | null>(null);
  const [alsoRepeats, setAlsoRepeats] = useState(true);
  useEffect(() => {
    // A .pdf.tsx says its metadata and bookmarks in its code: nothing elsewhere to look at.
    if (!pdf || edits.code) return setRepeats([]);
    let alive = true;
    void (async () => {
      const words = [...marks.map((m) => m.text ?? "").filter(Boolean), ...(await textUnderMarks(pdf, marks))];
      const r = await repeatsOf(pdf, words);
      if (alive) setRepeats(r);
    })().catch(() => alive && setRepeats([]));
    return () => {
      alive = false;
    };
  }, [pdf, edits.code, marks]);
  const go = () => {
    onClose();
    void ctx.run(t("redact.apply"), async () => {
      const withRepeats = !!repeats?.length && alsoRepeats;
      const report = await edits.redact(
        marks.map((m) => ({ page: m.page, rect: m.rect })),
        { ...opts, ...(withRepeats ? { repeats: true } : {}) },
      );
      onDone();
      if (!report) return ctx.notify(t("redact.doneCode"));
      const whole = report.whole.length ? ` ${t("redact.whole", { what: report.whole[0]!.what, why: report.whole[0]!.why, count: report.whole.length })}` : "";
      ctx.notify(`${t("redact.done", { glyphs: report.glyphs + report.strings, images: report.imagesRemoved + report.imagesCut, pages: report.pages.length })}${report.repeatsRemoved ? ` ${t("redact.repeatsDone", { count: report.repeatsRemoved })}` : ""}${whole}`);
    });
  };
  return (
    <Dialog
      title={t("redact.applyTitle")}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={pill} onClick={onClose}>
            {t("cancel")}
          </button>
          <button type="button" data-autofocus="" className={cn(pill, primary)} disabled={repeats === null} onClick={go}>
            {t("redact.applyConfirm", { count: marks.length })}
          </button>
        </>
      }
    >
      <div className="flex gap-3 pt-1">
        <span className="text-[color:var(--warn)] pt-0.5">
          <Icon name="warning" size={18} />
        </span>
        <div className="flex min-w-0 flex-col gap-2 leading-relaxed">
          <p className="text-text">{t("redact.warning", { count: marks.length, pages: new Set(marks.map((m) => m.page)).size })}</p>
          <p className="text-text-soft">{edits.code ? t("redact.warningCode") : t("redact.warningUndo")}</p>
          {!!repeats?.length && (
            <div className="border-line rounded-sm border px-2 py-1.5" data-repeats={repeats.length}>
              <label className="text-text flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={alsoRepeats} onChange={(e) => setAlsoRepeats(e.target.checked)} />
                <span>{t("redact.repeats", { count: repeats.length })}</span>
              </label>
              <ul className="text-text-soft mt-1 max-h-28 overflow-y-auto pl-6 text-[11.5px]">
                {repeats.map((r, i) => (
                  <li key={i} className="truncate leading-5" title={r.text}>
                    {t(`redact.repeat.${r.kind}`)} · {r.where}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

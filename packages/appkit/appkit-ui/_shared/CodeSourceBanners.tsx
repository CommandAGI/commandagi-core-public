"use client";
import { useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@commandagi/ui";
import { useTranslations } from "../messages";
import { usePaneChrome, useReadOnly } from "../paneChrome";
import { KitIcon } from "../studio/creative/icons";

/**
 * What an editor says when what it shows is code (docs/formats.md § code as the source of truth: the shared layer):
 * that the file is the source and each edit is written into it, why the last edit was not applied (the code computes
 * that value, a loop, …), and why the file could not be written or run. Each refusal names the place in the code;
 * "Open the code" opens the file beside the pane. The one banner of every family: a document in code, and the code
 * parts a native document holds (`notice` then says what they declare; `file` null shows only the alerts).
 *
 * In a workbench pane the source line is not a line: it is a quiet `</>` beside the file name in the pane's title
 * (paneChrome.ts), the sentence its tooltip and its accessible description, a click on it opens the code. The
 * refusals stay rows over the canvas until dismissed: they are about the last edit, now. A refusal of a number several
 * parts share offers "change all of them" (`changeAll.confirm`, an icon button whose tooltip names the parts): it makes
 * the edit again, writing that number. A part's drag may offer to move only that part (`changeAll.offset`): the edit is
 * written as a local offset of the part.
 *
 * A file this page cannot write (another person's Drive shared to view, what ships, a drive with no writer here) says
 * so when it opens, in the shell's words (`PaneChrome.readOnly`), with the ways forward (a copy in the person's Drive):
 * an edit there is refused before it is taken, never written and then failed. A problem says what failed: the edit
 * was not saved (`problemKind: "write"`) or the code did not run (`"run"`).
 */
export function CodeSourceBanners({
  file,
  notice,
  problem,
  problemKind,
  blocked,
  onOpen,
  onDismissProblem,
  onDismissBlocked,
  changeAll,
}: {
  /** The code file the source line names (null: no source line, only the alerts). */
  file: string | null;
  /** The source line's text, when it is not "{file} is the source of this document" (a code part's notice). */
  notice?: string;
  problem: string | null;
  /** What the problem is about (useCodeSession `problemKind`); absent: either. */
  problemKind?: "write" | "run" | null;
  blocked: string | null;
  onOpen?: () => void;
  onDismissProblem?: () => void;
  onDismissBlocked?: () => void;
  /** The refused edit writes a number these parts share, if the person chooses to change all of them, or an offset of one part. */
  changeAll?: { parts: string[]; confirm?: () => void; offset?: () => void; literal?: () => void };
}) {
  const t = useTranslations("editors.kit.code");
  const chrome = usePaneChrome();
  const readOnly = useReadOnly();
  const [readOnlySeen, setReadOnlySeen] = useState<string | null>(null);
  const describedBy = useId();
  const open = onOpen ? (
    <button type="button" className="text-accent hover:text-text shrink-0" onClick={onOpen}>
      {t("openTheCode")}
    </button>
  ) : null;
  const all = changeAll?.confirm ? (
    <button
      type="button"
      data-change-all=""
      className="text-accent hover:text-text grid h-5 w-6 shrink-0 place-items-center rounded-sm"
      title={t("changeAll", { parts: changeAll.parts.join(", ") })}
      aria-label={t("changeAll", { parts: changeAll.parts.join(", ") })}
      onClick={changeAll.confirm}
    >
      <KitIcon.Link size={13} />
    </button>
  ) : null;
  const one = changeAll?.offset ? (
    <button
      type="button"
      data-offset-only=""
      className="text-accent hover:text-text grid h-5 w-6 shrink-0 place-items-center rounded-sm"
      title={t("offsetOnly")}
      aria-label={t("offsetOnly")}
      onClick={changeAll.offset}
    >
      <KitIcon.OffsetPath size={13} />
    </button>
  ) : null;
  const literal = changeAll?.literal ? (
    <button
      type="button"
      data-break-out=""
      className="text-accent hover:text-text grid h-5 w-6 shrink-0 place-items-center rounded-sm"
      title={t("breakOut")}
      aria-label={t("breakOut")}
      onClick={changeAll.literal}
    >
      <KitIcon.Fx size={13} />
    </button>
  ) : null;
  const row = (cls: string, body: ReactNode, extra: Record<string, string>, dismiss?: () => void, withOpen = false, action: ReactNode = null) => (
    <div {...extra} className={cn("bg-panel flex shrink-0 items-center gap-3 border-b px-3 py-1.5 text-xs", cls)}>
      <span className="min-w-0 flex-1">{body}</span>
      {action}
      {withOpen && open}
      {dismiss && (
        <button type="button" className="text-muted hover:text-text shrink-0" onClick={dismiss}>
          {t("dismiss")}
        </button>
      )}
    </div>
  );
  const sentence = file !== null ? (notice ?? t("source", { file })) : "";
  const mark =
    file !== null && chrome?.title
      ? createPortal(
          <span data-code-part={file} className="order-1 inline-flex">
            <button
              type="button"
              onClick={onOpen}
              disabled={!onOpen}
              title={sentence}
              aria-describedby={describedBy}
              className="text-muted hover:text-text grid h-5 w-6 place-items-center rounded-sm disabled:cursor-default"
            >
              <KitIcon.Code size={13} />
              <span className="sr-only">{t("openTheCode")}</span>
            </button>
            <span id={describedBy} className="sr-only">
              {sentence}
            </span>
          </span>,
          chrome.title,
        )
      : null;
  return (
    <>
      {mark}
      {file !== null && !chrome?.title && row("border-line text-muted", sentence, { "data-code-part": file }, undefined, true)}
      {file !== null &&
        readOnly &&
        readOnlySeen !== readOnly.reason &&
        row(
          "border-warn text-warn",
          readOnly.reason,
          { role: "status", "data-read-only": "" },
          () => setReadOnlySeen(readOnly.reason),
          false,
          <>
            {readOnly.actions.map((a) => (
              <button key={a.id} type="button" data-read-only-action={a.id} className="text-accent hover:text-text shrink-0" onClick={a.run}>
                {a.label}
              </button>
            ))}
          </>,
        )}
      {problem &&
        row(
          "border-bad text-bad",
          t(problemKind === "write" ? "notSaved" : problemKind === "run" ? "didNotRun" : "problem", { message: problem }),
          { role: "alert" },
          onDismissProblem,
        )}
      {blocked && row("border-warn text-warn", t("blocked", { reason: blocked }), { role: "alert", "data-code-blocked": "" }, onDismissBlocked, true, <>{all}{one}{literal}</>)}
    </>
  );
}

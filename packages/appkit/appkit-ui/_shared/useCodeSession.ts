"use client";
/**
 * A DOCUMENT WHOSE SOURCE OF TRUTH IS CODE, IN A REACT EDITOR — the one session loop (`@commandagi/document/code/session`
 * `codeSession`: open, refuse, write, run again, watch) with the state an editor shows in `CodeSourceBanners`: why the
 * last edit was not applied (`blocked`) and why the file was not written or did not run (`problem`).
 *
 * The editor gives the file (`read`, `write`, `watchFile`), the run (the sandbox), its format's write-back and how to
 * show a document without an edit of its own (`show`). It calls `refusal(next)` before it takes an edit (an edit the
 * code cannot say is never taken) and `edited(next)` after. The view changes only when the file then declares
 * something other than what it shows: an edit refused when written (an undo), a run that differs from the edit, or a
 * change from elsewhere (an agent, a text editor).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { codeSession, type CodeSession } from "@commandagi/document/code/session";
import type { WriteBack } from "@commandagi/document/code/write-back";
import { useTranslations } from "../messages";
import { useReadOnly } from "../paneChrome";
import { refusalWords } from "./refusalWords";

/** What a problem is about: a write of the file that failed, or a run of it. */
export type ProblemKind = "write" | "run";

/** Why the view must change: an edit was refused, the file declares other than the edit, or it changed elsewhere. */
export type CodeShow = "refused" | "differs" | "outside";

export interface CodeSessionHost<D, X> {
  /** Whether the open file is a code file (else the hook does nothing). */
  enabled: boolean;
  fileName: string;
  /**
   * A new document that is not a file yet (the shell's untitled pane): it starts empty, and its edits are held in
   * memory until `save()` names it through `saveNew` (the editor's `onSave`). From then on each edit is saved there.
   */
  untitled?: boolean;
  saveNew?: (text: string) => Promise<void>;
  /** The name the person gives a new document (the editor's `nameDocument`; null: declined). */
  nameNew?: () => Promise<string | null>;
  read: (path: string) => Promise<ArrayBuffer | Uint8Array | string | null | undefined>;
  write?: (path: string, text: string, contentType?: string) => Promise<void>;
  watchFile?: (onChange: () => void) => () => void;
  /** Run the text: what it declares (an empty text declares the format's empty document). */
  run: (text: string) => Promise<X>;
  /** The document a declaration shows (default: the declaration itself). */
  view?: (declared: X) => D;
  writeBack: (text: string, before: X, after: D) => WriteBack;
  adopt?: (declared: X, shown: D) => X;
  same: (a: D, b: D) => boolean;
  /** The document the editor shows now. */
  shown: () => D | null;
  /** Show `doc` in place of what is shown, without an edit of its own (`outside`: the history starts again). */
  show: (doc: D, declared: X, why: CodeShow) => void;
}

export interface CodeSessionState<D, X = D> {
  session: CodeSession<D, X> | null;
  /** Read and run the file: the document it declares. */
  open(): Promise<D>;
  /** Why `next` cannot be written into the code (and shown as `blocked`), or null. */
  refusal(next: D): string | null;
  /** An edit was taken: write it into the file. */
  edited(next: D): void;
  /** Resolves when every queued write has been written and run. */
  settled(): Promise<void>;
  /** The explicit save: `settled()`, and an untitled document is named and written now (its first save). */
  save(): Promise<void>;
  /** The file's text as last read or written. */
  text(): string;
  /** The code file's name (null: a new document not saved yet). */
  file: string | null;
  blocked: string | null;
  problem: string | null;
  /** What `problem` is about: the edit was not written into the file, or the file did not run. */
  problemKind: ProblemKind | null;
  dismissBlocked(): void;
  dismissProblem(): void;
}

/** `Budget.sheet.tsx` → `Budget`. */
const codeStem = (name: string) => (name.split("/").pop() ?? name).replace(/(\.[a-z0-9]+)?\.(tsx|jsx|py|rs)$/i, "");

/**
 * `text` written for a file named `was`, for one named `now`, in any of the languages: the file's first comment
 * (`// was:` in TSX and Rust, `# was:` in Python), and the name the shell wrote on the root — an attribute
 * (`name="was"` in TSX and Python, `title="was"` on a page) or Rust's builder call (`.name("was")`).
 *
 * Only the shell's places: a paragraph, a heading or a deck's title slide that says `was` is the person's text, and
 * the first save keeps it.
 */
const renamed = (text: string, was: string, now: string) => {
  const w = was.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const quoted = (q: string) => now.replace(/\\/g, "\\\\").replace(new RegExp(q, "g"), `\\${q}`);
  return text
    .replace(new RegExp(`^(//|#) ${w}: `, "m"), (_, mark: string) => `${mark} ${now}: `)
    // The root's name or title, as an attribute (TSX `<deck name="…">`, Python `name="…"`), never a text node.
    .replace(new RegExp(`(^|[^\\w-])(name|title)(\\s*=\\s*)(["'])${w}\\4`, "gm"), (_, pre: string, key: string, eq: string, q: string) => `${pre}${key}${eq}${q}${quoted(q)}${q}`)
    // Rust's builder call, `.name("…")`.
    .replace(new RegExp(`((?:\\.|\\b)(?:name|title)\\(\\s*)"${w}"(\\s*\\))`, "g"), (_, open: string, close: string) => `${open}"${quoted('"')}"${close}`);
};

/**
 * `text`, written while the document was the pane's `untitled-1.<kind>.tsx`, for the name the person gave it: the first
 * edit of the empty file wrote the pane's name in the code's first comment and on the root (a deck's `name`, a page's
 * `title` when it has one).
 */
export const namedText = (text: string, untitledName: string, given: string): string => {
  const was = codeStem(untitledName), now = codeStem(given);
  return was === now ? text : renamed(text, was, now);
};

/**
 * The first save of an untitled document in code: ask its name (`nameNew`; else it keeps `fileName`), put that name in
 * place of the pane's (`untitled-1`) in the text the session holds, and write it through `saveNew` (the editor's
 * `onSave`). → the name given, or null when the person declined.
 */
export async function saveUntitled<D, X>(
  session: CodeSession<D, X>,
  host: { fileName: string; saveNew: (text: string) => Promise<void>; nameNew?: () => Promise<string | null> },
): Promise<string | null> {
  await session.settled();
  const given = host.nameNew ? await host.nameNew() : host.fileName;
  if (!given) return null;
  const held = session.current()?.text ?? "";
  const text = namedText(held, host.fileName, given);
  // The session knows the text before the file holds it: the folder's watch reports this write, and a text the session
  // does not know would count as a change from elsewhere (an edit made since would then be refused).
  const rebased = text !== held ? session.rebase(text) : Promise.resolve();
  await host.saveNew(text);
  await rebased;
  return given;
}

const decode = (raw: ArrayBuffer | Uint8Array | string) => (typeof raw === "string" ? raw : new TextDecoder().decode(raw));

export function useCodeSession<D, X = D>(host: CodeSessionHost<D, X>): CodeSessionState<D, X> {
  const t = useTranslations("editors.kit.code");
  const live = useRef(host);
  live.current = host;
  const [blocked, setBlocked] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [problemKind, setProblemKind] = useState<ProblemKind | null>(null);
  // The door that failed last: what the next problem is about.
  const failedAt = useRef<ProblemKind>("run");
  // Why the file cannot be written here (the pane's answer), said before an edit is taken, never after it.
  const readOnly = useReadOnly();
  const { enabled, fileName } = host;
  // An untitled document becomes a file at its first save; until then nothing is read or written. The file's name is
  // the host's (`fileName`, which follows a first save and a rename); `name` also holds the name just given, until the
  // host's next render says it. The session never starts again for a name: its history and its text stay.
  const named = useRef(!host.untitled);
  const name = useRef(fileName);
  if (!host.untitled) {
    named.current = true;
    name.current = fileName;
  }

  const session = useMemo(() => {
    if (!enabled) return null;
    const view = (x: X) => (live.current.view ? live.current.view(x) : (x as unknown as D));
    const s: CodeSession<D, X> = codeSession<D, X>({
      read: async () => {
        if (!named.current) return "";
        const raw = await live.current.read(name.current);
        return raw == null ? null : decode(raw);
      },
      write: async (text: string) => {
        if (!named.current) return;
        if (live.current.untitled) return live.current.saveNew?.(text);
        const write = live.current.write;
        failedAt.current = "write";
        if (!write) throw new Error(t("notWritable", { file: name.current }));
        await write(name.current, text, "text/plain");
        failedAt.current = "run";
      },
      run: (text) => {
        failedAt.current = "run";
        return live.current.run(text);
      },
      view,
      writeBack: (text, before, after) => live.current.writeBack(text, before, after),
      adopt: (x, shown) => (live.current.adopt ? live.current.adopt(x, shown) : x),
      same: (a, b) => live.current.same(a, b),
      shown: () => live.current.shown(),
      onDiffer: (declared, edited) => {
        if (live.current.shown() === edited) live.current.show(view(declared), declared, "differs");
      },
      onOutside: (declared) => {
        setBlocked(null);
        live.current.show(view(declared), declared, "outside");
      },
      onRefused: (reason, edited, declared) => {
        setBlocked(reason);
        if (declared && live.current.shown() === edited) live.current.show(view(declared), declared, "refused");
      },
      onProblem: (message) => {
        setProblem(message);
        setProblemKind(message ? failedAt.current : null);
      },
      say: refusalWords,
      watchFile: (onChange) => live.current.watchFile?.(() => named.current && onChange()) ?? (() => {}),
    });
    return s;
    // The session lives as long as the document is open here, whatever its file is named.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  return {
    session,
    open: () => (session ? session.open() : Promise.reject(new Error(`${fileName} is not a code file`))),
    refusal: (next) => {
      // A file this page cannot write takes no edit: it is refused here, in the words that say why, before the edit.
      const unwritable = session && !host.untitled && !live.current.write ? (readOnly?.reason ?? t("notWritable", { file: fileName })) : null;
      const reason = unwritable ?? session?.refusal(next) ?? null;
      if (reason) setBlocked(reason);
      return reason;
    },
    edited: (next) => session?.write(next),
    settled: () => session?.settled() ?? Promise.resolve(),
    save: async () => {
      await (session?.settled() ?? Promise.resolve());
      if (named.current || !session) return;
      const saveNew = live.current.saveNew;
      if (!saveNew) throw new Error(t("notWritable", { file: fileName }));
      const given = await saveUntitled(session, { fileName, saveNew, nameNew: live.current.nameNew });
      if (!given) return;
      named.current = true;
      name.current = given;
    },
    text: () => session?.current()?.text ?? "",
    file: host.untitled ? null : fileName,
    blocked,
    problem,
    problemKind,
    dismissBlocked: () => setBlocked(null),
    dismissProblem: () => setProblem(null),
  };
}

/** Follow changes to the open code file from elsewhere once it has been opened (`opened`). */
export function useCodeWatch<D, X>(session: CodeSession<D, X> | null, opened: boolean): void {
  useEffect(() => (session && opened ? session.watch() : undefined), [session, opened]);
}

// AN EDITOR'S OPEN CODE FILE — the one loop every editor runs when a document's source of truth is code (a `.sch.tsx`,
// a `.3d.tsx`, a `.draw.tsx`, a `.sheet.tsx`, a `.vid.tsx`, a `.company.tsx` …; docs/formats.md § code as the source of
// truth):
//
//   open      read the file, run it, show what it declares;
//   refusal   before an edit is taken: why the code cannot say it (a computed attribute, a loop, …), or null;
//   write     after an edit is taken: write it into the file as the smallest text edit (the format's adapter), run
//             the file again, and tell the editor what the file declares now (it changes the view only when that
//             differs from the edit);
//   watch     a change to the file from elsewhere (an agent, a text editor): read it, run it, show it.
//
// Writes and reads run one at a time, in order, so each write starts from the text the one before it left. The
// editor's own write is recognised by its text and not read back as an outside change. An edit made before an outside
// change that was read while the edit waited is never written over that change (`STALE`).
//
// `D` is the document the editor edits (an op graph, a workbook, a company); `X` is what a run of the file declares
// (the document and where each part was written; for a graph the two are one); `T` is the source's text — one file's
// (a string), or, for a document written in several files (a board and the schematic it names), the set of them. No
// DOM and no React: the editor gives it the file (read, write, watch), the run (the sandbox) and its format's
// write-back. `useCodeSession` (`@commandagi/appkit-ui`) is this loop for a React editor and one file.

import { english, type Said, type SayRefusal, type WriteChoice } from "./refusals.js";

/** An edit written into the source (`text`), or why it cannot be (`./write-back.ts` `WriteBack` for one file). */
export type SourceWrite<T> = { kind: "ok"; text: T } | { kind: "refused"; reason: string; at?: string; said?: Said; choice?: WriteChoice };

export interface CodeSessionOptions<D, X = D, T = string> {
  /** The source's text now (null when it cannot be read). */
  read(): Promise<T | null>;
  /** Replace the source's text (`previous`: the text it replaces). */
  write(text: T, previous: T): Promise<void>;
  /**
   * Run the text: what it declares (an empty text declares the format's empty document). `signal`: the check of an edit
   * said without a run stops its run when a newer edit is said (the run then rejects, `name` "AbortError").
   */
  run(text: T, opts?: { signal?: AbortSignal }): Promise<X>;
  /** Whether two texts are the same (default: `===`). */
  sameText?(a: T, b: T): boolean;
  /** Whether what a run of `text` reads besides `text` changed since the last run (a file it imports). */
  importsChanged?(text: T): Promise<boolean>;
  /** The document a declaration shows (default: the declaration itself). */
  view?(declared: X): D;
  /** The format's write-back of the edit `before` → `after` into `text`. */
  writeBack(text: T, before: X, after: D): SourceWrite<T>;
  /** A run's declaration with the ids of `shown` where both mean the same, so a view keeps its selection. */
  adopt?(declared: X, shown: D): X;
  /** Whether two documents say the same thing as code. */
  same(a: D, b: D): boolean;
  /** What the editor shows now (null before it shows anything). */
  shown(): D | null;
  /** The file's run after this editor's write of `edited`, when it says something else than `edited` does. */
  onDiffer?(declared: X, edited: D): void;
  /** A change from elsewhere, run: show it (and drop the history that would undo it). */
  onOutside?(declared: X): void;
  /** An edit taken that the code cannot say, found only when written (an undo): take it back and say why (`at`: where). */
  onRefused?(reason: string, edited: D, declared: X | null, at?: string, choice?: WriteChoice): void;
  /** A write or a run failed (null: the last one worked). */
  onProblem?(message: string | null): void;
  /**
   * The host's watch (absent: changes from elsewhere show on reopen). A document of several files (a board and its
   * schematic) gives `paths`; the host watches the folder and calls `onChange` for a change to any of them.
   */
  watchFile?: (onChange: () => void, paths?: () => readonly string[]) => () => void;
  /** The words of a refusal the engine said, in the viewer's language (default: English). Every reason passes here. */
  say?: SayRefusal;
  /**
   * An edit said without a run (`./literal-edit.ts`): what `text` declares, made from what the text in hand declared, or
   * null (the file runs). The write takes it at once; the file still runs after, out of the queue, and a run that does
   * not `agree` replaces it (docs/code-sandbox.md § an edit of one number).
   */
  /**
   * An edit the write-back refuses that the file held open may still say (a value the file computes; docs/code-sandbox.md
   * § an edit of a value the file computes). `can`: whether a refusal is one it is asked about; such an edit is taken,
   * not refused before it, and `write` finds its text, or says the refusal the file held open gives.
   */
  solve?: {
    can(refused: { reason: string; said?: Said }): boolean;
    write(current: { text: T; declared: X }, next: D, refused: SourceWrite<T> & { kind: "refused" }): Promise<SourceWrite<T>>;
  };
  speculate?: {
    declared(before: { text: T; declared: X }, text: T): Promise<X | null> | X | null;
    agrees(said: X, ran: X): boolean;
    /** Told each check's outcome (the measurements), and the text it checked. */
    checked?(agreed: boolean, text: T): void;
    /**
     * When a check may run: after the edit's own work (the 3D editor: its exact build landed), so the check's run does
     * not take the processor from it. A newer edit said while it waits replaces the text checked; a run already begun
     * is not stopped.
     */
    ready?(text: T): Promise<void>;
  };
}

export interface CodeSession<D, X = D, T = string> {
  /** Read and run the file: the document to show. */
  open(): Promise<D>;
  /** The text in hand and what it declares. */
  current(): { text: T; declared: X } | null;
  /** Why `next` cannot be written into the code, or null (null too while a write is still running: it checks then). */
  refusal(next: D): string | null;
  /** The same, with what the refusal is about (`at`: a node, a file) and what the editor may offer instead (`choice`). */
  refusalOf(next: D): { reason: string; at?: string; choice?: WriteChoice } | null;
  /** Write `next` into the file (queued). */
  write(next: D): void;
  /** Follow changes to the file from elsewhere. → stop. */
  watch(): () => void;
  /**
   * The source now holds `text`, written by the editor (a new document saved under the name it was given): run it and
   * take it as the text in hand. The view changes only where the text declares something else (a deck's name).
   */
  rebase(text: T): Promise<void>;
  /**
   * Run the text in hand again and take what it declares (a run that says more of it: its numbers' trace). `take` makes
   * what is kept of the run and of what was in hand. Queued.
   */
  rerun(take?: (ran: X, before: X) => X): Promise<void>;
  /** When every queued write and read has run. */
  settled(): Promise<void>;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Why an edit made before a change from elsewhere is not written over it. */
export const STALE = english({ key: "stale" });
/** How many changes from elsewhere an edit waiting in the queue may be older than (it is refused past that). */
const REPLACED_KEPT = 8;
/**
 * The pauses before a file read empty is read again, while it held text: a writer that empties a file before it writes
 * (Node's `writeFile`, so an agent's) shows it empty for a moment, and that moment is not an edit. A file still empty
 * after them is empty.
 */
const EMPTY_SETTLE_MS = [60, 150, 300];
const emptyText = (t: unknown) => (typeof t === "string" ? t.length === 0 : t instanceof Uint8Array ? t.byteLength === 0 : false);

export function codeSession<D, X = D, T = string>(o: CodeSessionOptions<D, X, T>): CodeSession<D, X, T> {
  const view = o.view ?? ((x: X) => x as unknown as D);
  const adopt = (x: X, shown: D | null) => (o.adopt && shown ? o.adopt(x, shown) : x);
  const sameText = o.sameText ?? ((a: T, b: T) => a === b);
  const say = o.say ?? english;
  /** A refusal's words: the engine's message in the viewer's language, else the adapter's own words. */
  const reasonOf = (r: { reason: string; said?: Said }) => (r.said ? say(r.said) : r.reason);
  let current: { text: T; declared: X } | null = null;
  /** Why the text in hand does not run: until it does, nothing can be written into it. */
  let broken: string | null = null;
  const brokenReason = () => say({ key: "broken", values: { error: broken ?? "" } });
  const run = async (text: T, signal?: AbortSignal) => {
    try {
      const declared = await o.run(text, ...(signal ? [{ signal }] : []));
      broken = null;
      return declared;
    } catch (e) {
      // A run stopped by its caller says nothing of the text.
      if (!signal?.aborted) broken = message(e);
      throw e;
    }
  };
  /** How many changes from elsewhere were taken; what each replaced, by that count before it (for an edit made then). */
  let outside = 0;
  const replaced = new Map<number, { text: T; declared: X }>();
  let queue: Promise<void> = Promise.resolve();
  let pending = 0;
  /** Every read of the file goes through here: an empty read of a file that held text is read again (EMPTY_SETTLE_MS). */
  const readSettled = async () => {
    let text = await o.read();
    for (const ms of EMPTY_SETTLE_MS) {
      if (text === null || !emptyText(text) || !current || emptyText(current.text)) break;
      await new Promise((r) => setTimeout(r, ms));
      text = await o.read();
    }
    return text;
  };
  const enqueue = (step: () => Promise<void>) => {
    pending++;
    queue = queue
      .then(step)
      .then(() => o.onProblem?.(null))
      .catch((e) => o.onProblem?.(message(e)))
      .finally(() => void pending--);
  };
  // THE CHECK OF AN EDIT SAID WITHOUT A RUN. One run at a time, of the newest text said so: a drag says many, and only
  // the last one is shown long. A run that disagrees replaces what was said and stops saying until a run agrees again,
  // since each later edit was said from it.
  let unchecked: { text: T; declared: X } | null = null;
  let checking: Promise<void> | null = null;
  /** Stops the check's run in flight: a newer edit said makes it moot (its text is no longer the newest). */
  let checkRun: AbortController | null = null;
  let trusted = true;
  const check = (): Promise<void> => {
    if (checking || !unchecked || !o.speculate) return checking ?? Promise.resolve();
    checking = (async () => {
      try {
        // The check waits for the edit's own work; each newer edit said meanwhile is the one it checks.
        let waited = unchecked!;
        while (o.speculate!.ready) {
          await o.speculate!.ready(waited.text).catch(() => {});
          if (unchecked === waited || !unchecked) break;
          waited = unchecked;
        }
        const said = unchecked;
        unchecked = null;
        if (!said) return;
        const stop = (checkRun = new AbortController());
        let ran: X;
        try {
          ran = await run(said.text, stop.signal);
        } catch (e) {
          // Stopped for a newer edit: the next check runs that one.
          if (stop.signal.aborted) return;
          throw e;
        } finally {
          if (checkRun === stop) checkRun = null;
        }
        const agreed = o.speculate!.agrees(said.declared, ran);
        o.speculate!.checked?.(agreed, said.text);
        trusted = agreed;
        if (agreed || !current || !sameText(current.text, said.text)) {
          // A later edit said from a graph that was wrong: the text in hand runs now.
          if (!agreed && current && !unchecked) unchecked = current;
          return;
        }
        const declared = adopt(ran, o.shown());
        current = { text: said.text, declared };
        o.onDiffer?.(declared, view(said.declared));
      } catch (e) {
        o.onProblem?.(message(e));
      } finally {
        checking = null;
      }
    })().then(check);
    return checking;
  };
  const refusalOf = (next: D): { reason: string; at?: string; choice?: WriteChoice } | null => {
    if (broken) return { reason: brokenReason() };
    if (pending || !current) return null;
    const r = o.writeBack(current.text, current.declared, next);
    if (r.kind === "refused" && !r.choice && o.solve?.can(r)) return null;
    return r.kind === "refused" ? { reason: reasonOf(r), ...(r.at ? { at: r.at } : {}), ...(r.choice ? { choice: r.choice } : {}) } : null;
  };
  return {
    async open() {
      const text = (await readSettled()) ?? ("" as T);
      const declared = await run(text);
      current = { text, declared };
      return view(declared);
    },
    current: () => current,
    refusal: (next) => refusalOf(next)?.reason ?? null,
    refusalOf,
    write(next) {
      const madeOn = outside;
      enqueue(async () => {
        if (madeOn !== outside) {
          // The edit was made on what the file declared before a change from elsewhere (an agent wrote the file while
          // the edit waited): written now, it would take that change back. An edit that says nothing new as code (a
          // view's own bookkeeping) is dropped; one that does is refused, and the editor shows the file as it is.
          const base = replaced.get(madeOn);
          const said = base && !broken ? o.writeBack(base.text, base.declared, next) : null;
          if (base && said?.kind === "ok" && sameText(said.text, base.text)) return;
          return o.onRefused?.(say({ key: "stale" }), next, current?.declared ?? null);
        }
        if (broken) return o.onRefused?.(brokenReason(), next, current?.declared ?? null);
        if (!current) return;
        let r = o.writeBack(current.text, current.declared, next);
        if (r.kind === "refused" && !r.choice && o.solve?.can(r)) r = await o.solve.write(current, next, r);
        if (r.kind === "refused") return o.onRefused?.(reasonOf(r), next, current.declared, r.at, r.choice);
        if (sameText(r.text, current.text)) return;
        await o.write(r.text, current.text);
        const before = current;
        // The file holds the new text now, whether or not it runs.
        current = { text: r.text, declared: current.declared };
        const spoken = o.speculate && trusted ? await Promise.resolve(o.speculate.declared(before, r.text)).catch(() => null) : null;
        if (spoken) {
          current = { text: r.text, declared: adopt(spoken, next) };
          unchecked = current;
          // A check already running checks a text no longer the newest: stopped, and the newest is checked.
          checkRun?.abort();
          void check();
          if (!o.same(view(current.declared), next)) o.onDiffer?.(current.declared, next);
          return;
        }
        const declared = adopt(await run(r.text), next);
        current = { text: r.text, declared };
        // The text in hand ran: the next edit may be said from it again.
        trusted = true;
        if (!o.same(view(declared), next)) o.onDiffer?.(declared, next);
      });
    },
    watch() {
      if (!o.watchFile) return () => {};
      return o.watchFile(() =>
        enqueue(async () => {
          const text = await readSettled();
          if (text === null || (current && sameText(text, current.text) && !(await o.importsChanged?.(text)))) return;
          const declared = adopt(await run(text), o.shown());
          if (current) replaced.set(outside, current);
          replaced.delete(outside - REPLACED_KEPT);
          outside++;
          current = { text, declared };
          o.onOutside?.(declared);
        }),
      );
    },
    rerun(take) {
      return new Promise((done) =>
        enqueue(async () => {
          try {
            if (current) {
              const ran = await run(current.text);
              current = { text: current.text, declared: take ? take(ran, current.declared) : adopt(ran, o.shown()) };
            }
          } finally {
            done();
          }
        }),
      );
    },
    rebase(text) {
      enqueue(async () => {
        const shown = o.shown();
        const declared = adopt(await run(text), shown);
        current = { text, declared };
        if (shown && !o.same(view(declared), shown)) o.onDiffer?.(declared, shown);
      });
      return queue;
    },
    // An edit said without a run is settled when its run has checked it.
    settled: async () => {
      await queue;
      while (checking || unchecked) await check();
    },
  };
}

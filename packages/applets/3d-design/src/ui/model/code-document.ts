/**
 * THE 3D EDITOR'S SIDE OF A DOCUMENT IN CODE (`<name>.3d.tsx`, `.3d.py`, `.3d.rs`; docs/formats.md § code as the source of truth): the one
 * session loop (`@commandagi/document/code/session`) over the store. It refuses an edit the file cannot say before the
 * store takes it, writes each edit the store took into the file, runs the file again and shows what it declares (its
 * code parts run). A change to the file from elsewhere (an agent, a text editor) is read and shown the same way. No
 * React here: the editor hands it the file's doors and the store's.
 */

import type { CodeRun, OpGraph } from "@commandagi/document/graph";
import { codeSession } from "@commandagi/document/code/session";
import { english, type SayRefusal } from "@commandagi/document/code/refusals";
import type { WriteBack, WriteChoice } from "@commandagi/document/code/write-back";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import type { CodeFeature, ThreeDDocument } from "@commandagi/3d-core/types";
import type { ReadRelative } from "@commandagi/document/package";
import { CODE_THREED, emptyThreeD, threeDMeaning } from "./code-source";
import { openDeclared, writeThreeD } from "./data-files";
import { codeInputsOf, collapseCode, expandPartCode, partForSave, writeDeclaredThreeD, writesEdits, type DeclaredFile } from "./code-parts";
import { canonical } from "@commandagi/document/graph";
import { elementEditGraph, literalEditGraph, numbersAfter, shapeEditGraph } from "@commandagi/document/code/literal-edit";
import type { ElementStep } from "@commandagi/document/code/declare";
import type { FileNumber } from "@commandagi/document/code/file-numbers";
import { spans } from "@commandagi/world/spans.js";
import { sourceValue, valueSources, type ValueSource } from "@commandagi/document/code/value-sources";
import type { ChangePath } from "@commandagi/document/code/element-changes";
import { literalText } from "@commandagi/document/code/jsx-source";
import { textRevision } from "@commandagi/document/code/revision";
import type { Said, SaidValue } from "@commandagi/document/code/refusals";


export interface CodeDocumentDoors {
  /** The file's name, read when it is used: it changes at a rename while the document stays open. */
  fileName: string;
  /** Read the file as it is now (the sibling door), or null. */
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  /** Read a data file the code names (`{ $file }`, a path relative to the file), or null. */
  readFile?: ReadRelative;
  /** Write a data file the code names (an image, a large array), before the code that names it. */
  writeFile?(path: string, bytes: Uint8Array): Promise<void>;
  /** Run the file's text in the sandbox: the graph it declares. `traced`: with each of its numbers traced to what it sets. */
  evaluate(text: string, traced: boolean, signal?: AbortSignal): Promise<OpGraph>;
  /**
   * The file held open in the sandbox for its edits' value traces (`elementSession`): `open` a text (the numbers the
   * session moves, or null), and `step` from one set of their values to another (the elements' changes; null when the
   * session is gone). An edit of a number that flows through the file's helpers, loops and arithmetic is said from a step.
   */
  elements?: {
    /** `prime`: an open ahead of an edit, which reads the opened run's graph too (a later shape step reads only its own). */
    open(text: string, opts?: { prime?: boolean }): Promise<{ numbers: FileNumber[] } | null>;
    /** `text`: the revision of the text stepped to (`textRevision`), the tag of the lane's span. */
    step(base: number[], moved: number[], text?: string): Promise<{ step: ElementStep | null } | null>;
    /** The value at `target` in a run with each of `runs` (`./value-sources.ts`); null when the session is gone. */
    values?(target: { id: string; prop: ChangePath }, runs: number[][]): Promise<(number | null)[] | null>;
  };
  /** An edit of a value the file computes was written through the file held open (`solved`), or refused: the measurements. */
  solvedComputed?(outcome: { solved: boolean; runs: number; ms: number }): void;
  /**
   * When the edit's own work is done: the store's exact build of what it shows landed (or a bound passed). The check of
   * an edit said without a run waits for it, so its run does not take the processor from that build.
   */
  built?(): Promise<void>;
  /** Call `work` at the page's next pause (default: `requestIdleCallback`, else a short timer). */
  idle?(work: () => void): void;
  /** The session was opened ahead of an edit (`opened`: it holds the file; false: not a document it can hold). */
  openedAhead?(opened: boolean): void;
  /** An edit said without a run was checked by the file's run: whether the run agreed (the measurements). */
  checked?(agreed: boolean): void;
  /** An edit waits for the trace of the file's numbers (`runs`: done so far). */
  tracing?(on: boolean, runs: number): void;
  /** Make sure the trace of `text` exists, with nobody waiting for it yet. */
  traceAhead?(text: string): Promise<void>;
  /** Someone now waits for the trace being made. */
  hurryTrace?(): void;
  /** A refusal's words in the viewer's language. */
  say?: SayRefusal;
  /** Run the code parts the document names (its `<code>` features). */
  codeRun: CodeRun;
  /** The document the store holds now. */
  current(): ThreeDDocument;
  /** Show `doc` (what the file declares) in the store; `clear` starts the history again (another author's edit). */
  show(doc: ThreeDDocument, clear: boolean): void;
  /**
   * Report an edit the file could not take, or a run that failed. `offer`: what the person may choose instead (the
   * values a computed number's source also moves, or the value written as a number of its own), and the edit it is for.
   */
  refused(reason: string, offer?: { choice: WriteChoice; next: ThreeDDocument; how: Chosen }): void;
  failed(message: string | null): void;
}

/**
 * What the person chose for an edit the file refused: write the shared number ("changeAll"), a local offset of the
 * dragged part ("offset"), the number a computed value comes from with the other values it moves ("follow"), or the
 * value as a number of its own ("literal").
 */
export type Chosen = "changeAll" | "offset" | "follow" | "literal";

export interface CodeDocument {
  /** The document the file declares now, expanded (its code parts run): what the editor opens. */
  open(): Promise<ThreeDDocument>;
  /**
   * What must finish before `refuse` can answer for an edit, or null. An element a helper made is written through the
   * trace of the file's numbers, which costs a run of the file per number group, so it is made at the first edit.
   */
  undecided(): Promise<void> | null;
  /** Start the trace of the file's numbers ahead of any edit (the model is built, and the file stays open). */
  traceAhead(): void;
  /** A trace of this file has done `runs` runs. */
  traceProgress(runs: number): void;
  /** Why an edit that waited is not made: the document it was made on is gone. */
  staleEdit(): string;
  /** Why the file cannot take `next`, or null (checked before the store takes the edit). */
  refuse(next: ThreeDDocument): string | null;
  /** What the editor may offer instead of refusing `next` (change every part a shared number sets), or null. */
  choice(next: ThreeDDocument): Exclude<WriteChoice, { kind: "literal" }> | null;
  /**
   * The person chose that for `next`: its write writes the shared number (`how` "changeAll"), or a local offset of the
   * dragged part ("offset"); `refuse` then takes it.
   */
  confirm(next: ThreeDDocument, how?: Chosen): void;
  /** Write `next` (an edit the store took) into the file, then show what the file declares. Queued. */
  write(next: ThreeDDocument): void;
  /** The file changed on disk: read it and show it, unless it is our own write. Queued. */
  changed(): void;
  /** Wait for every queued write and what it shows. */
  flush(): Promise<void>;
  /** The file's text as last written or read. */
  text(): string;
}

/** What a run of the file declares: the graph (its spans) and the document it is. */
interface Declared {
  graph: OpGraph;
  doc: ThreeDDocument;
}

/** The document an edit leaves, as the file holds it (code parts back in place of what they declared), or why not. */
function authored(doc: ThreeDDocument): ThreeDDocument | string {
  try {
    return partForSave(doc);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
const meaning = (doc: ThreeDDocument) => {
  const a = authored(doc);
  return typeof a === "string" ? `refused:${a}` : threeDMeaning(a);
};

/** What every code part of `doc` runs with (its parameters written in), as one text. */
function codeRunInputs(doc: ThreeDDocument): string {
  const codes = new Map<string, CodeFeature>();
  for (const f of Object.values(doc.features)) {
    const code = f.declaredBy ?? (f.type === "code" ? (f as CodeFeature) : undefined);
    if (code) codes.set(code.id, code);
  }
  return canonical([...codes.values()].map((c) => [c.id, codeInputsOf(doc, c)]));
}

const NOTICE_AFTER_MS = 400;

/** The page's next pause: an idle callback (at most a second away), else a short timer (Node, a page without one). */
const whenIdle = (work: () => void) => {
  const g = globalThis as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => unknown };
  if (typeof g.requestIdleCallback === "function") g.requestIdleCallback(work, { timeout: 1000 });
  else setTimeout(work, 50);
};

/** The write-back's refusals of a value the file computes: the file held open may find the number that moves it. */
const SOLVED = new Set<string>(["computedAttribute", "loop", "helperComputed", "helperInside", "helperShared", "helperNotProportional", "numbersTogether", "numbersKept"]);

/** A document as what its code says: each entity's attributes by its key (`threeDMeaning`, parsed). */
function meaningTree(doc: ThreeDDocument): Map<string, unknown> {
  const m = meaning(doc);
  if (m.startsWith("refused:")) return new Map();
  return new Map((JSON.parse(m) as [string, string, string][]).map(([key, tag, attrs]) => [key, { tag, attrs: JSON.parse(attrs) as unknown }]));
}

/** One value that differs between two documents as code: its place (`entity key` + path), and the two values. */
interface NumberDiff {
  path: string;
  key: string;
  at: (string | number)[];
  was: number;
  now: number;
}

/** Every value that differs between `a` and `b` (numbers within 1e-9 of each other are the same); a value that is not a number differs as NaN. */
function numberDiffs(a: Map<string, unknown>, b: Map<string, unknown>): NumberDiff[] {
  const out: NumberDiff[] = [];
  const walk = (key: string, at: (string | number)[], x: unknown, y: unknown) => {
    if (typeof x === "number" && typeof y === "number") {
      if (Math.abs(x - y) > 1e-9 * Math.max(1, Math.abs(x), Math.abs(y))) out.push({ path: `${key}/${at.join("/")}`, key, at: at.slice(), was: x, now: y });
      return;
    }
    if (x && y && typeof x === "object" && typeof y === "object" && Array.isArray(x) === Array.isArray(y)) {
      const ks = new Set([...Object.keys(x), ...Object.keys(y)]);
      for (const k of ks) walk(key, [...at, Array.isArray(x) ? Number(k) : k], (x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k]);
      return;
    }
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push({ path: `${key}/${at.join("/")}`, key, at: at.slice(), was: NaN, now: NaN });
  };
  for (const k of new Set([...a.keys(), ...b.keys()])) walk(k, [], a.get(k), b.get(k));
  return out;
}

/**
 * The one number of one feature an edit changes (the inspector's field), as its element's prop path; null for any other
 * edit. `at`: its place in `numberDiffs`.
 */
function oneNumberEdit(before: ThreeDDocument, next: ThreeDDocument): { id: string; path: (string | number)[]; was: number; now: number; at: string } | null {
  const d = numberDiffs(meaningTree(before), meaningTree(next));
  if (d.length !== 1 || !Number.isFinite(d[0]!.was) || !d[0]!.key.startsWith("feature:")) return null;
  const [diff] = d as [NumberDiff];
  // `attrs` of an entity (`entities`): its element's props.
  if (diff.at[0] !== "attrs") return null;
  return { id: diff.key.slice("feature:".length), path: diff.at.slice(1), was: diff.was, now: diff.now, at: diff.path };
}

/** How many of the values an edit also changes its words name (the choice lists them all). */
const FOLLOWERS_NAMED = 6;

/** A value as a person names it: its feature and its attribute (`hole2 diameter`, `boss position z`). */
const valueName = (d: NumberDiff) => [d.key.replace(/^[a-z]+:/, ""), ...d.at.slice(d.at[0] === "attrs" ? 1 : 0).map((k) => (typeof k === "number" ? "xyz"[k] ?? String(k) : k))].join(" ");

/** The items of a list written as `[a, b, c]` (the text inside the brackets): each item's span in `text`, or null. */
function listItems(text: string, from: number): { start: number; end: number }[] | null {
  const t = text.trim();
  if (!t.startsWith("[") || !t.endsWith("]")) return null;
  const open = from + text.indexOf("[");
  const close = from + text.lastIndexOf("]");
  const out: { start: number; end: number }[] = [];
  let depth = 0, quote: string | null = null, start = open + 1;
  for (let i = open + 1; i < close; i++) {
    const c = text[i - from]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === "`") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) {
      out.push({ start, end: i });
      start = i + 1;
    }
  }
  if (text.slice(start - from, close - from).trim()) out.push({ start, end: close });
  return out;
}

/**
 * The text with the edited value written as a number of its own where the file computes it: the attribute's expression
 * (`radius={r * 2}` → `radius={7}`), or one item of a list it writes (`position={[x, y + 2, 0]}` → `[x, 9, 0]`). Null
 * for an element that runs more than once (a loop: every run would take the number), or any other attribute.
 */
function brokenOut(before: { text: string; declared: Declared }, edit: { id: string; path: (string | number)[]; now: number }): string | null {
  type Src = { evaluations?: number; props?: Record<string, { start: number; end: number; literal?: boolean }> };
  const src = before.declared.graph.nodes[edit.id]?.meta?.source as Src | undefined;
  const prop = src?.evaluations === 1 ? src.props?.[String(edit.path[0])] : undefined;
  if (!prop || prop.literal) return null;
  const raw = before.text.slice(prop.start, prop.end);
  if (!raw.startsWith("{") || !raw.endsWith("}")) return null;
  const splice = (start: number, end: number, by: string) => before.text.slice(0, start) + by + before.text.slice(end);
  if (edit.path.length === 1) return splice(prop.start, prop.end, `{${literalText(edit.now)}}`);
  if (edit.path.length !== 2 || typeof edit.path[1] !== "number") return null;
  const items = listItems(raw.slice(1, -1), prop.start + 1);
  const item = items?.[edit.path[1]];
  if (!item) return null;
  const lead = /^\s*/.exec(before.text.slice(item.start, item.end))![0].length;
  const trail = /\s*$/.exec(before.text.slice(item.start, item.end))![0].length;
  return splice(item.start + lead, item.end - trail, literalText(edit.now));
}

/** Whether a helper made some element of `graph`: only such an element is written through the numbers' trace. */
const helperMade = (graph: OpGraph) => Object.values(graph.nodes).some((n) => n.meta?.helper || n.meta?.helperSources);

export function codeDocument(doors: CodeDocumentDoors): CodeDocument {
  // The texts the session held open can step to (each the text it opened, with its numbers written anew), and their
  // numbers' places and values.
  let held: Map<string, FileNumber[]> | null = null;
  const values = (ns: FileNumber[]) => ns.map((n) => n.value);
  const opened = async (text: string, prime = false): Promise<FileNumber[] | null> => {
    const o = await doors.elements!.open(text, prime ? { prime } : undefined).catch(() => null);
    held = o ? new Map([[text, o.numbers]]) : null;
    return o?.numbers ?? null;
  };
  // THE SESSION OPENED AHEAD. A text the session cannot step to (the document's first, a change from elsewhere, an edit
  // typed in the code pane, a write it could not say) is opened at the next pause, not at the next edit of it: the open
  // is 83 ms on the router, and the edit then steps at once. An edit in flight, or a newer text, cancels it.
  let aheadFor: string | null = null;
  let stepping = 0;
  const openAhead = (text: string) => {
    if (!doors.elements || !/\.(tsx?|jsx?)$/i.test(doors.fileName) || held?.has(text) || aheadFor === text) return;
    aheadFor = text;
    (doors.idle ?? whenIdle)(() => {
      if (aheadFor !== text) return;
      aheadFor = null;
      if (stepping || held?.has(text) || session.current()?.text !== text) return;
      void opened(text, true).then((numbers) => doors.openedAhead?.(numbers !== null));
    });
  };
  /** The step the last solved edit was checked with (`solveComputed`): its value trace, already made. */
  let solvedStep: { before: string; text: string; step: ElementStep } | null = null;
  /** The value trace of the edit `before` → `text`, or null (the file runs). */
  const valueTrace = async (before: string, text: string): Promise<ElementStep | null> => {
    if (solvedStep && solvedStep.before === before && solvedStep.text === text) {
      const { step } = solvedStep;
      solvedStep = null;
      return step;
    }
    stepping++;
    try {
      return await traceStep(before, text);
    } finally {
      stepping--;
    }
  };
  const traceStep = async (before: string, text: string): Promise<ElementStep | null> => {
    const base = held?.get(before) ?? (await opened(before));
    const after = base && numbersAfter(base, before, text);
    if (!base || !after) return null;
    held!.set(text, after);
    if (held!.size > 8) held!.delete(held!.keys().next().value!);
    const rev = textRevision(text);
    let r = await doors.elements!.step(values(base), values(after), rev).catch(() => null);
    // The session went with its worker (a pause, a failure): opened again once.
    if (r === null && (await opened(before))) {
      held!.set(text, after);
      r = await doors.elements!.step(values(base), values(after), rev).catch(() => null);
    }
    return r?.step ?? null;
  };
  // A Python or Rust file is traced by its run from the start: its trace is what maps its elements.
  let traced = !/\.(tsx?|jsx?)$/i.test(doors.fileName);
  let waiting: Promise<void> | null = null;
  let ahead: Promise<void> | null = null;
  let runs = 0;
  let noticed = false;
  /** Wait for `work`; a wait a person can notice says why. */
  const waitFor = (work: Promise<void>) => {
    const notice = setTimeout(() => {
      noticed = true;
      doors.tracing?.(true, runs);
    }, NOTICE_AFTER_MS);
    waiting = work.finally(() => {
      clearTimeout(notice);
      waiting = null;
      if (noticed) doors.tracing?.(false, runs);
      noticed = false;
    });
    return waiting;
  };
  /** Run the file again with its trace, and let every step queued before it finish. */
  const takeTrace = () => {
    traced = true;
    // The same text declares the same document, and the one in hand is the one the editor shows, with what its rebuild
    // wrote on it (a sketch's solve status): only the graph is new. Settled, not only run: while the session counts a step
    // as running it answers no refusal.
    return session.rerun((ran, before) => ({ graph: ran.graph, doc: before.doc })).then(() => session.settled());
  };
  const stem = () => doors.fileName.split("/").pop()!.replace(CODE_THREED, "") || "Part";
  const language = () => sourceLanguage(doors.fileName) ?? "tsx";
  /** What the code parts last ran with (`codeRunInputs`): an edit that changes it runs them again. */
  let ranWith = "";
  const expand = async (doc: ThreeDDocument) => {
    ranWith = codeRunInputs(doc);
    // The document on screen: a host code part whose run fails keeps its last good result there.
    return (await expandPartCode(doc, doors.codeRun, doors.current())).doc;
  };
  /** Showing a declaration expands its code parts first: the next show waits for the one before. */
  let showing: Promise<void> = Promise.resolve();
  const show = (doc: ThreeDDocument, clear: boolean) => {
    showing = showing.then(async () => doors.show(await expand(doc), clear)).catch((e) => doors.failed(e instanceof Error ? e.message : String(e)));
  };
  let changed: () => void = () => {};
  // The edit the person chose to write into a number several parts share (or as a part's local offset), and the
  // document it was made on (an undo writes it back), by meaning: the store's copy is another object.
  let confirmed = new Map<string, Chosen>();
  // The data files a written text names, written before it (an edit's write-back computes them with the text).
  const filesOf = new Map<string, Record<string, Uint8Array>>();
  /** The text an edit writes (`writeBack`), or its refusal. */
  const writeBackOf = (text: string, before: Declared, after: ThreeDDocument): WriteBack => {
    const edited = authored(after);
    if (typeof edited === "string") return { kind: "refused", reason: edited };
    const chosen = confirmed.size > 0 ? confirmed.get(meaning(after)) : undefined;
    const how = chosen === "changeAll" || chosen === "offset" ? chosen : undefined;
    const written = writeThreeD(text, before.graph, before.doc, edited, stem(), { language: language(), changeAll: how === "changeAll", offset: how === "offset" });
    if (written.kind === "refused") return written;
    if (Object.keys(written.files).length) filesOf.set(written.text, written.files);
    return { kind: "ok", text: written.text };
  };
  // AN EDIT OF A VALUE THE FILE COMPUTES (docs/code-sandbox.md § an edit of a value the file computes). The write-back
  // refuses a number an expression computes, or an element a loop or a helper called more than once made. The file held
  // open finds the number of the file that moves that value (`valueSources`), the edit is written into it, and a step of
  // the file checks its whole effect: written only when the file then declares exactly the edited document; else
  // refused, naming that number. The numbers that moved a value are kept for the next edit of it.
  const sourcesOf = new Map<string, ValueSource[]>();
  const say = doors.say ?? english;
  const solveComputed = async (before: { text: string; declared: Declared }, next: ThreeDDocument, refused: WriteBack & { kind: "refused" }): Promise<WriteBack> => {
    const readValues = doors.elements?.values;
    const edit = readValues ? oneNumberEdit(before.declared.doc, next) : null;
    if (!edit) return refused;
    const t0 = Date.now();
    const s0 = spans.on ? spans.now() : 0;
    let runs = 0;
    // `why`: what refused it, for the measurements (`open`: the file could not be held open; `sources`: no read of its
    // values answered; else the refusal's key).
    const done = (r: WriteBack, why?: string): WriteBack => {
      spans.span("code:solved", s0, { solved: r.kind === "ok", runs, ...(r.kind === "refused" ? { why: why ?? r.said?.key ?? "refused" } : {}) });
      doors.solvedComputed?.({ solved: r.kind === "ok", runs, ms: Date.now() - t0 });
      return r;
    };
    const base = held?.get(before.text) ?? (await opened(before.text));
    if (!base) return done(refused, "open");
    const baseValues = values(base);
    const target = { id: edit.id, prop: edit.path };
    const key = `${edit.id}|${edit.path.join(".")}`;
    // A session lost with its worker (a failure, a long pause) answers null: opened again once, as a step's is.
    let reopened = false;
    const read = async (r: number[][]) => {
      const got = await readValues!(target, r).catch(() => null);
      if (got !== null || reopened) return got;
      reopened = true;
      return (await opened(before.text)) ? await readValues!(target, r).catch(() => null) : null;
    };
    let sources = sourcesOf.get(key);
    if (!sources) {
      const found = await valueSources(read, baseValues, edit.was);
      if (!found) return done(refused, "sources");
      runs += found.runs;
      // The most natural source first: a size or a place moves the value about as much as itself (a rate near ±1); a
      // factor every part shares (the 2 that halves a span) or a sign moves it far more.
      sources = found.sources.sort((a, b) => Math.abs(Math.log(Math.abs(a.rate))) - Math.abs(Math.log(Math.abs(b.rate))));
      sourcesOf.set(key, sources);
    }
    const kept = sources;
    const what: SaidValue = refused.said?.values?.what ?? edit.id;
    const name = edit.path.map((k) => (typeof k === "number" ? "xyz"[k] ?? String(k) : k)).join(" ");
    const how = confirmed.size > 0 ? confirmed.get(meaning(next)) : undefined;
    const at = refused.at ? { at: refused.at } : {};
    const wanted = meaningTree(next);
    if (!kept.length) {
      // No number of the file moves it: the value may be written as a number of its own, where the file computes it.
      // Offered only when a run of that text declares exactly the edited document.
      if (how === "literal" && literalOffer?.meaning === meaning(next) && literalOffer.before === before.text) return done({ kind: "ok", text: literalOffer.text });
      const text = brokenOut(before, edit);
      if (text !== null) {
        runs++;
        const doc = await doors.evaluate(text, traced).then((g) => openDeclared(g, doors.readFile)).catch(() => null);
        if (doc && !numberDiffs(meaningTree(doc), wanted).length) {
          literalOffer = { meaning: meaning(next), before: before.text, text };
          const said: Said = { key: "traceLiteral", values: { what, name } };
          return done({ kind: "refused", reason: say(said), said, ...at, choice: { kind: "literal", parts: [`${edit.id} ${name}`] } });
        }
      }
      return done({ kind: "refused", reason: say({ key: "traceNone", values: { what, name } }), said: { key: "traceNone", values: { what, name } }, ...at });
    }
    // Why each number tried could not make the edit; the refusal names the first: the most natural source.
    let first: Said | null = null;
    // A number that makes the edited value exact and moves other values too: offered, naming them.
    let follows: { value: number; line: number; also: string[] } | null = null;
    for (const s of kept.slice(0, 6)) {
      const n = base[s.index]!;
      let rate = s.rate;
      let why: Said | null = null;
      for (let tries = 0; tries < 3; tries++) {
        const value = sourceValue(baseValues, { index: s.index, rate }, edit.was, edit.now);
        if (!Number.isFinite(value)) break;
        const text = before.text.slice(0, n.start) + literalText(value) + before.text.slice(n.end);
        const after = numbersAfter(base, before.text, text);
        let stepped = after ? await doors.elements!.step(baseValues, values(after)).catch(() => null) : null;
        // The session went with its worker (a run past its bound, a failure): opened again once, as a read of values is.
        // The numbers that move the value were found before and kept, so without this every later edit of it is refused.
        if (after && stepped === null && !reopened) {
          reopened = true;
          if (await opened(before.text)) stepped = await doors.elements!.step(baseValues, values(after)).catch(() => null);
        }
        runs++;
        const step = stepped?.step;
        const made = !step ? null : step.changes ? elementEditGraph(doors.fileName, before.text, before.declared.graph, text, step) : shapeEditGraph(doors.fileName, text, step, traced, before.declared.graph);
        if (!made || typeof made === "string") {
          why = { key: "traceShape", values: { what, name, value: n.value, line: n.line } };
          break;
        }
        const doc = await openDeclared(made, doors.readFile);
        const differ = numberDiffs(meaningTree(doc), wanted);
        if (!differ.length) {
          held!.set(text, after!);
          solvedStep = { before: before.text, text, step: stepped!.step! };
          return done({ kind: "ok", text });
        }
        // Only the edited value is off: it is not in proportion to the number, and its secant is the next try.
        const got = differ.length === 1 && differ[0]!.path === edit.at ? differ[0]!.was : NaN;
        if (Number.isFinite(got) && got !== edit.was && value !== n.value) {
          rate = (got - edit.was) / (value - n.value);
          why = { key: "traceNotExact", values: { what, name, now: edit.now, value: n.value, line: n.line } };
          continue;
        }
        const others = differ.filter((d) => d.path !== edit.at);
        if (others.length === differ.length && others.every((d) => Number.isFinite(d.was))) {
          // The edited value is exact, and the number moves other values too: written when the person chose that.
          if (how === "follow") {
            held!.set(text, after!);
            solvedStep = { before: before.text, text, step: stepped!.step! };
            return done({ kind: "ok", text });
          }
          // Of the numbers that would, the one that moves the fewest other values.
          if (!follows || others.length < follows.also.length) follows = { value: n.value, line: n.line, also: others.map(valueName) };
        }
        why = others.every((d) => Number.isFinite(d.was))
          ? { key: "traceShared", values: { what, name, value: n.value, line: n.line, count: others.length } }
          : { key: "traceShape", values: { what, name, value: n.value, line: n.line } };
        break;
      }
      first ??= why;
    }
    if (follows) {
      const said: Said = { key: "traceFollows", values: { what, name, value: follows.value, line: follows.line, count: follows.also.length, also: follows.also.slice(0, FOLLOWERS_NAMED).join(", ") } };
      return done({ kind: "refused", reason: say(said), said, ...at, choice: { kind: "changeAll", parts: follows.also } });
    }
    const said = first ?? { key: "traceNone" as const, values: { what, name } };
    return done({ kind: "refused", reason: say(said), said, ...at });
  };
  /** The text a value the file computes would be in, written as a number of its own (`brokenOut`), and the edit it is for. */
  let literalOffer: { meaning: string; before: string; text: string } | null = null;
  let lastWriteBack: { text: string; before: Declared; after: ThreeDDocument; how: Chosen | undefined; result: WriteBack } | null = null;
  const session = codeSession<ThreeDDocument, Declared>({
    read: doors.read,
    write: async (text) => {
      const files = Object.entries(filesOf.get(text) ?? {});
      filesOf.clear();
      if (files.length && !doors.writeFile) throw new Error(`${doors.fileName} names data files, and this host cannot write them`);
      for (const [path, bytes] of files) await doors.writeFile!(path, bytes);
      await doors.write(text);
    },
    run: async (text, opts) => {
      if (!text.trim()) return { graph: { id: "", nodes: {} }, doc: emptyThreeD(stem()) };
      const graph = await doors.evaluate(text, traced, opts?.signal);
      return { graph, doc: await openDeclared(graph, doors.readFile) };
    },
    view: (x) => x.doc,
    solve: {
      can: (r) => !!doors.elements?.values && !!r.said && SOLVED.has(r.said.key),
      write: (current, next, refused) => solveComputed(current, next, refused),
    },
    // An edit of one number is said from the graph in hand, and the file's run checks it after (docs/code-sandbox.md
    // § an edit of one number): a drag no longer waits for the sandbox.
    speculate: {
      declared: async (before, text) => {
        const t0 = spans.on ? spans.now() : 0;
        let graph = literalEditGraph(doors.fileName, before.text, before.declared.graph, text);
        // A number that flows through the file's own code: the elements both texts make, compared.
        let shape = false;
        if (!graph && doors.elements) {
          const step = await valueTrace(before.text, text);
          // Elements of another shape (a loop's count, a condition): the session declared them from the run before.
          shape = !!step && !step.changes;
          const made = !step ? null : step.changes ? elementEditGraph(doors.fileName, before.text, before.declared.graph, text, step) : shapeEditGraph(doors.fileName, text, step, traced, before.declared.graph);
          graph = typeof made === "string" ? null : made;
        }
        spans.span("code:said", t0, { said: !!graph, ...(shape ? { shape } : {}), text: textRevision(text) });
        // A text the session cannot step to is opened at the next pause, so the edit after this one finds it open.
        if (!graph) openAhead(text);
        return graph ? { graph, doc: await openDeclared(graph, doors.readFile) } : null;
      },
      agrees: (said, ran) => canonical(said.graph) === canonical(ran.graph),
      checked: (agreed, text) => {
        spans.memory("code:checked", {}, { agreed, text: textRevision(text) });
        doors.checked?.(agreed);
      },
      // The check runs after the edit's exact build landed (docs/code-sandbox.md § the check after the build).
      ...(doors.built ? { ready: () => doors.built!() } : {}),
    },
    writeBack: (text, before, after): WriteBack => {
      // The refusal asked before an edit is taken and the write after it make the same text: made once (on the 1970s
      // office each was 0.2 to 0.5 s of the page's thread).
      const how0 = confirmed.size > 0 ? confirmed.get(meaning(after)) : undefined;
      if (lastWriteBack && lastWriteBack.text === text && lastWriteBack.before === before && lastWriteBack.after === after && lastWriteBack.how === how0) return lastWriteBack.result;
      const result = writeBackOf(text, before, after);
      lastWriteBack = { text, before, after, how: how0, result };
      return result;
    },
    same: (a, b) => meaning(a) === meaning(b),
    shown: () => doors.current(),
    // The file says something else than the edit (a number written with 12 significant digits, a field the file
    // normalises): the view takes what the file declares, while it still shows the edit.
    onDiffer: (x, edited) => {
      if (meaning(doors.current()) === meaning(edited)) show(x.doc, false);
    },
    onRefused: (reason, edited, x, _at, choice) => {
      // A computed value's offer is the editor's to make: confirmed, the same edit is written as chosen.
      const how: Chosen | null = choice?.kind === "literal" ? "literal" : choice?.kind === "changeAll" ? "follow" : null;
      doors.refused(reason, choice && how ? { choice, next: edited, how } : undefined);
      if (x && meaning(doors.current()) === meaning(edited)) show(x.doc, false);
    },
    // Another author's edit: the history starts again (an undo would otherwise also take that change back).
    onOutside: (x) => {
      show(x.doc, true);
      const text = session.current()?.text;
      if (text) openAhead(text);
    },
    onProblem: doors.failed,
    ...(doors.say ? { say: doors.say } : {}),
    watchFile: (onChange) => {
      changed = onChange;
      return () => {
        changed = () => {};
      };
    },
  });
  session.watch();
  return {
    open: async () => {
      const doc = await session.open();
      const text = session.current()?.text;
      if (text) openAhead(text);
      return expand(doc);
    },
    undecided: () => {
      if (waiting) return waiting;
      const graph = session.current()?.declared.graph;
      if (traced || !graph || !helperMade(graph)) return null;
      if (ahead) {
        doors.hurryTrace?.();
        return waitFor(ahead);
      }
      return waitFor(takeTrace());
    },
    traceAhead: () => {
      const now = session.current();
      if (traced || ahead || !doors.traceAhead || !now || !helperMade(now.declared.graph)) return;
      ahead = doors.traceAhead(now.text)
        .then(() => (traced ? undefined : takeTrace()))
        .catch((e) => doors.failed(e instanceof Error ? e.message : String(e)))
        .finally(() => void (ahead = null));
    },
    // A trace running with no edit waiting for it, after a write: the next edit would be read against numbers it was not
    // made on, so it waits.
    traceProgress: (done) => {
      runs = done;
      if (traced && !ahead && !waiting) waitFor(session.settled());
      if (noticed) doors.tracing?.(true, runs);
    },
    staleEdit: () => (doors.say ?? english)({ key: "stale" }),
    refuse: (next) => session.refusal(next),
    // A refusal before an edit is taken offers a shared number or an offset; a computed value's offers come after it.
    choice: (next) => {
      const c = session.refusalOf(next)?.choice;
      return c && c.kind !== "literal" ? c : null;
    },
    confirm: (next, how = "changeAll") => {
      confirmed = new Map([
        [meaning(next), how],
        [meaning(doors.current()), how],
      ]);
    },
    write: (next) => {
      // An edit that changes what a code part runs with (a parameter bound to its inputs) runs the part again once the
      // file holds it: a host code part's program, or a sandbox part's file. The file itself declares the same.
      session.write(next);
      if (codeRunInputs(next) !== ranWith)
        showing = showing
          .then(async () => {
            await session.settled();
            const x = session.current()?.declared;
            if (x) doors.show(await expand(x.doc), false);
          })
          .catch((e) => doors.failed(e instanceof Error ? e.message : String(e)));
    },
    changed: () => changed(),
    flush: async () => {
      await session.settled();
      await showing;
    },
    text: () => session.current()?.text ?? "",
  };
}

export interface DeclaredPartsDoors {
  /** Read a code part's file (a path relative to the document), or null. */
  read(source: string): Promise<string | null>;
  write(source: string, text: string): Promise<void>;
  codeRun: CodeRun;
  current(): ThreeDDocument;
  show(doc: ThreeDDocument): void;
  /** An edit the code part's file could not take, and the file. */
  refused(reason: string, source: string): void;
  failed(message: string | null): void;
}

/**
 * THE CODE PARTS OF A 3D DOCUMENT, where their files can take an edit (`./code-parts.ts` writeDeclaredThreeD): a part
 * declared by a 3D document in code (TSX, Python or Rust) is edited like any feature and each edit is written into its
 * file, which then runs again, as is one in the SDK's call form; one through another library is refused, naming the file. The store calls `refuse` before it takes an
 * edit and `write` after (`declared`: it handles edits to declared features, which the store otherwise blocks).
 */
export function declaredParts(doors: DeclaredPartsDoors) {
  const files = new Map<string, DeclaredFile>();
  let queue: Promise<void> = Promise.resolve();
  let pending = 0;
  const load = async (doc: ThreeDDocument) => {
    files.clear();
    const codes = new Map<string, CodeFeature>();
    for (const f of Object.values(doc.features)) {
      const code = f.declaredBy ?? (f.type === "code" ? (f as CodeFeature) : undefined);
      // A host code part is a program that writes files: nothing it declares is written into it.
      if (code && !code.suppressed && !code.host) codes.set(code.source, code);
    }
    for (const [source, code] of codes) {
      const text = await doors.read(source).catch(() => null);
      const entry = text == null ? null : await doors.codeRun(source, code.inputs ?? {}).catch(() => null);
      if (text != null && entry?.graph && !entry.error) files.set(source, { text, graph: entry.graph });
    }
  };
  const expand = async (doc: ThreeDDocument) => (await expandPartCode(collapseCode(doc), doors.codeRun, doc)).doc;
  return {
    declared: true as const,
    load,
    /** Whether an edit to what `source` declares is written into it (a 3D document or a part of calls, in any language). */
    writes: (source: string) => {
      const file = files.get(source);
      return !!file && writesEdits(file.graph) && Object.values(file.graph.nodes).some((n) => n.meta?.source);
    },
    refuse(next: ThreeDDocument): string | null {
      if (pending) return null;
      const r = writeDeclaredThreeD(next, (s) => files.get(s));
      return r.kind === "refused" ? r.reason : null;
    },
    write(next: ThreeDDocument) {
      pending++;
      queue = queue
        .then(async () => {
          const r = writeDeclaredThreeD(next, (s) => files.get(s));
          if (r.kind === "refused") {
            doors.refused(r.reason, r.source);
            if (doors.current() === next) doors.show(await expand(next));
            return;
          }
          if (!r.writes.length) return;
          for (const w of r.writes) await doors.write(w.source, w.text);
          // Each written file runs again (its run is keyed by its text), and what it declares takes its place.
          const doc = await expand(next);
          await load(doc);
          doors.failed(null);
          if (doors.current() === next) doors.show(doc);
        })
        .catch((e) => doors.failed(e instanceof Error ? e.message : String(e)))
        .finally(() => void pending--);
    },
    flush: () => queue,
  };
}

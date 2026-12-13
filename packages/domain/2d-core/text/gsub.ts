/**
 * GSUB — GLYPH SUBSTITUTION, at the two lookup types that make cursive scripts and ligatures work.
 *
 * A `cmap` maps a codepoint to a glyph. That is enough for Latin and it is nowhere near enough for
 * Arabic, where a letter has four contextual forms and a font stores them as SEPARATE GLYPHS reached
 * only through GSUB: the shaper decides "this beh is medial", looks the base glyph up in the `medi`
 * feature, and gets a different glyph id back. Without it, every letter renders in its isolated form —
 * a row of disconnected shapes that is not readable Arabic, which is exactly what this package drew
 * before, honestly reported as `openTypeShaping: false`.
 *
 * ## What is implemented
 *
 *   TYPE 1, SINGLE      one glyph becomes one other glyph. Formats 1 (a delta) and 2 (a list). This is
 *                       what `init`/`medi`/`fina` are made of, and what `locl` uses for a language's
 *                       preferred variant.
 *   TYPE 4, LIGATURE    a sequence becomes one glyph — `fi`, `ffl`, and in Arabic the mandatory
 *                       lam-alef, whose absence is a spelling error rather than a typographic nicety.
 *                       That is why `rlig` is applied unconditionally alongside `liga`.
 *   TYPE 5, CONTEXT     a sequence of positions, each named by a glyph, a class or a coverage, plus
 *                       the lookups to run at chosen positions INSIDE the match. Formats 1, 2 and 3.
 *   TYPE 6, CHAIN       the same with a backtrack and a lookahead around the input. Formats 1, 2
 *                       and 3. A `ccmp` and every Indic font do most of their real work here, and
 *                       `calt` is contextual by definition.
 *   TYPE 7, EXTENSION   followed, since a large font puts its real lookups behind it.
 *
 * A contextual rule's SequenceLookupRecords name lookups BY INDEX, and those lookups are usually
 * named by no feature at all — which is the point: they may only run where the context matched. So
 * this reader keeps lookups addressable by index ({@link GsubTable.nested}) as well as bucketed by
 * feature, and a nested record is what reaches them.
 *
 * ## What is NOT, and is refused BY NAME
 *
 * Types 3 (alternate) and 8 (reverse chaining), and a nested record naming a lookup whose own type
 * is not 1 or 4. Type 3 is refused for a reason worth stating: an ALTERNATE set is a
 * menu, and choosing from it needs a feature selection UI this package does not have, so picking the
 * first entry would be inventing a design decision and calling it shaping.
 *
 * Lookups are applied in FEATURE order, not in the font's lookup-list order, which is the ordering
 * the spec actually specifies. It is named in the conformance string rather than silently assumed:
 * for the features gathered here the two orders agree in every font examined, and a shaper that
 * needed them to differ would need the per-glyph feature masks this one does not have.
 *
 * ## The lookup flag IS honoured
 *
 * Each lookup's `lookupFlag` filtering bits (IgnoreBaseGlyphs / IgnoreLigatures / IgnoreMarks /
 * MarkAttachmentType / UseMarkFilteringSet, resolved against GDEF by `otlayout.ts`) travel WITH the
 * lookup, because they are a property of the lookup and not of the feature that reached it. That is
 * why `ligature` and `contextual` are lists of LOOKUPS rather than one merged table per tag: merging
 * them would either lose the flag or apply one lookup's flag to another lookup's rules.
 *
 * There is also no script or language selection. Lookups are gathered from every LangSys that names
 * the feature, in every script — the same choice `readGposKerning` makes, and for the same reason: a
 * selection policy this shaper cannot honestly implement would be worse than applying a feature a
 * font declared for a script the text is not in, which in practice is a no-op because the lookup's
 * coverage will not contain the glyphs.
 */

import type { SfntFont } from "./sfnt.js";
import {
  EMPTY_GDEF,
  glyphSkipper,
  lookupFlagNames,
  readClassDef,
  readCoverage,
  readLookupHeader,
  SKIP_NOTHING,
  type GdefTable,
  type GlyphSkip,
} from "./otlayout.js";

/**
 * ONE POSITION of a contextual rule.
 *
 * A class matcher is NOT expandable into a glyph set: class 0 means "every glyph the ClassDef does
 * not mention", which is unbounded, and a reader that enumerated it would silently stop matching the
 * commonest rule shape there is.
 */
export type GlyphMatch =
  | { kind: "glyphs"; glyphs: ReadonlySet<number> }
  | { kind: "class"; classes: ReadonlyMap<number, number>; cls: number };

export function glyphMatches(m: GlyphMatch, glyph: number): boolean {
  return m.kind === "glyphs" ? m.glyphs.has(glyph) : (m.classes.get(glyph) ?? 0) === m.cls;
}

/** One contextual (type 5) or chaining contextual (type 6) rule. */
export interface ContextRule {
  /** Positions BEFORE the input, NEAREST FIRST — the order the font stores them in, and the one a
   *  reader gets backwards. Empty for a type 5 rule, which has no backtrack. */
  backtrack: GlyphMatch[];
  /** The matched sequence, `input[0]` being the position the rule is anchored at. */
  input: GlyphMatch[];
  /** Positions AFTER the input, nearest first. */
  lookahead: GlyphMatch[];
  /**
   * The subtable's own coverage, which constrains `input[0]` IN ADDITION to `input[0]`'s matcher.
   * Null where the format already encodes it in `input[0]`. A class-based subtable really does
   * require both: a glyph of the right class that is outside the coverage does not start a match.
   */
  coverage: ReadonlySet<number> | null;
  /** Which lookup to run at which position of the matched input. */
  lookups: Array<{ at: number; lookup: number }>;
}

/** A lookup reachable from a contextual rule's SequenceLookupRecord, by lookup-list index.
 *
 *  `skip` is the NESTED lookup's own filter, never the calling rule's: the two are independent
 *  lookups with independent flags, and a nested ligature that ignores marks may be named by a
 *  contextual rule that does not. */
export type NestedLookup =
  | { type: 1; map: ReadonlyMap<number, number>; skip: GlyphSkip }
  | {
      type: 4;
      ligatures: ReadonlyMap<number, Array<{ rest: number[]; glyph: number }>>;
      skip: GlyphSkip;
    };

/** One LigatureSubst lookup — its subtables merged, its own flag kept. */
export interface LigatureLookup {
  /** First glyph -> candidates, longest first. */
  first: ReadonlyMap<number, Array<{ rest: number[]; glyph: number }>>;
  skip: GlyphSkip;
}

/** One SequenceContext / ChainedSequenceContext subtable's rules, with its lookup's own flag. */
export interface ContextualLookup {
  rules: ContextRule[];
  skip: GlyphSkip;
}

/** One resolved substitution table, keyed by the feature tag that reaches it. */
export interface GsubTable {
  /** Feature tag -> single substitutions (glyph -> replacement). */
  single: Map<string, Map<number, number>>;
  /**
   * Feature tag -> MULTIPLE substitutions (type 2: glyph -> sequence), the sequences of one also kept.
   *
   * Kept apart from `single` because a type-2 lookup runs BEFORE the type-1 lookups of the same
   * feature in every face examined, and a face that decomposes its letters needs that order: Noto
   * Sans Arabic's `ccmp` turns noon into a dotless skeleton plus a dot mark, and only the skeleton
   * has `init`/`medi`/`fina` forms.
   */
  multiple: Map<string, Map<number, number[]>>;
  /**
   * Feature tag -> ligature LOOKUPS, in lookup order.
   *
   * A LIST rather than one merged map, for the reason `contextual` is a list: the lookup FLAG is a
   * property of the lookup, so merging two lookups reached through the same feature would apply one
   * of their filters to both of their rules.
   */
  ligature: Map<string, LigatureLookup[]>;
  /**
   * Feature tag -> contextual LOOKUPS, each a list of rules.
   *
   * Grouped by lookup rather than flattened, because the spec applies one lookup over the whole run
   * before the next one starts: flattening lets a later lookup's rule fire at a position an earlier
   * lookup had not reached yet, which is a different substitution.
   */
  contextual: Map<string, ContextualLookup[]>;
  /** Lookups addressable by lookup-list index, for a contextual rule's nested records. */
  nested: Map<number, NestedLookup>;
  /** Lookup shapes present in the font that this reader does not apply. Named, never silent. */
  refusals: string[];
  /**
   * The lookupFlag filtering bits this face actually SET on a lookup reached here, deduplicated.
   *
   * Reported rather than counted: "IgnoreMarks" in the conformance string is the difference between
   * "this shaper honours the flag" and "this face asked it to", and a string that could not tell
   * them apart would read identically for a font that sets no flag at all.
   */
  filtering: string[];
}

/** An empty table in the shape every consumer expects. */
export function emptyGsub(): GsubTable {
  return {
    single: new Map(),
    multiple: new Map(),
    ligature: new Map(),
    contextual: new Map(),
    nested: new Map(),
    refusals: [],
    filtering: [],
  };
}

/** Feature tags this reader collects. Everything else in the font is ignored, not refused — a font
 *  declaring `smcp` is not a defect, it is a feature nobody asked for. */
export const SHAPING_FEATURES = [
  "init",
  "medi",
  "fina",
  "isol",
  "liga",
  "rlig",
  "ccmp",
  // Contextual alternates: on by default in OpenType, and contextual by definition — there was
  // nowhere to put it until types 5 and 6 were read.
  "calt",
] as const;
export type ShapingFeature = (typeof SHAPING_FEATURES)[number];

export function readGsub(font: SfntFont, gdef: GdefTable = EMPTY_GDEF): GsubTable {
  const rec = font.tables.get("GSUB");
  if (!rec) return emptyGsub();
  const b = font.bytes;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (at: number): number => view.getUint16(at, false);
  const i16 = (at: number): number => view.getInt16(at, false);
  const base = rec.offset;
  if (u16(base) !== 1) {
    return {
      ...emptyGsub(),
      refusals: [`unsupported GSUB major version ${u16(base)} (only 1 is defined)`],
    };
  }
  const featureListAt = base + u16(base + 6);
  const lookupListAt = base + u16(base + 8);

  const out: GsubTable = emptyGsub();
  const wanted = new Map<number, Set<string>>(); // lookup index -> the tags that reach it
  const featureCount = u16(featureListAt);
  for (let i = 0; i < featureCount; i++) {
    const recAt = featureListAt + 2 + i * 6;
    const tag =
      String.fromCharCode(b[recAt]!) +
      String.fromCharCode(b[recAt + 1]!) +
      String.fromCharCode(b[recAt + 2]!) +
      String.fromCharCode(b[recAt + 3]!);
    if (!(SHAPING_FEATURES as readonly string[]).includes(tag)) continue;
    const featureAt = featureListAt + u16(recAt + 4);
    const n = u16(featureAt + 2);
    for (let k = 0; k < n; k++) {
      const idx = u16(featureAt + 4 + k * 2);
      let set = wanted.get(idx);
      if (!set) wanted.set(idx, (set = new Set()));
      set.add(tag);
    }
  }
  if (!wanted.size) return out;

  const refuse = (name: string): void => {
    if (!out.refusals.some((r) => r.startsWith(name))) out.refusals.push(`${name} is not applied`);
  };
  const lookupCount = u16(lookupListAt);

  /**
   * Every subtable of one lookup, with Extension (type 7) already followed, PLUS the lookup's own
   * glyph filter.
   *
   * The filter is resolved once per lookup rather than per subtable, because `lookupFlag` sits in
   * the Lookup header and an Extension subtable does not carry one of its own — a reader that looked
   * for the flag beside the subtable would find whatever the extension's payload begins with.
   */
  const subtablesOf = (index: number): { skip: GlyphSkip; subtables: Array<{ type: number; at: number }> } => {
    const lookupAt = lookupListAt + u16(lookupListAt + 2 + index * 2);
    const header = readLookupHeader(u16, lookupAt);
    for (const name of lookupFlagNames(header.flag))
      if (!out.filtering.includes(name)) out.filtering.push(name);
    const subtables: Array<{ type: number; at: number }> = [];
    for (const offset of header.subtableOffsets) {
      let subAt = lookupAt + offset;
      let effectiveType = header.type;
      if (header.type === 7) {
        effectiveType = u16(subAt + 2);
        subAt = subAt + view.getUint32(subAt + 4, false);
      }
      subtables.push({ type: effectiveType, at: subAt });
    }
    return { skip: glyphSkipper(gdef, header.flag, header.markFilteringSet), subtables };
  };

  /**
   * Parse a lookup NAMED BY A CONTEXTUAL RULE rather than by a feature, and memoize it by index.
   *
   * It is parsed on demand rather than eagerly: a real font has hundreds of lookups and the ones
   * reachable from the features gathered here are a handful. A nested lookup whose own type is not
   * a substitution this reader applies is refused BY INDEX, so the rule that named it still reads and
   * simply does nothing at that position — which is what the font would look like to a shaper that
   * supported the other type and not this one.
   */
  const ensureNested = (index: number): void => {
    if (out.nested.has(index) || index >= lookupCount) return;
    const single = new Map<number, number>();
    const ligatures = new Map<number, Array<{ rest: number[]; glyph: number }>>();
    let type = 0;
    const { skip, subtables } = subtablesOf(index);
    for (const sub of subtables) {
      try {
        if (sub.type === 1) readSingleInto(u16, i16, sub.at, single);
        else if (sub.type === 4) readLigatureInto(u16, sub.at, ligatures);
        else {
          refuse(`GSUB nested lookup type ${sub.type}`);
          continue;
        }
        type = sub.type;
      } catch (err) {
        refuse(`GSUB nested lookup type ${sub.type} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    if (type === 1 && single.size) out.nested.set(index, { type: 1, map: single, skip });
    else if (type === 4 && ligatures.size) out.nested.set(index, { type: 4, ligatures, skip });
  };

  for (const [index, tags] of wanted) {
    if (index >= lookupCount) continue;
    const { skip, subtables } = subtablesOf(index);
    // One lookup's LigatureSubst subtables merge into ONE lookup entry — they share a flag and the
    // spec applies them as one lookup — while a contextual subtable stays its own pass.
    const ligatures = new Map<number, Array<{ rest: number[]; glyph: number }>>();
    for (const sub of subtables) {
      const effectiveType = sub.type;
      try {
        if (effectiveType === 1) readSingle(u16, i16, sub.at, tags, out);
        else if (effectiveType === 2) readMultiple(u16, sub.at, tags, out);
        else if (effectiveType === 4) readLigatureInto(u16, sub.at, ligatures);
        else if (effectiveType === 5 || effectiveType === 6) {
          const rules =
            effectiveType === 5 ? readContext(u16, sub.at) : readChainContext(u16, sub.at);
          if (!rules.length) continue;
          for (const rule of rules) for (const l of rule.lookups) ensureNested(l.lookup);
          for (const list of bucket(out.contextual, tags, () => [] as ContextualLookup[]))
            list.push({ rules, skip });
        } else refuse(`GSUB lookup type ${effectiveType}`);
      } catch (err) {
        // A malformed subtable loses ITS substitutions, not the whole face. A font that shapes
        // partially is far better than one that will not load, and the reason is recorded.
        refuse(`GSUB lookup type ${effectiveType} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    // Bucketed only once the subtables have been shown to be readable, for the reason `readSingle`
    // gives: a feature whose lookup threw should leave NO entry, not an empty one.
    if (ligatures.size)
      for (const list of bucket(out.ligature, tags, () => [] as LigatureLookup[]))
        list.push({ first: ligatures, skip });
  }
  return out;
}

function bucket<T>(m: Map<string, T>, tags: Set<string>, make: () => T): T[] {
  const out: T[] = [];
  for (const tag of tags) {
    let v = m.get(tag);
    if (!v) m.set(tag, (v = make()));
    out.push(v);
  }
  return out;
}

function readSingle(
  u16: (at: number) => number,
  i16: (at: number) => number,
  at: number,
  tags: Set<string>,
  out: GsubTable,
): void {
  const parsed = new Map<number, number>();
  readSingleInto(u16, i16, at, parsed);
  // Bucketed only once the subtable has been shown to be readable: a feature whose lookup threw
  // should leave NO entry, not an empty map that reads as "this font declares `fina` and it does
  // nothing" — which is a different and more confusing claim than "this font's `fina` is unreadable".
  for (const t of bucket(out.single, tags, () => new Map<number, number>()))
    for (const [g, sub] of parsed) t.set(g, sub);
}

/** MultipleSubst (format 1) into the feature's buckets. A deletion (an empty sequence) is refused. */
function readMultiple(u16: (at: number) => number, at: number, tags: Set<string>, out: GsubTable): void {
  const format = u16(at);
  if (format !== 1) throw new Error(`unsupported MultipleSubst format ${format}`);
  const coverage = readCoverage(u16, at + u16(at + 2));
  const count = u16(at + 4);
  const parsed = new Map<number, number[]>();
  for (let i = 0; i < count && i < coverage.length; i++) {
    const seqAt = at + u16(at + 6 + i * 2);
    const n = u16(seqAt);
    if (!n) throw new Error("a MultipleSubst sequence that deletes its glyph");
    const seq: number[] = [];
    for (let k = 0; k < n; k++) seq.push(u16(seqAt + 2 + k * 2));
    parsed.set(coverage[i]!, seq);
  }
  for (const t of bucket(out.multiple, tags, () => new Map<number, number[]>()))
    for (const [g, seq] of parsed) t.set(g, seq);
}

/** SingleSubst, formats 1 and 2, into one map — the shape a nested lookup is applied from. */
function readSingleInto(
  u16: (at: number) => number,
  i16: (at: number) => number,
  at: number,
  target: Map<number, number>,
): void {
  const format = u16(at);
  if (format !== 1 && format !== 2) throw new Error(`unsupported SingleSubst format ${format}`);
  const coverage = readCoverage(u16, at + u16(at + 2));
  if (format === 1) {
    // A DELTA applied to the glyph id, modulo 65536 — the spec's wording, and the reason this is a
    // signed read: a `fina` lookup commonly maps a whole alphabet by subtracting a constant.
    const delta = i16(at + 4);
    for (const g of coverage) target.set(g, (g + delta) & 0xffff);
    return;
  }
  const count = u16(at + 4);
  for (let i = 0; i < count && i < coverage.length; i++) target.set(coverage[i]!, u16(at + 6 + i * 2));
}

/** LigatureSubst into one map, keyed by first glyph. */
function readLigatureInto(
  u16: (at: number) => number,
  at: number,
  target: Map<number, Array<{ rest: number[]; glyph: number }>>,
): void {
  const format = u16(at);
  if (format !== 1) throw new Error(`unsupported LigatureSubst format ${format}`);
  const coverage = readCoverage(u16, at + u16(at + 2));
  const setCount = u16(at + 4);
  for (let i = 0; i < setCount && i < coverage.length; i++) {
    const first = coverage[i]!;
    const setAt = at + u16(at + 6 + i * 2);
    const ligCount = u16(setAt);
    for (let k = 0; k < ligCount; k++) {
      const ligAt = setAt + u16(setAt + 2 + k * 2);
      const glyph = u16(ligAt);
      const compCount = u16(ligAt + 2);
      const rest: number[] = [];
      // `componentCount` COUNTS THE FIRST GLYPH, which is in the coverage rather than in the array —
      // so the array holds `compCount - 1` entries. Reading `compCount` of them walks off the end of
      // the subtable and into whatever follows.
      for (let c = 1; c < compCount; c++) rest.push(u16(ligAt + 4 + (c - 1) * 2));
      let list = target.get(first);
      if (!list) target.set(first, (list = []));
      list.push({ rest, glyph });
    }
  }
  for (const list of target.values()) list.sort((a, b) => b.rest.length - a.rest.length);
}

// ── contextual and chaining contextual (types 5 and 6) ───────────────────────────────────────────

/** A SequenceLookupRecord array: `seqLookupCount` was read by the caller. */
function readSeqLookups(
  u16: (at: number) => number,
  at: number,
  count: number,
): Array<{ at: number; lookup: number }> {
  const out: Array<{ at: number; lookup: number }> = [];
  for (let i = 0; i < count; i++) out.push({ at: u16(at + i * 4), lookup: u16(at + i * 4 + 2) });
  return out;
}

const glyphSet = (...glyphs: number[]): GlyphMatch => ({ kind: "glyphs", glyphs: new Set(glyphs) });

/** SequenceContext (type 5), formats 1, 2 and 3. */
function readContext(u16: (at: number) => number, at: number): ContextRule[] {
  const format = u16(at);
  const rules: ContextRule[] = [];
  if (format === 1 || format === 2) {
    const coverage = readCoverage(u16, at + u16(at + 2));
    const byClass = format === 2;
    const classes = byClass ? readClassDef(u16, at + u16(at + 4)) : null;
    const countAt = byClass ? at + 6 : at + 4;
    const setCount = u16(countAt);
    for (let i = 0; i < setCount; i++) {
      const setOffset = u16(countAt + 2 + i * 2);
      // A zero offset is "no rules start here", which for a class-based subtable is the normal state
      // of most of the array.
      if (!setOffset) continue;
      // Format 1 indexes its rule sets by COVERAGE INDEX and format 2 by CLASS. Reading one as the
      // other still produces rules, which is why this is spelled out rather than shared.
      const first: GlyphMatch = byClass
        ? { kind: "class", classes: classes!, cls: i }
        : glyphSet(coverage[i] ?? -1);
      const setAt = at + setOffset;
      const ruleCount = u16(setAt);
      for (let k = 0; k < ruleCount; k++) {
        const ruleAt = setAt + u16(setAt + 2 + k * 2);
        const glyphCount = u16(ruleAt);
        const lookupCount = u16(ruleAt + 2);
        if (glyphCount < 1) continue;
        const input: GlyphMatch[] = [first];
        for (let g = 1; g < glyphCount; g++) {
          const v = u16(ruleAt + 4 + (g - 1) * 2);
          input.push(byClass ? { kind: "class", classes: classes!, cls: v } : glyphSet(v));
        }
        rules.push({
          backtrack: [],
          input,
          lookahead: [],
          coverage: byClass ? new Set(coverage) : null,
          lookups: readSeqLookups(u16, ruleAt + 4 + (glyphCount - 1) * 2, lookupCount),
        });
      }
    }
    return rules;
  }
  if (format === 3) {
    const glyphCount = u16(at + 2);
    const lookupCount = u16(at + 4);
    const input: GlyphMatch[] = [];
    for (let g = 0; g < glyphCount; g++)
      input.push({ kind: "glyphs", glyphs: new Set(readCoverage(u16, at + u16(at + 6 + g * 2))) });
    rules.push({
      backtrack: [],
      input,
      lookahead: [],
      coverage: null,
      lookups: readSeqLookups(u16, at + 6 + glyphCount * 2, lookupCount),
    });
    return rules;
  }
  throw new Error(`unsupported SequenceContext format ${format}`);
}

/** ChainedSequenceContext (type 6), formats 1, 2 and 3. */
function readChainContext(u16: (at: number) => number, at: number): ContextRule[] {
  const format = u16(at);
  const rules: ContextRule[] = [];
  if (format === 1 || format === 2) {
    const coverage = readCoverage(u16, at + u16(at + 2));
    const byClass = format === 2;
    // THREE ClassDefs, and they are genuinely different tables: a font may number the same glyph
    // one way as a backtrack and another way as input. Using one of them for all three positions
    // matches a sequence the font never described.
    const backtrackClasses = byClass ? readClassDef(u16, at + u16(at + 4)) : null;
    const inputClasses = byClass ? readClassDef(u16, at + u16(at + 6)) : null;
    const lookaheadClasses = byClass ? readClassDef(u16, at + u16(at + 8)) : null;
    const countAt = byClass ? at + 10 : at + 4;
    const setCount = u16(countAt);
    for (let i = 0; i < setCount; i++) {
      const setOffset = u16(countAt + 2 + i * 2);
      if (!setOffset) continue;
      const first: GlyphMatch = byClass
        ? { kind: "class", classes: inputClasses!, cls: i }
        : glyphSet(coverage[i] ?? -1);
      const setAt = at + setOffset;
      const ruleCount = u16(setAt);
      for (let k = 0; k < ruleCount; k++) {
        let p = setAt + u16(setAt + 2 + k * 2);
        const mk = (v: number, classes: Map<number, number> | null): GlyphMatch =>
          classes ? { kind: "class", classes, cls: v } : glyphSet(v);
        // Backtrack is stored NEAREST FIRST — the array runs backwards through the text, and a
        // reader that walks it forwards matches a sequence that reads the other way round.
        const backtrackCount = u16(p);
        p += 2;
        const backtrack: GlyphMatch[] = [];
        for (let g = 0; g < backtrackCount; g++, p += 2) backtrack.push(mk(u16(p), backtrackClasses));
        const inputCount = u16(p);
        p += 2;
        const input: GlyphMatch[] = [first];
        for (let g = 1; g < inputCount; g++, p += 2) input.push(mk(u16(p), inputClasses));
        const lookaheadCount = u16(p);
        p += 2;
        const lookahead: GlyphMatch[] = [];
        for (let g = 0; g < lookaheadCount; g++, p += 2) lookahead.push(mk(u16(p), lookaheadClasses));
        const lookupCount = u16(p);
        p += 2;
        rules.push({
          backtrack,
          input,
          lookahead,
          coverage: byClass ? new Set(coverage) : null,
          lookups: readSeqLookups(u16, p, lookupCount),
        });
      }
    }
    return rules;
  }
  if (format === 3) {
    let p = at + 2;
    const readCoverages = (): GlyphMatch[] => {
      const count = u16(p);
      p += 2;
      const out: GlyphMatch[] = [];
      for (let g = 0; g < count; g++, p += 2)
        out.push({ kind: "glyphs", glyphs: new Set(readCoverage(u16, at + u16(p))) });
      return out;
    };
    const backtrack = readCoverages();
    const input = readCoverages();
    const lookahead = readCoverages();
    const lookupCount = u16(p);
    p += 2;
    rules.push({ backtrack, input, lookahead, coverage: null, lookups: readSeqLookups(u16, p, lookupCount) });
    return rules;
  }
  throw new Error(`unsupported ChainedSequenceContext format ${format}`);
}

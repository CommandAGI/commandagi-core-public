/**
 * THE SHAPER — codepoints to glyphs, with cursive form selection and ligature substitution.
 *
 * `cmap` alone answers "what glyph is this character", which is the whole answer for Latin and a small
 * part of it for Arabic. This composes the two halves that turn the rest into readable text:
 *
 *   1. {@link joiningForms} decides, from Unicode's own Joining_Type data, whether each character is
 *      isolated, initial, medial or final;
 *   2. {@link GsubTable}'s `init`/`medi`/`fina`/`isol` features turn that decision into a different
 *      GLYPH, because that is where a font keeps the connected shapes;
 *   0. `ccmp` multiple substitutions (GSUB 2) run first: a face that DECOMPOSES a letter into a
 *      skeleton and its dots keeps the positional forms on the skeleton alone;
 *   3. `liga`/`rlig`/`ccmp` then fuse sequences — `fi`, and in Arabic the MANDATORY lam-alef, whose
 *      absence is a spelling error rather than a missing nicety.
 *
 * Order matters and is the spec's: contextual form selection before ligatures, because a lam-alef
 * ligature is formed from the lam's and alef's positional forms, not from their isolated ones.
 *
 *   4. CONTEXTUAL substitution (GSUB 5 and 6) runs between the two: a rule names a sequence of
 *      positions by glyph, class or coverage — with a backtrack and a lookahead for type 6 — and
 *      names the lookups to run at chosen positions INSIDE the match. The nested lookups it names
 *      are usually reachable from no feature at all, which is the point of them.
 *
 *   5. Every one of those passes honours the lookup's own LOOKUP FLAG (`otlayout.ts`): a lookup that
 *      declares IgnoreMarks matches ACROSS a combining mark instead of stopping at it, which is how
 *      a font's own rules are written and what makes `liga` keep firing on text that has been given
 *      a diacritic. A ligature formed across a mark MERGES that mark into its cluster, because the
 *      mark is inside the span of text the ligature now stands for.
 *
 * WHAT THIS IS NOT. There is no MarkToLigature, no contextual POSITIONING (GPOS 7/8), and no Indic
 * reordering, so Devanagari, Khmer and the other scripts that need reordering are still wrong: a
 * pre-base matra is stored after its consonant and must be drawn before it, and nothing here moves
 * it. `ShaperIdentity.openTypeShaping` therefore stays FALSE, and `substitution` names exactly what
 * did run. Reporting a partial shaper as a shaper is the overclaim this file exists to avoid.
 */

import { joiningForms, type JoiningForm } from "./joining.js";
import { glyphMatches, type ContextRule, type GsubTable } from "./gsub.js";
import { SKIP_NOTHING, type GdefTable, type GlyphSkip } from "./otlayout.js";
import type { ShapingCapabilities } from "./types.js";
import type { GposCursive, GposMarks } from "./fontFile.js";

/**
 * WHAT THIS SHAPER IMPLEMENTS, declared beside the code that implements it.
 *
 * `plan.shaper.openTypeShaping` is DERIVED from this record — nothing may assign that boolean — so
 * this is the one place a claim about the native shaper is made, and every entry here has a case in
 * `text/fixtures/shaping.ts` that would fail if it were flipped without the code changing.
 *
 * Three of the eight are `false`, which is why the derived boolean is `false`. They are not oversights
 * and each has a reason worth reading:
 *
 *  - `markToLigature` — GPOS 5. Needs the component index a mark belongs to, which this shaper does
 *    not track through GSUB. Now REACHABLE — a ligature lookup with IgnoreMarks is exactly what
 *    produces the skipped marks whose component index you would record — but reachable is not done,
 *    and guessing a component puts the mark confidently in the wrong place.
 *  - `contextualPositioning` — GPOS 7/8. The same rule machinery as GSUB 5/6 over a different
 *    payload, and the payload is the problem: the GPOS reader resolves each lookup type into the
 *    structure that type needs (pairs, mark anchors, cursive anchors), so there is nothing for a
 *    nested POSITIONING record to be applied to without a general lookup applier.
 *  - `reordering` — nothing here reorders, so Devanagari, Bengali, Khmer, Myanmar and Tai Tham are
 *    still WRONG: a pre-base matra is stored after its consonant and must be drawn before it.
 */
export const NATIVE_SHAPING_CAPABILITIES: ShapingCapabilities = {
  contextualForms: true,
  ligatures: true,
  contextualSubstitution: true,
  markAttachment: true,
  markToLigature: false,
  cursiveAttachment: true,
  contextualPositioning: false,
  reordering: false,
  glyphFiltering: true,
  // `fvar`/`gvar` are parsed by nothing here, and a variable face is shaped at its default instance.
  variations: false,
};

export interface ShapedGlyph {
  /** The glyph to draw. */
  glyph: number;
  /** Index of the FIRST codepoint this glyph came from, into the input array. A ligature keeps the
   *  index of its first component, which is what a caret or a selection needs to map back. */
  index: number;
  /** How many input codepoints this glyph consumed. Greater than 1 only for a ligature. */
  length: number;
  /**
   * The CLUSTER this glyph belongs to — the first codepoint of the smallest span of text that all of
   * this glyph's siblings jointly stand for. Equal to {@link ShapedGlyph.index} except for a glyph a
   * ligature formed ACROSS.
   *
   * A separate field from `index` because the two answer different questions and one of them was
   * about to be quietly wrong. `index` is where this glyph's own codepoints start, and the ligature
   * pass needs it to stay exact: contiguity in the TEXT is what stops a ligature forming across a
   * codepoint the face could not map. `cluster` is what the layout groups by. When a lookup with
   * IgnoreMarks fuses `A B` over the mark between them, the mark's codepoint is inside the
   * ligature's span, so the two glyphs are one cluster — and a mark that kept its own cluster start
   * would split the ligature's cells in half and hand the second component's cell to the mark.
   */
  cluster: number;
  /** The contextual form chosen, for the report. `null` where joining does not apply. */
  form: JoiningForm | null;
}

export interface ShapeResult {
  glyphs: ShapedGlyph[];
  /** Feature tags that actually changed a glyph — what the conformance string reports. */
  applied: string[];
}

export interface ShapeOptions {
  /** `cmap` lookup. A codepoint the face lacks yields `undefined` and is dropped by the caller. */
  glyphFor: (cp: number) => number | undefined;
  gsub: GsubTable;
  /** Off for a face with no GSUB, or when a caller wants raw `cmap` glyphs. */
  enabled?: boolean;
}

const LIGATURE_FEATURES = ["ccmp", "rlig", "liga"] as const;

/**
 * Shape one run of codepoints.
 *
 * The run is assumed to be a single script and direction — `layoutText` itemizes before calling, and
 * shaping across a script boundary would apply one script's features to another's glyphs.
 */
export function shapeRun(codepoints: readonly number[], options: ShapeOptions): ShapeResult {
  const applied = new Set<string>();
  const forms = joiningForms(codepoints);

  // 1. cmap. Each glyph carries its codepoint's joining form, and so does every glyph a
  //    decomposition later makes from it — the per-glyph feature mask a shaper keeps.
  const base: ShapedGlyph[] = [];
  codepoints.forEach((cp, i) => {
    const g = options.glyphFor(cp);
    if (g === undefined) return;
    base.push({ glyph: g, index: i, length: 1, cluster: i, form: forms[i] ?? null });
  });

  if (options.enabled === false) return { glyphs: base, applied: [] };

  // 2. `ccmp` decompositions BEFORE form selection, because a face that decomposes a letter (Noto
  //    Sans Arabic: noon = dotless skeleton + dot) keeps the positional forms on the skeleton only.
  decompose(base, options.gsub.multiple.get("ccmp"), "ccmp", applied);

  // 3. Contextual form selection: the form's multiple substitution first, then its single one, in
  //    that order because that is the order of the lookups under one form feature in every face
  //    examined (a skeleton is substituted, then the dots of the form are moved).
  for (let i = base.length - 1; i >= 0; i--) {
    const here = base[i]!;
    const tag = here.form ?? "isol";
    const seq = options.gsub.multiple.get(tag)?.get(here.glyph);
    const out = seq ?? [here.glyph];
    const single = options.gsub.single.get(tag);
    const changed = out.map((g) => single?.get(g) ?? g);
    const hit = !!seq || changed.some((g, k) => g !== out[k]);
    if (hit) {
      applied.add(tag);
      base.splice(i, 1, ...changed.map((glyph) => ({ ...here, glyph })));
    } else if (here.form !== "isol") {
      // `isol` is a real feature and some fonts use it, but the cmap glyph IS the isolated form in
      // every font that does not. For any other form the font declares no substitution, so the
      // letter keeps its isolated shape and the report says so: the shaper asked and the font had
      // nothing.
      here.form = null;
    }
  }

  // 4. `rlig` decompositions: what a face splits only where no form applied (an isolated kaf).
  decompose(base, options.gsub.multiple.get("rlig"), "rlig", applied);

  // 2. Contextual substitution (GSUB 5 and 6), over the FORM-SELECTED glyphs and before the
  //    ligature pass, because a contextual rule frequently exists to decide WHICH ligature is
  //    allowed to form.
  applyContextual(base, options.gsub, applied);

  // 3. Ligatures, longest match first, over the FORM-SELECTED glyphs — one LOOKUP over the whole run
  //    before the next one starts, which is the spec's order and the reason `gsub.ligature` is a list
  //    of lookups rather than one merged table: two lookups reached through the same feature have
  //    independent lookup FLAGS, and merging them would apply one's filter to the other's rules.
  for (const tag of LIGATURE_FEATURES) {
    const lookups = options.gsub.ligature.get(tag);
    if (!lookups) continue;
    for (const lookup of lookups) {
      for (let i = 0; i < base.length; i++) {
        const here = base[i]!;
        // The cursor only ever sits on a glyph this lookup can SEE. A rule is anchored at a glyph
        // the lookup does not skip; an ignored one is walked over, never matched at.
        if (lookup.skip(here.glyph)) continue;
        const list = lookup.first.get(here.glyph);
        if (!list) continue;
        for (const cand of list) {
          if (!cand.rest.length) continue;
          const components = ligatureMatch(base, i, cand.rest, lookup.skip);
          if (!components) continue;
          formLigature(base, i, components, cand.glyph);
          applied.add(tag);
          break;
        }
      }
    }
  }
  const out = base;

  return { glyphs: out, applied: [...applied].sort() };
}


/**
 * Apply one feature's multiple substitutions in place. The glyphs a sequence makes share the
 * source glyph's codepoint span and cluster: they stand for the same text, and a caret cannot sit
 * between them.
 */
function decompose(
  glyphs: ShapedGlyph[],
  table: ReadonlyMap<number, readonly number[]> | undefined,
  tag: string,
  applied: Set<string>,
): void {
  if (!table) return;
  for (let i = glyphs.length - 1; i >= 0; i--) {
    const here = glyphs[i]!;
    const seq = table.get(here.glyph);
    if (!seq || (seq.length === 1 && seq[0] === here.glyph)) continue;
    glyphs.splice(i, 1, ...seq.map((glyph) => ({ ...here, glyph })));
    applied.add(tag);
  }
}

// ── ligature matching, shared by the feature pass and by a contextual rule's nested lookups ──────

/**
 * The POSITIONS of a ligature's remaining components starting after `at`, or null.
 *
 * Two conditions, and both are load-bearing:
 *
 *   - each component must be the next glyph THIS LOOKUP CAN SEE, so a lookup with IgnoreMarks fuses
 *     `A B` across the combining mark between them, exactly as the font that wrote the rule intends;
 *   - the glyphs walked over, ignored ones included, must be CONTIGUOUS IN THE TEXT. That is the
 *     older guarantee and it survives unchanged: a face that could not map a codepoint leaves its
 *     neighbours adjacent in the glyph array, and a ligature formed across that gap would fuse two
 *     letters the text does not have next to each other.
 */
function ligatureMatch(
  glyphs: readonly ShapedGlyph[],
  at: number,
  rest: readonly number[],
  skip: GlyphSkip,
): number[] | null {
  const here = glyphs[at]!;
  const positions: number[] = [];
  let expect = here.index + here.length;
  let p = at + 1;
  for (let k = 0; k < rest.length; k++) {
    while (p < glyphs.length && skip(glyphs[p]!.glyph)) {
      const over = glyphs[p]!;
      // A glyph a decomposition made ends where its sibling ended: the same text, not a gap.
      if (over.index !== expect && over.index + over.length !== expect) return null;
      expect = Math.max(expect, over.index + over.length);
      p++;
    }
    const comp = glyphs[p];
    if (!comp || comp.glyph !== rest[k] || comp.index !== expect) return null;
    expect = comp.index + comp.length;
    positions.push(p);
    p++;
  }
  return positions;
}

/**
 * Replace a matched ligature IN PLACE and answer where everything went.
 *
 * The ligature takes the FIRST component's slot; the other components disappear; anything the lookup
 * skipped over between them SURVIVES, in order, after the ligature — which is where a shaper has to
 * leave it, because a combining mark whose base was just fused still has to be drawn. Those
 * survivors join the ligature's CLUSTER: their codepoints are inside the span the ligature now
 * stands for, and a survivor that kept its own cluster start would cut the ligature's cells in two.
 *
 * `remap` answers, for any index at or after `at`, where that glyph is now — or -1 if it was eaten.
 * A caller holding positions across this call (a contextual rule's `where` array) needs exactly that,
 * and guessing a neighbour for an eaten position is how a mark ends up on the wrong letter.
 */
function formLigature(
  glyphs: ShapedGlyph[],
  at: number,
  components: readonly number[],
  glyph: number,
): { removed: number; remap: (index: number) => number } {
  const here = glyphs[at]!;
  const end = components[components.length - 1]!;
  const last = glyphs[end]!;
  const eaten = new Set(components);
  const replacement: ShapedGlyph[] = [
    {
      glyph,
      index: here.index,
      // In INPUT codepoints, not in glyphs: a caret maps to the text, and the components may
      // themselves have been form-substituted.
      length: last.index + last.length - here.index,
      cluster: here.cluster,
      form: here.form,
    },
  ];
  const moved = new Map<number, number>([[at, at]]);
  for (let p = at + 1; p <= end; p++) {
    if (eaten.has(p)) {
      moved.set(p, -1);
      continue;
    }
    moved.set(p, at + replacement.length);
    replacement.push({ ...glyphs[p]!, cluster: here.cluster });
  }
  const removed = end - at + 1 - replacement.length;
  glyphs.splice(at, end - at + 1, ...replacement);
  return {
    removed,
    remap: (index: number): number => (index <= end ? (moved.get(index) ?? index) : index - removed),
  };
}

/**
 * The order contextual features are applied in.
 *
 * FEATURE order, not the font's lookup-list order, which is what the spec actually specifies. It is
 * named here and in the conformance string rather than assumed: the same simplification the
 * form-selection and ligature passes already make, and correcting it needs the per-glyph feature
 * masks this shaper does not have.
 */
const CONTEXTUAL_ORDER = ["ccmp", "init", "medi", "fina", "isol", "rlig", "liga", "calt"] as const;

/**
 * Apply every contextual lookup, IN PLACE, and record the feature tags that changed something.
 *
 * One lookup is run over the whole run before the next one starts — the spec's own order, and the
 * reason {@link GsubTable.contextual} keeps lookups apart instead of flattening their rules into one
 * list: a later lookup's rule firing at a position an earlier lookup had not reached yet is a
 * different substitution, not a reordering of the same one.
 */
function applyContextual(glyphs: ShapedGlyph[], gsub: GsubTable, applied: Set<string>): void {
  if (!gsub.contextual.size) return;
  for (const tag of CONTEXTUAL_ORDER) {
    const lookups = gsub.contextual.get(tag);
    if (!lookups) continue;
    for (const { rules, skip } of lookups) {
      for (let i = 0; i < glyphs.length; ) {
        // A lookup is only ever ANCHORED at a glyph it can see. An ignored glyph is walked over by
        // the matcher, never matched at — the same rule HarfBuzz's skipping iterator follows.
        if (skip(glyphs[i]!.glyph)) {
          i += 1;
          continue;
        }
        let next = i + 1;
        for (const rule of rules) {
          const matched = matchRule(glyphs, i, rule, skip);
          if (matched == null) continue;
          // Only the FIRST matching rule of a lookup applies at a position — the spec's rule, and
          // the reason rule order inside a subtable is meaningful.
          const { shrank, changed } = applyNested(glyphs, matched, rule, gsub);
          if (changed) applied.add(tag);
          // Continue AFTER the matched input, however much of it survived a nested ligature.
          next = Math.max(i + 1, matched[matched.length - 1]! + 1 - shrank);
          break;
        }
        i = next;
      }
    }
  }
}

/**
 * The absolute POSITIONS of a rule's matched input at `i`, or null.
 *
 * Positions rather than a length, because a lookup that skips glyphs matches a NON-CONTIGUOUS
 * sequence: `A B` under IgnoreMarks matches at positions 0 and 2 with a mark at 1. Backtrack and
 * lookahead constrain but are not consumed, and both skip the same glyphs the input does.
 */
function matchRule(
  glyphs: readonly ShapedGlyph[],
  i: number,
  rule: ContextRule,
  skip: GlyphSkip,
): number[] | null {
  if (rule.coverage && !rule.coverage.has(glyphs[i]!.glyph)) return null;
  const positions: number[] = [];
  let p = i;
  for (let k = 0; k < rule.input.length; k++) {
    while (p < glyphs.length && skip(glyphs[p]!.glyph)) p++;
    const g = glyphs[p];
    if (!g || !glyphMatches(rule.input[k]!, g.glyph)) return null;
    positions.push(p);
    p++;
  }
  // NEAREST FIRST in both directions, which for the backtrack means walking the text backwards.
  let q = i - 1;
  for (let k = 0; k < rule.backtrack.length; k++) {
    while (q >= 0 && skip(glyphs[q]!.glyph)) q--;
    const g = glyphs[q];
    if (!g || !glyphMatches(rule.backtrack[k]!, g.glyph)) return null;
    q--;
  }
  // The lookahead starts after the LAST MATCHED INPUT, which under skipping is not `i + input.length`.
  let r = p;
  for (let k = 0; k < rule.lookahead.length; k++) {
    while (r < glyphs.length && skip(glyphs[r]!.glyph)) r++;
    const g = glyphs[r];
    if (!g || !glyphMatches(rule.lookahead[k]!, g.glyph)) return null;
    r++;
  }
  return positions;
}

/**
 * Run a rule's nested lookups at their declared positions.
 *
 * Answers how many glyphs the sequence SHRANK by — always zero unless a nested lookup was a ligature
 * — and whether anything changed at all, which is what puts the feature tag in the report. A nested
 * SingleSubst shrinks nothing and is still a substitution that ran.
 *
 * A nested ligature moves everything after it, so a later record's `at` no longer names the glyph
 * the font meant. Positions are remapped through {@link formLigature}'s own answer; a record
 * pointing INTO the glyphs a ligature just ate is dropped rather than redirected, because the
 * position the font named no longer exists and guessing a neighbour is how a mark ends up on the
 * wrong letter.
 *
 * Each nested lookup filters with ITS OWN flag, never the calling rule's: they are two independent
 * lookups and the spec gives each one its own `lookupFlag`.
 */
function applyNested(
  glyphs: ShapedGlyph[],
  matched: readonly number[],
  rule: ContextRule,
  gsub: GsubTable,
): { shrank: number; changed: boolean } {
  const where = [...matched];
  let shrank = 0;
  let changed = false;
  for (const record of rule.lookups) {
    const nested = gsub.nested.get(record.lookup);
    if (!nested) continue;
    const at = where[record.at];
    if (at === undefined || at < 0) continue;
    const here = glyphs[at];
    if (!here) continue;
    if (nested.type === 1) {
      const sub = nested.map.get(here.glyph);
      if (sub !== undefined && sub !== here.glyph) {
        here.glyph = sub;
        changed = true;
      }
      continue;
    }
    const list = nested.ligatures.get(here.glyph);
    if (!list) continue;
    for (const cand of list) {
      if (!cand.rest.length) continue;
      const components = ligatureMatch(glyphs, at, cand.rest, nested.skip);
      if (!components) continue;
      const { removed, remap } = formLigature(glyphs, at, components, cand.glyph);
      for (let k = 0; k < where.length; k++) {
        const w = where[k]!;
        if (w < 0 || w < at) continue;
        where[k] = remap(w);
      }
      shrank += removed;
      changed = true;
      break;
    }
  }
  return { shrank, changed };
}

/**
 * The conformance sentence for {@link ShaperIdentity}.
 *
 * Named rather than boolean, for the reason the kerning string is: "we substituted glyphs" and "we
 * shape OpenType" are different claims, and only one of them is true here.
 */
export interface ShapedFaceReport {
  marks?: GposMarks;
  /** GDEF, for the one question the conformance string has to answer about it: does this face
   *  CLASSIFY its glyphs? Without a GlyphClassDef there is nothing for a lookup flag to filter on,
   *  and saying "IgnoreMarks honoured" over such a face would be a claim about nothing. */
  gdef?: GdefTable;
  /** How many marks this RUN attached — a fact about the text, not about the face. */
  attached?: number;
  cursive?: GposCursive;
  /** How many cursive joins this RUN made. */
  joined?: number;
}

export function substitutionConformance(
  gsub: GsubTable,
  applied: readonly string[],
  face: ShapedFaceReport = {},
): string {
  const { marks, cursive } = face;
  const attached = face.attached ?? 0;
  const joined = face.joined ?? 0;
  const did = applied.length ? applied.join(", ") : "none";
  const subtables = (marks?.base.length ?? 0) + (marks?.mkmk.length ?? 0);
  const hasMarks = subtables > 0;
  // What the FACE offers and what this run USED are different claims, and a conformance string that
  // conflated them would read identically for "no anchors in the font" and "no marks in this text".
  const attachment = hasMarks
    ? `GPOS MarkToBase (type 4) and MarkToMark (type 6) from mark/mkmk over ${subtables} subtable(s), ` +
      `mark classes kept per subtable, intervening advances folded into the offset; Anchor formats 1-3 ` +
      `(design coordinates; anchorPoint and device deltas ignored, being ppem-specific). ` +
      `Attached here: ${attached}`
    : `no mark attachment (this face declares no GPOS mark/mkmk anchors)`;
  const cursiveSubtables = cursive?.subtables.length ?? 0;
  const cursiveText = cursiveSubtables
    ? `GPOS CursivePos (type 3) from curs over ${cursiveSubtables} subtable(s), exit-to-entry, ` +
      `horizontal join paid out of the advance and vertical out of the offset, RIGHT_TO_LEFT lookup ` +
      `flag honoured, offsets chained along the join, joins made ACROSS the glyphs the lookup flag ` +
      `filters out. Joined here: ${joined}`
    : `no cursive attachment (this face declares no GPOS curs anchors)`;
  // THE FACE'S OWN FILTERING, not this shaper's capability. Three distinguishable states, because a
  // string that could not tell them apart would read the same for a font that sets no flag, a font
  // with no GDEF to resolve one against, and a font whose lookups genuinely filter.
  const gdef = face.gdef;
  const setBits = [...new Set([...gsub.filtering, ...(cursive?.filtering ?? [])])].sort();
  const filteringText = !setBits.length
    ? `lookupFlag glyph filtering honoured (no lookup reached here sets a filtering bit)`
    : gdef?.glyphClass.size
      ? `lookupFlag glyph filtering honoured against GDEF: ${setBits.join(", ")}`
      : `lookupFlag glyph filtering INERT: lookups here set ${setBits.join(", ")} and this face ` +
        `declares no GDEF GlyphClassDef to resolve them against, so nothing is skipped`;
  const refused = [
    ...gsub.refusals,
    ...(gdef?.refusals ?? []),
    ...(marks?.refusals ?? []),
    ...(cursive?.refusals ?? []),
  ];
  const refusedText = refused.length ? `; REFUSED: ${refused.join("; ")}` : "";
  return (
    `GSUB SingleSubst (formats 1-2), LigatureSubst, SequenceContext (type 5, formats 1-3) and ` +
    `ChainedSequenceContext (type 6, formats 1-3) with their nested lookups, reached through ` +
    `init/medi/fina/isol/liga/rlig/ccmp/calt in every script, Extension lookups followed, applied in ` +
    `feature order rather than font lookup order; cursive form selection from Unicode Joining_Type; ` +
    `MultipleSubst (type 2) through ccmp before the forms, the forms, then rlig; ` +
    `no alternates (3), no reverse chaining (8). ` +
    `${filteringText}. Applied here: ${did}. ${attachment}. ` +
    `${cursiveText}${refusedText}`
  );
}

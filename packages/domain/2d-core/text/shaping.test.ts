/**
 * THE SHAPING CONFORMANCE RUN — the corpus in `fixtures/shaping.ts`, executed.
 *
 * Two things are enforced here and neither is a unit test:
 *
 *  1. **A capability that is declared must be PROVEN.** For every fixture whose `requires` the current
 *     shaper claims, the case runs and must pass. Flip `NATIVE_SHAPING_CAPABILITIES.reordering` to
 *     `true` without writing a reordering shaper and this file goes red — which is the only mechanism
 *     that makes the record more than a comment.
 *  2. **A capability that is NOT declared must be REPORTED as absent.** The case is skipped, and before
 *     skipping, the plan is checked to say so — `openTypeShaping: false`, the missing capability named
 *     in `substitution`. That is what stops a skip from becoming a quiet pass.
 *
 * A skip prints what it looked for and did not find. On a machine with no Arabic or Devanagari face
 * every real-script case skips, and that is the honest state: unproven here, not proven elsewhere.
 *
 * A case whose face is BUILT is exempt from the second half of that sentence: `buildTestFont.ts`
 * assembles the bytes from the OpenType spec, so the font is present wherever this code compiles and
 * the case cannot skip on any host. That is the answer to the hole `t.skip`-reports-as-`ok` left —
 * not a CI ratchet on fonts nobody here provisions (the runner AMI bakes from stock Ubuntu and
 * installs no font package; DejaVu is there only because Canonical's image happens to ship it, so a
 * ratchet would go red with no commit that caused it).
 */

import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { fontFileMetricsProvider, parseFont, type ParsedFont } from "./fontFile.js";
import { buildTestFont } from "./fixtures/buildTestFont.js";
import { layoutText } from "./layout.js";
import { builtinMetricsProvider, type FontMetricsProvider } from "./metrics.js";
import {
  FULL_OPENTYPE_SHAPING,
  isOpenTypeShaping,
  missingShapingCapabilities,
  NO_SHAPING,
  type ShapingCapabilities,
} from "./types.js";
import { NATIVE_SHAPING_CAPABILITIES } from "./shape.js";
import { SHAPING_FIXTURES, type FaceCandidate, type ShapingFixture } from "./fixtures/shaping.js";

/** The shaper under test: whichever one a font-file provider would use. */
const CAPABILITIES: ShapingCapabilities = NATIVE_SHAPING_CAPABILITIES;

const loaded = new Map<string, ParsedFont | null>();

/**
 * The face a case runs against, or null when the HOST was supposed to supply one and did not.
 *
 * A BUILT face is compiled from the OpenType spec by `buildTestFont.ts` and is therefore present on
 * every machine — this function cannot return null for one, which is what stops those cases from ever
 * skipping. Only a system face can be missing.
 */
function loadFace(face: FaceCandidate): { font: ParsedFont; path: string } | null {
  if (face.kind === "built") return { font: parseFont(face.build()), path: "built from the spec" };
  for (const path of face.paths) {
    if (!loaded.has(path)) {
      let parsed: ParsedFont | null = null;
      if (existsSync(path)) {
        try {
          parsed = parseFont(new Uint8Array(readFileSync(path)));
        } catch {
          parsed = null;
        }
      }
      loaded.set(path, parsed);
    }
    const font = loaded.get(path);
    if (font) return { font, path };
  }
  return null;
}

function planFor(
  text: string,
  direction: ShapingFixture["direction"],
  provider: FontMetricsProvider,
  family: string,
) {
  return layoutText(
    {
      runs: [{ text, style: { font: { family, weight: 400, style: "normal" }, sizePx: 100 } }],
      align: "start",
      direction,
      verticalAlign: "top",
      overflow: "visible",
    },
    { provider },
  );
}

for (const fixture of SHAPING_FIXTURES) {
  const missing = fixture.requires.filter((k) => !CAPABILITIES[k]);

  test(`${fixture.id} — ${fixture.proves}`, (t) => {
    if (missing.length) {
      // UNPROVEN, and the plan has to say so. This is the half that keeps a skip honest: if the
      // capability record ever claims what the shaper cannot do, the assertions below fail before the
      // skip is reached.
      const plan = layoutText(
        {
          runs: [
            {
              text: fixture.text,
              style: { font: { family: "Helvetica", weight: 400, style: "normal" }, sizePx: 100 },
            },
          ],
          align: "start",
          direction: fixture.direction,
          verticalAlign: "top",
          overflow: "visible",
        },
        { provider: builtinMetricsProvider() },
      );
      assert.equal(plan.shaper.openTypeShaping, false, "a shaper missing a capability may not claim shaping");
      for (const k of missing) assert.equal(plan.shaper.capabilities[k], false);
      t.skip(
        `UNPROVEN: this shaper does not implement ${missing.join(", ")}. ` +
          `A full OpenType shaper behind FontMetricsProvider.shape would make this case runnable.`,
      );
      return;
    }

    const face = loadFace(fixture.face);
    if (!face) {
      const where = fixture.face.kind === "system" ? fixture.face.paths.join(", ") : "nowhere";
      t.skip(
        `NO FACE: needs ${fixture.face.needs}. Looked for ${where} and found none. ` +
          `The capability is declared but UNPROVEN on this machine.`,
      );
      return;
    }

    const provider = fontFileMetricsProvider(face.font, { registerOutlines: false });
    if (fixture.requires.length && !provider.shape) {
      t.skip(`NO SHAPING TABLES: ${face.path} has no GSUB or GPOS this reader can use.`);
      return;
    }
    if (!fixture.requires.length && !provider.kern) {
      t.skip(`NO KERNING: ${face.path} declares no pairs this reader can read.`);
      return;
    }
    const family = face.font.family || face.font.postScriptName;
    const shaped = {
      unitsPerEm: face.font.unitsPerEm,
      glyphFor: (cp: number) => face.font.cmap.map.get(cp),
      advanceOf: (gid: number) => face.font.advances[gid] ?? 0,
      kernBetween: (l: number, r: number) => face.font.kerning.lookup(l, r),
    };
    fixture.check(planFor(fixture.text, fixture.direction, provider, family), assert, shaped);
    // THE CONTROLS, through the same face and the same layout. A mechanism that fires everywhere
    // passes every positive case in this corpus and fails here.
    for (const control of fixture.controls ?? []) {
      try {
        control.check(
          planFor(control.text, control.direction ?? fixture.direction, provider, family),
          assert,
          shaped,
        );
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        throw new Error(`CONTROL ${JSON.stringify(control.text)} — ${control.proves}: ${why}`);
      }
    }
  });
}

// ── the gate ─────────────────────────────────────────────────────────────────────────────────────

test("mark attachment is proven on a face this repository BUILDS, not on one the host might have", () => {
  // The defect this closes: the mark cases picked a real system face by PATH EXISTENCE, so the suite's
  // colour was a fact about the MACHINE — green on macOS, red on the Linux runner for a day, and a
  // skip wherever no candidate resolved. `t.skip` reports as `ok` in TAP, so green could mean "no font
  // was found". The fix is not to make CI strict about fonts nobody here provisions; it is to give the
  // claim evidence that is compiled rather than installed.
  const built = SHAPING_FIXTURES.filter((f) => f.face.kind === "built");
  assert.ok(built.length > 0, "at least one case must stand on a built face");
  assert.ok(
    built.some((f) => f.requires.includes("markAttachment")),
    "markAttachment must have a built case, or it goes unproven on any host without the right font",
  );
  // A built face cannot be absent, so these cases cannot reach the NO FACE skip.
  for (const f of built)
    assert.notEqual(loadFace(f.face), null, `${f.id} must never skip for want of a face`);
});

/**
 * WHAT THIS SHAPER CANNOT DO IS REPORTED, on a real plan, over text that would EXPOSE each gap.
 *
 * The corpus's skip path already asserts the capability is `false` before skipping, but a skip
 * reports as `ok` in TAP and the plan it checks is laid out through the built-in AFM provider. This
 * asserts the same thing where it matters: a plan produced by the FULL font-file shaper, over text
 * chosen so that each missing capability is the difference between right and wrong, still says it is
 * missing — in the capability record, in the derived boolean, and in the conformance string a report
 * quotes verbatim.
 *
 * Silently mis-shaping Devanagari is the failure. Mis-shaping it and SAYING SO is the shipped result.
 */
test("the three capabilities this shaper lacks are REPORTED on a real plan, not silently wrong", () => {
  const font = parseFont(buildTestFont({ gsub: true }));
  const provider = fontFileMetricsProvider(font, { registerOutlines: false });
  const cases = [
    {
      missing: "reordering" as const,
      // U+0915 KA then U+093F DEVANAGARI VOWEL SIGN I — a PRE-BASE matra, stored after its consonant
      // and required by Unicode to be DRAWN before it. Nothing here moves it.
      text: "\u0915\u093f",
      names:
        /Devanagari, Bengali, Khmer, Myanmar and Tai Tham are WRONG: a pre-base matra is stored after its consonant/,
    },
    {
      missing: "markToLigature" as const,
      // A ligature with a mark after it: without GPOS 5 there is no component for the mark to
      // attach to, so it cannot be placed on the right half of the ligature.
      text: "AB\u0301",
      names: /a mark cannot be placed on ONE COMPONENT of a ligature/,
    },
    {
      missing: "contextualPositioning" as const,
      text: "ABC",
      names: /a font's positional rules that depend on context do not run/,
    },
  ];
  for (const c of cases) {
    const plan = layoutText(
      {
        runs: [
          {
            text: c.text,
            style: { font: { family: font.family, weight: 400, style: "normal" }, sizePx: 100 },
          },
        ],
        align: "start",
        direction: "ltr",
        verticalAlign: "top",
        overflow: "visible",
      },
      { provider },
    );
    assert.equal(
      plan.shaper.capabilities[c.missing],
      false,
      `${c.missing} must be reported absent on text that exposes it`,
    );
    assert.equal(plan.shaper.openTypeShaping, false, "and the conjunction must be false with it");
    assert.ok(
      missingShapingCapabilities(plan.shaper.capabilities).includes(c.missing),
      `${c.missing} must appear in the plan's own list of what it is missing`,
    );
    assert.match(
      plan.shaper.substitution,
      new RegExp(`NOT SHAPED: [^—]*\\b${c.missing}\\b`),
      `the conformance string must NAME ${c.missing}: ${plan.shaper.substitution}`,
    );
    assert.match(plan.shaper.substitution, c.names, "and say what it means for real text");
  }
});

test("openTypeShaping is DERIVED from the capability record, never assigned", () => {
  const plan = layoutText(
    {
      runs: [{ text: "Ag", style: { font: { family: "Helvetica", weight: 400, style: "normal" }, sizePx: 20 } }],
      align: "start",
      direction: "ltr",
      verticalAlign: "top",
      overflow: "visible",
    },
    { provider: builtinMetricsProvider() },
  );
  assert.deepEqual(plan.shaper.capabilities, NO_SHAPING, "a provider that cannot shape declares nothing");
  assert.equal(plan.shaper.openTypeShaping, isOpenTypeShaping(plan.shaper.capabilities));
  assert.equal(plan.shaper.openTypeShaping, false);
});

test("the conjunction is every named capability, so six of seven is still false", () => {
  // The specific failure this replaces: a hand-written boolean that stayed correct only for as long as
  // whoever edited the file remembered to keep it correct.
  for (const k of FULL_OPENTYPE_SHAPING) {
    const almost = { ...NO_SHAPING } as ShapingCapabilities;
    for (const j of FULL_OPENTYPE_SHAPING) almost[j] = true;
    almost[k] = false;
    assert.equal(isOpenTypeShaping(almost), false, `missing ${k} must not report shaping`);
    assert.deepEqual(missingShapingCapabilities(almost), [k]);
  }
  const all = { ...NO_SHAPING } as ShapingCapabilities;
  for (const j of FULL_OPENTYPE_SHAPING) all[j] = true;
  assert.equal(isOpenTypeShaping(all), true, "all of them, and only then");
});

test("the native shaper's declaration matches what the corpus can prove", () => {
  // NOT a restatement of the record — a statement of the FIVE capabilities the corpus exists to keep
  // false until real code lands. If one of these is flipped, the fixture above it starts running and
  // has to pass; if it is flipped WITHOUT the code, this assertion is the first thing to go red.
  assert.equal(NATIVE_SHAPING_CAPABILITIES.markToLigature, false, "GPOS 5 is not implemented");
  assert.equal(NATIVE_SHAPING_CAPABILITIES.contextualPositioning, false, "GPOS 7/8 is not implemented");
  assert.equal(NATIVE_SHAPING_CAPABILITIES.reordering, false, "nothing here reorders");
  assert.equal(isOpenTypeShaping(NATIVE_SHAPING_CAPABILITIES), false);

  // The other half of the same statement, and the half that was missing: a capability that IS
  // declared must have a case standing on a BUILT face, or the declaration rests on whatever font
  // the host happens to have. A system-face case can only ever skip on a machine without the font,
  // and a skip reports as `ok`.
  const proven = new Set(
    SHAPING_FIXTURES.filter((f) => f.face.kind === "built").flatMap((f) => f.requires),
  );
  for (const k of [
    "contextualForms",
    "ligatures",
    "contextualSubstitution",
    "markAttachment",
    "cursiveAttachment",
    "glyphFiltering",
  ] as const) {
    assert.equal(NATIVE_SHAPING_CAPABILITIES[k], true, `${k} is implemented`);
    assert.ok(proven.has(k), `${k} is declared but no BUILT case requires it — it is unproven on any host without the right font`);
  }
});

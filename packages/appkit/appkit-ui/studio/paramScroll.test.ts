/**
 * **One scroll region per surface** — asserted where the rule can actually be broken.
 *
 * The Parameters panel is a scrolling column of boxes, and each box used to be a scroller of its own
 * under a `max-h`. Two nested scrollers are not a cosmetic problem: the inner one captures the drag, so
 * on a phone a flick meant to move down the cohort instead nudges one trial's settings by three rows and
 * the list never budges. The panel scrolls; its controls size to their content.
 *
 * There is no render harness in `deployments/platform/cloudflare/web-app-worker`, so this is a source-text assertion — the same instrument
 * `packages/applets/human-body/src/trial.test.ts` uses to pin a structural rule about a file. Comments are stripped first,
 * because the lines explaining why a box no longer clips its overflow say the words out loud.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => withoutComments(readFileSync(join(here, name), "utf8"));

/** Drop block comments (which also covers JSX comment braces) and line comments, sparing `https://`. */
function withoutComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const SCROLLER = /\boverflow(-[xy])?-(auto|scroll)\b/;
const HEIGHT_CAP = /\bmax-h-|\bmaxHeight\b/;

const count = (src: string, re: RegExp) => src.match(new RegExp(re.source, "g"))?.length ?? 0;

describe("the Parameters panel scrolls; its controls do not", () => {
  it("gives every individual parameter control no scroller and no height cap", () => {
    // `ParamControls` is every widget a studio can declare — range, choice, select, text, toggle, multi,
    // and the layer families. A control that scrolls internally is unreachable by drag inside a panel
    // that also scrolls, and a capped one hides its own tail.
    const src = read("ParamControls.tsx");
    assert.equal(count(src, SCROLLER), 0);
    assert.equal(count(src, HEIGHT_CAP), 0);
  });

  it("keeps exactly one scroll region in the panel — the panel's own body", () => {
    const src = read("ParametersPanel.tsx");
    assert.equal(count(src, SCROLLER), 1);
    // MUST-FAIL CONTROL. Counting scrollers alone would still pass if the one survivor were an inner box
    // and the panel body had lost its own, so name which element is allowed to be it: the flex child that
    // takes the panel's remaining height.
    const scroller = src.split("\n").find((line) => SCROLLER.test(line));
    assert.ok(scroller);
    assert.ok(scroller.includes("flex-1"));
    assert.ok(scroller.includes("min-h-0"));
  });

  it("caps no box's height, so a trial's settings size to what the trial actually has", () => {
    assert.equal(count(read("ParametersPanel.tsx"), HEIGHT_CAP), 0);
  });

  it("pins each box's header instead, which is what the removed inner scroller bought", () => {
    // The `max-h` was load-bearing: it stopped one trial with a dozen variables from pushing the rest of
    // the cohort off the rail. Deleting it without replacing what it bought would be a regression, so the
    // replacement is asserted here — the defaults box and the trial box keep their naming row pinned to
    // the top of the panel's one scroller, so the list you navigate by is always on screen.
    const src = read("ParametersPanel.tsx");
    assert.equal(count(src, /\bsticky top-0\b/), 2);
    // And `overflow-hidden` must stay off those boxes: it would make each box its own scroll container,
    // and a box that does not scroll pins nothing.
    assert.equal(count(src, /\boverflow-hidden\b/), 0);
  });
});

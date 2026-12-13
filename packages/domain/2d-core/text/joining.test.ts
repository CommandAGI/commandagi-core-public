// Arabic-style cursive joining. The assertions are facts about the SCRIPT — which letters connect to
// which, in real words — not about this implementation, and several of them are the specific cases a
// naive joiner gets wrong.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { joiningForms, joiningType, type JoiningForm } from "./joining.js";

const cps = (s: string): number[] => [...s].map((c) => c.codePointAt(0)!);
const forms = (s: string): JoiningForm[] => joiningForms(cps(s));

test("the joining types match the UCD for the characters that define each class", () => {
  assert.equal(joiningType(0x0628), "D", "beh joins on both sides");
  assert.equal(joiningType(0x0627), "R", "alef joins only to its right");
  assert.equal(joiningType(0x0640), "C", "tatweel is join-causing and has no form of its own");
  assert.equal(joiningType(0x064e), "T", "fatha is transparent");
  assert.equal(joiningType(0x200d), "C", "ZWJ forces a join");
  assert.equal(joiningType(0x200c), "U", "ZWNJ forbids one");
  assert.equal(joiningType(0x0041), "U", "Latin A joins nothing");
  assert.equal(joiningType(0x4e00), "U", "and so does a Han ideograph");
});

test("بب — two dual-joining letters are init then fina", () => {
  assert.deepEqual(forms("بب"), ["init", "fina"]);
});

test("ببب — a dual-joining letter between two others is MEDIAL", () => {
  assert.deepEqual(forms("ببب"), ["init", "medi", "fina"]);
});

test("با — alef is right-joining, so it ENDS the run and never starts one", () => {
  // beh offers a join forward and alef accepts it; alef offers nothing to its right.
  assert.deepEqual(forms("با"), ["init", "fina"]);
  // The other order does not join at all: alef cannot join forward.
  assert.deepEqual(forms("اب"), ["isol", "isol"]);
});

test("اب ب — alef breaks a run in the middle, which is why Arabic words have gaps", () => {
  // beh, alef, beh: the first beh joins onto alef (init/fina), and the alef offers nothing forward,
  // so the last beh is isolated. This is the single most visible property of the script.
  assert.deepEqual(forms("باب"), ["init", "fina", "isol"]);
});

test("a TRANSPARENT mark between two letters must not break the join", () => {
  // beh + fatha + beh. Treating the mark as opaque gives ["isol","isol","isol"] — every joined word
  // with a vowel mark falls apart, and it looks like a font problem rather than a shaper one.
  assert.deepEqual(forms("بَب"), ["init", "isol", "fina"]);
  // Several marks in a row, and marks at the very ends, are all still transparent.
  assert.deepEqual(forms("َبَُبَ"), [
    "isol", "init", "isol", "isol", "fina", "isol",
  ]);
});

test("tatweel is JOIN-CAUSING: it joins on both sides and takes a form itself", () => {
  // The kashida used to stretch a word. It is `C`, so it both accepts and offers joins.
  assert.deepEqual(forms("بـب"), ["init", "medi", "fina"]);
});

test("ZWJ forces a join and ZWNJ prevents one, which is what they are for", () => {
  // A lone beh with ZWJ after it takes its INITIAL form — which is how a font specimen shows one form
  // of a letter in isolation. The ZWJ itself is `fina`: it accepted the join from the beh and has
  // nothing after it to join onward to.
  assert.deepEqual(forms("ب‍"), ["init", "fina"]);
  // ZWNJ between two letters that would otherwise join breaks them apart.
  assert.deepEqual(forms("ب‌ب"), ["isol", "isol", "isol"]);
});

test("Latin and CJK are untouched, which is most text", () => {
  assert.deepEqual(forms("Hello"), ["isol", "isol", "isol", "isol", "isol"]);
  assert.deepEqual(forms("漢字"), ["isol", "isol"]);
  assert.deepEqual(forms(""), []);
});

test("a Latin character between two Arabic letters breaks the run", () => {
  // `U` is opaque, unlike `T`. This is the pair of behaviours a joiner must keep distinct, and mixing
  // them up is why the transparent test above exists.
  assert.deepEqual(forms("بAب"), ["isol", "isol", "isol"]);
});

test("سلام — a real word, joined the way it is written", () => {
  // seen (D), lam (D), alef (R), meem (D). The alef ends the joined run, so meem stands alone.
  assert.deepEqual(forms("سلام"), ["init", "medi", "fina", "isol"]);
});

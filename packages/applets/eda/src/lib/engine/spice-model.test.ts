// `.MODEL` — real vendor cards, read and then MEASURED against the datasheets those parts are sold on.
//
// ── WHAT IS ANCHORED ON WHAT ────────────────────────────────────────────────────────────────────────
//
// Three independent anchors, none of which is this code:
//
//   1. THE CARD TEXT. Every card below is a published vendor SPICE model, and three of them are the
//      SAME cards `./model-library.ts` quotes in its own `provenance.source` strings. So the parsed
//      parameters are compared against a SECOND, INDEPENDENT TRANSCRIPTION of the same document — the
//      hand-entered curated table. Two transcriptions of one vendor card agreeing is evidence; a
//      parser agreeing with itself is not.
//   2. A DATASHEET OPERATING POINT. Forward voltage at a stated current, hFE band at a stated IC and
//      VCE, VGS(th) at the datasheet's own 250 uA. These come from the part's data sheet and are the
//      numbers the part is sold on — the curated library records the same bands, with its citations.
//   3. THE PUBLISHED PARAMETER LISTS. A card naming a parameter the kernel cannot use must SAY SO,
//      and the parameters in question (CJE, CJC, TF, TR) are the ones `model-library.ts:804` already
//      records as having nowhere to go.
//
// ── THE MUST-FAIL CONTROLS ──────────────────────────────────────────────────────────────────────────
//
//   C1  A reader that DROPS the parameters it cannot use, and still reports datasheet confidence.
//       Caught by asserting the count and the names on `unmodelled`, and that the limitation names
//       them. This is the failure the whole module is shaped around.
//   C2  A reader that accepts a BSIM or LEVEL=3 card into a Level-1 parameter set. Caught by asserting
//       the refusal, and that the refusal NAMES THE LEVEL.
//   C3  A reader that treats a refused card as an absent one. Caught by asserting `resolveSpiceModel`
//       answers `refused` and not `miss`.
//   C4  A reader that gives an undeclared card datasheet provenance. Caught by asserting the
//       confidence of an `unknown`-origin library.
//
// DETERMINISTIC: no Math.random, no timing.

import test from "node:test";
import assert from "node:assert/strict";
import {
  provenanceOf,
  readSpiceLibrary,
  resolveSpiceModel,
  type ImportedBjt,
  type ImportedDiode,
  type ImportedMosfet,
  type SpiceOrigin,
} from "./spice-model";
import { lookupBjt, lookupDiode } from "./model-library";
import { operatingPoint, type Circuit } from "./analysis";
import {
  BipolarTransistor,
  CurrentSource,
  Diode,
  Mosfet,
  VoltageSource,
  type DiodeParams,
} from "./devices";
import { GROUND, type Device } from "./mna";

import { literals } from "@commandagi/document/graph";
// ── The vendor cards ────────────────────────────────────────────────────────────────────────────────
//
// Each is quoted with the document it came from. The first two are the exact cards `model-library.ts`
// cites for these parts; the third is International Rectifier's published Level-1 model for the
// IRF540, as shipped in the vendor's own SPICE library and reproduced in the PSpice/LTspice
// distributions.

/** Fairchild/onsemi, as cited at `model-library.ts` SILICON_SIGNAL.provenance.source. */
const CARD_1N4148 =
  ".MODEL 1N4148 D(IS=2.52n RS=0.568 N=1.752 CJO=4p M=0.4 TT=20n BV=100 IBV=0.1u)";

/**
 * Philips/Fairchild, the FULL card — the one `model-library.ts` quotes the DC half of and whose charge
 * half its comment at `:804` says has nowhere to go. Wrapped at 60 columns exactly as it ships.
 */
const CARD_2N3904 = [
  ".MODEL 2N3904 NPN(Is=6.734f Xti=3 Eg=1.11 Vaf=74.03 Bf=416.4 Ne=1.259",
  "+ Ise=6.734f Ikf=66.78m Xtb=1.5 Br=.7371 Nc=2 Isc=0 Ikr=0 Rc=1",
  "+ Cjc=3.638p Mjc=.3085 Vjc=.75 Fc=.5 Cje=4.493p Mje=.2593 Vje=.75",
  "+ Tr=239.5n Tf=301.2p Itf=.4 Vtf=4 Xtf=2 Rb=10)",
].join("\n");

/** International Rectifier's Level-1 card for the IRF540, from the subcircuit its SPICE library ships. */
const CARD_IRF540_MM =
  ".MODEL MM NMOS LEVEL=1 IS=1e-32\n" +
  "+VTO=3.72224 LAMBDA=0.00470693 KP=8.10778\n" +
  "+CGSO=1.53245e-05 CGDO=1e-11";

const VENDOR: SpiceOrigin = {
  kind: "vendor",
  vendor: "the part's manufacturer",
  document: "published SPICE model library",
};

const libraryOf = (text: string, origin: SpiceOrigin = VENDOR) =>
  readSpiceLibrary(text, { source: "vendor.lib", origin });

const modelNamed = (text: string, name: string, origin: SpiceOrigin = VENDOR) => {
  const lib = libraryOf(text, origin);
  const found = resolveSpiceModel(lib, name);
  assert.equal(
    found.kind,
    "model",
    `expected a model for ${name}; problems: ${JSON.stringify(lib.problems)}`,
  );
  return {
    lib,
    model: (found as { kind: "model"; model: ImportedDiode | ImportedBjt | ImportedMosfet }).model,
  };
};

const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);

// ── Measurement harnesses ───────────────────────────────────────────────────────────────────────────
//
// Written here rather than imported so a broken harness reads as a broken test rather than as a reader
// defect. Each builds the circuit its datasheet describes and reads the number the datasheet quotes.

/** A diode's forward drop at an EXACT test current — driven from a current source, as a datasheet is. */
function forwardVoltage(params: DiodeParams, current: number): number {
  const devices: Device[] = [
    new CurrentSource("I1", GROUND, 0, current),
    new Diode("D1", 0, GROUND, params),
  ];
  const circuit: Circuit = { devices, nodeCount: 1, nodeNames: ["anode"] };
  return operatingPoint(circuit).x[0]!;
}

/** Collector current with the emitter grounded, the base current forced and Vce forced. */
function collectorCurrent(model: ImportedBjt, ib: number, vce: number): number {
  const sign = model.type === "npn" ? 1 : -1;
  const vsrc = new VoltageSource("VCE", 0, GROUND, sign * vce);
  const devices: Device[] = [
    vsrc,
    model.type === "npn"
      ? new CurrentSource("IB", GROUND, 1, ib)
      : new CurrentSource("IB", 1, GROUND, ib),
    new BipolarTransistor("Q1", model.type, 0, 1, GROUND, model.params),
  ];
  const op = operatingPoint({ devices, nodeCount: 2, nodeNames: ["c", "b"] });
  return -op.x[vsrc.currentIndex()]! * sign;
}

/** hFE at the datasheet's stated collector current: bisect log(IB) until IC lands on the quoted point. */
function hfeAt(model: ImportedBjt, ic: number, vce: number): number {
  let lo = ic / 2000;
  let hi = ic / 5;
  assert.ok(
    collectorCurrent(model, lo, vce) < ic && collectorCurrent(model, hi, vce) > ic,
    `IB bracket [${lo}, ${hi}] A does not straddle IC = ${ic} A`,
  );
  for (let i = 0; i < 80; i++) {
    const mid = Math.sqrt(lo * hi);
    if (collectorCurrent(model, mid, vce) < ic) lo = mid;
    else hi = mid;
  }
  const ib = Math.sqrt(lo * hi);
  return collectorCurrent(model, ib, vce) / ib;
}

/**
 * VGS(th) in the datasheet's own configuration: gate tied to drain, the stated current forced.
 *
 * The GEOMETRY IS AN ARGUMENT because a `.MODEL` card does not carry one and this reader invents none:
 * β = KP × W/L, so a threshold measured at a made-up W/L is a measurement of the made-up number. The
 * caller passes what the vendor's own instance line states.
 */
function measuredThreshold(
  model: ImportedMosfet,
  idTest: number,
  channel: { w: number; l: number },
): number {
  const devices: Device[] = [
    model.type === "nmos"
      ? new CurrentSource("ID", GROUND, 0, idTest)
      : new CurrentSource("ID", 0, GROUND, idTest),
    new Mosfet("M1", model.type, 0, 0, GROUND, GROUND, { ...model.params, ...channel }),
  ];
  return Math.abs(operatingPoint({ devices, nodeCount: 1, nodeNames: ["dg"] }).x[0]!);
}

// ── Clause 1: a real card parses, and the device reproduces a datasheet point ────────────────────────

test("a real 1N4148 card parses to the same numbers the curated table transcribed by hand", () => {
  const { model } = modelNamed(CARD_1N4148, "1N4148");
  assert.equal(model.kind, "diode");
  const params = (model as ImportedDiode).params;
  const curated = lookupDiode("1N4148")!;
  // Only the parameters the CARD names: the curated entry adds VJ from its own parameterProvenance,
  // which the card omits, and that difference is documented there rather than a disagreement.
  for (const key of ["is", "rs", "n", "cj0", "m", "tt", "bv", "ibv"] as const) {
    assert.equal(
      params[key],
      curated.params[key],
      `${key}: the parser and the hand transcription of the same card disagree`,
    );
  }
});

test("the parsed 1N4148 holds Vishay's published forward-voltage limit at 10 mA", () => {
  const { model } = modelNamed(CARD_1N4148, "1N4148");
  const anchor = lookupDiode("1N4148")!.anchors.forward.find((a) => a.current === 10e-3)!;
  const vf = forwardVoltage((model as ImportedDiode).params, anchor.current);
  assert.ok(
    vf >= anchor.vfMin && vf <= anchor.vfMax,
    `VF at 10 mA = ${vf} V, outside the published ${anchor.vfMin}..${anchor.vfMax} V (${anchor.source})`,
  );
});

test("a real 2N3904 card parses to the curated table's DC parameters, IKR=0 included", () => {
  const { model } = modelNamed(CARD_2N3904, "2N3904");
  assert.equal(model.kind, "bjt");
  const bjt = model as ImportedBjt;
  assert.equal(bjt.type, "npn");
  const curated = lookupBjt("2N3904")!;
  for (const key of [
    "is",
    "bf",
    "br",
    "vaf",
    "ikf",
    "ise",
    "ne",
    "isc",
    "nc",
    "rb",
    "rc",
  ] as const) {
    assert.equal(
      bjt.params[key],
      curated.params[key],
      `${key} disagrees with the hand transcription`,
    );
  }
  // `Ikr=0` on a card means THE MECHANISM IS OFF, which BjtParams spells Infinity. A literal 0 is
  // rejected by devices.ts, correctly — a zero knee current is not a device.
  assert.equal(bjt.params.ikr, Infinity, "IKR=0 must become Infinity, not 0");
  assert.equal(curated.params.ikr, Infinity, "and the curated table already spells it that way");
  assert.equal(
    bjt.params.isc,
    0,
    "ISC=0 is a real zero: it is a leakage current, not a mechanism switch",
  );
});

test("the parsed 2N3904 holds onsemi's published hFE band at IC = 10 mA, VCE = 1 V", () => {
  const { model } = modelNamed(CARD_2N3904, "2N3904");
  const anchor = lookupBjt("2N3904")!.anchors.hfe.find((a) => a.ic === 10e-3)!;
  const beta = hfeAt(model as ImportedBjt, anchor.ic, anchor.vce);
  assert.ok(
    beta >= anchor.min && beta <= anchor.max,
    `hFE = ${beta}, outside the published ${anchor.min}..${anchor.max} (${anchor.source})`,
  );
});

test("a real IRF540 Level-1 card parses, and holds the datasheet VGS(th) band", () => {
  const { model } = modelNamed(CARD_IRF540_MM, "MM");
  assert.equal(model.kind, "mosfet");
  const mos = model as ImportedMosfet;
  assert.equal(mos.type, "nmos");
  near(mos.params.vto!, 3.72224, 1e-9, "VTO off the card");
  near(mos.params.kp!, 8.10778, 1e-9, "KP off the card");
  near(mos.params.lambda!, 0.00470693, 1e-12, "LAMBDA off the card");
  // A .MODEL card never carries W or L — channel geometry belongs on the instance line — and this
  // reader supplies NO default for it, because beta = KP x W/L means a default geometry silently sets
  // every current the device reports. devices.ts states the law on the field: "Both required: there is
  // no sensible default geometry."
  assert.equal(mos.params.w, undefined, "a .MODEL card carries no W and none is invented");
  assert.equal(mos.params.l, undefined, "a .MODEL card carries no L and none is invented");
  assert.ok(
    mos.limitations.some((l) => l.includes("REFUSED") && l.includes("CARRIES NO")),
    "the missing geometry must be stated, and stated as a refusal rather than a default",
  );
  // International Rectifier IRF540 data sheet: VGS(th) = 2.0 V min, 4.0 V max at ID = 250 uA.
  // The geometry is IR's OWN, off the `M1 9 7 8 8 MM L=100u W=100u` line of the IRF540 subcircuit in
  // the same published library — a vendor number, not a house default.
  const vth = measuredThreshold(mos, 250e-6, { w: 100e-6, l: 100e-6 });
  assert.ok(vth >= 2.0 && vth <= 4.0, `VGS(th) = ${vth} V, outside the published 2.0..4.0 V band`);
});

// ── Clause 4: a parameter with nowhere to go is REPORTED, never dropped ──────────────────────────────

test("C1 MUST-FAIL CONTROL: what a card carries and this kernel cannot use is recorded, not dropped", () => {
  // THIS TEST CHANGED WHEN W17 LANDED, AND THE CHANGE IS THE POINT. It used to assert that CJC, CJE,
  // TF, TR, MJC, VJC, MJE, VJE and FC were all in `unmodelled` — because `BjtParams` had nowhere to
  // put them. It does now, so they are READ, and a test still demanding they be recorded as
  // unusable would be pinning a limitation the code no longer has.
  //
  // What survives is the same must-fail control over a SMALLER set: the temperature extrapolation
  // (XTI/EG/XTB, no temperature sweep) and the high-current transit-time modulation (ITF/VTF/XTF,
  // TF is constant here). A reader that dropped one of those and still reported datasheet confidence
  // is a plausible wrong answer with no error.
  const { model } = modelNamed(CARD_2N3904, "2N3904");
  const byName = new Map(model.unmodelled.map((u) => [u.name, u.raw]));
  for (const [name, raw] of [
    ["ITF", ".4"],
    ["VTF", "4"],
    ["XTF", "2"],
    ["XTI", "3"],
    ["XTB", "1.5"],
    ["EG", "1.11"],
  ] as const) {
    assert.equal(byName.get(name), raw, `${name} is missing from \`unmodelled\` or lost its value`);
  }
  assert.equal(
    model.unmodelled.length,
    6,
    "the count is fixed: a silently dropped parameter changes it",
  );
  for (const u of model.unmodelled) {
    assert.ok(u.why.length > 20, `${u.name} has no explanation of what would be needed to use it`);
  }
});

test("and the model's LIMITATIONS name them, so a consumer that reads only those still learns", () => {
  const { model } = modelNamed(CARD_2N3904, "2N3904");
  const text = model.limitations.join(" ");
  assert.ok(text.includes("XTF=2"), "the limitation quotes the parameter and its value");
  assert.ok(text.includes("ITF=.4"));
  assert.ok(/NOT approximated/i.test(text), "and says they were not approximated");
});

test("the charge parameters DO reach the params object, field for field off the card", () => {
  // The other half of the change above: a card's CJE/CJC/TF/TR are now inputs to the shipped model,
  // so the test that used to demand they be absent now pins their VALUES. Anchored on the card text
  // in CARD_2N3904, which is International/Philips's published transcription and not this code.
  const { model } = modelNamed(CARD_2N3904, "2N3904");
  const params = (model as ImportedBjt).params as Record<string, unknown>;
  assert.equal(params.cjc, 3.638e-12);
  assert.equal(params.cje, 4.493e-12);
  assert.equal(params.mjc, 0.3085);
  assert.equal(params.mje, 0.2593);
  assert.equal(params.vjc, 0.75);
  assert.equal(params.vje, 0.75);
  assert.equal(params.tf, 301.2e-12);
  assert.equal(params.tr, 239.5e-9);
  assert.equal(params.fc, 0.5);
  // And what is still unmodelled must STILL not leak, or `unmodelled` would be describing a
  // parameter the device is quietly using.
  for (const key of ["xti", "eg", "xtb", "itf", "vtf", "xtf"]) {
    assert.equal(params[key], undefined, `${key} leaked into BjtParams, where nothing reads it`);
  }
});

test("a MOSFET card's gate overlap charge is read; only the bulk CONDUCTION is unmodelled", () => {
  const { model } = modelNamed(CARD_IRF540_MM, "MM");
  const names = model.unmodelled.map((u) => u.name).sort();
  assert.deepEqual(
    names,
    ["IS"],
    "IS is the bulk junction's saturation current, and there is no diode",
  );
  const params = (model as { params: Record<string, unknown> }).params;
  assert.equal(params.cgso, 1.53245e-5, "CGSO is F/m off IR's own card");
  assert.equal(params.cgdo, 1e-11);
  assert.ok(
    model.unmodelled.find((u) => u.name === "IS")!.why.includes("body diode"),
    "and it says what the kernel would need",
  );
});

// ── Clause 5: an unsupported level or type is REFUSED, naming what it saw ────────────────────────────

test("C2 MUST-FAIL CONTROL: a BSIM card is refused, and the refusal names the level", () => {
  // The parameter NAMES are shared across levels and the MEANINGS are not. A BSIM card read into a
  // Level-1 parameter set produces a device that solves and whose threshold belongs to another model.
  const lib = libraryOf(".MODEL nch NMOS(LEVEL=49 VTH0=0.4 U0=350 TOX=4e-9)");
  const found = resolveSpiceModel(lib, "nch");
  assert.equal(found.kind, "refused");
  const reason = (found as { kind: "refused"; refusal: { reason: string } }).refusal.reason;
  assert.ok(reason.includes("LEVEL=49"), `the refusal must name the level it saw; got: ${reason}`);
  assert.ok(/Level-1/.test(reason), "and what this kernel implements");
});

test("LEVEL=3 is refused as well — it is the one that looks most like a Level-1 card", () => {
  const lib = libraryOf(".MODEL M1 NMOS(LEVEL=3 VTO=2.1 KP=0.28 GAMMA=0.5 PHI=0.6)");
  const found = resolveSpiceModel(lib, "M1");
  assert.equal(found.kind, "refused");
  assert.ok((found as { refusal: { reason: string } }).refusal.reason.includes("LEVEL=3"));
});

test("a .MODEL type outside D/NPN/PNP/NMOS/PMOS is refused, naming the type", () => {
  for (const [card, name, type] of [
    [".MODEL J1 NJF(VTO=-2 BETA=1m)", "J1", "NJF"],
    [".MODEL SW1 SW(RON=1 ROFF=1MEG VT=2)", "SW1", "SW"],
    [".MODEL K1 CORE(AREA=1 PATH=1)", "K1", "CORE"],
  ] as const) {
    const found = resolveSpiceModel(libraryOf(card), name);
    assert.equal(found.kind, "refused", `${type} should be refused`);
    assert.ok(
      (found as { refusal: { reason: string } }).refusal.reason.includes(type),
      `the refusal must name "${type}"`,
    );
  }
});

test("an unrecognised parameter name refuses the card rather than being ignored", () => {
  const found = resolveSpiceModel(libraryOf(".MODEL D1 D(IS=1n WOBBLE=3)"), "D1");
  assert.equal(found.kind, "refused");
  const reason = (found as { refusal: { reason: string } }).refusal.reason;
  assert.ok(reason.includes("WOBBLE"), "the refusal names the parameter it did not recognise");
});

test("a card understood only in part is refused: a stray token is not a parameter", () => {
  const found = resolveSpiceModel(libraryOf(".MODEL D1 D(IS=1n LEVEL N=1.7)"), "D1");
  assert.equal(found.kind, "refused");
  assert.ok((found as { refusal: { reason: string } }).refusal.reason.includes("LEVEL"));
});

test("C3 MUST-FAIL CONTROL: a REFUSED card is not a MISS, and the lookup says which", () => {
  // "We cannot model this part and here is why" and "we have never heard of this part" are different
  // answers, and every consumer of this library says a different thing about them.
  const lib = libraryOf(".MODEL nch NMOS(LEVEL=49 VTH0=0.4)");
  assert.equal(resolveSpiceModel(lib, "nch").kind, "refused");
  assert.equal(resolveSpiceModel(lib, "2N3904").kind, "miss");
});

test("two cards under one name lose to each other rather than one silently winning", () => {
  const lib = libraryOf([".MODEL D1 D(IS=1n)", ".MODEL D1 D(IS=5n)"].join("\n"));
  const found = resolveSpiceModel(lib, "D1");
  assert.equal(found.kind, "refused");
  assert.ok((found as { refusal: { reason: string } }).refusal.reason.includes("claimed twice"));
});

// ── Provenance is by construction ───────────────────────────────────────────────────────────────────

test("a card from a NAMED vendor document is datasheet confidence, and says which document", () => {
  const { model } = modelNamed(CARD_1N4148, "1N4148", {
    kind: "vendor",
    vendor: "Fairchild",
    document: "discrete SPICE library",
  });
  assert.equal(model.provenance.confidence, "datasheet");
  assert.ok(model.provenance.source.includes("Fairchild"));
  assert.ok(model.provenance.source.includes("discrete SPICE library"));
  assert.ok(model.provenance.source.includes("1N4148"), "and the card it came from");
});

test("C4 MUST-FAIL CONTROL: a card of undeclared origin is NOT datasheet-backed", () => {
  const { model } = modelNamed(CARD_1N4148, "1N4148", {
    kind: "unknown",
    note: "pasted by a user",
  });
  assert.notEqual(model.provenance.confidence, "datasheet");
  assert.equal(model.provenance.confidence, "estimated");
  assert.ok(model.provenance.note!.length > 40, "and it says why it claims the weakest level");
  assert.ok(model.provenance.source.includes("pasted by a user"), "carrying the caller's own note");
});

test("provenanceOf has no third state — a caller cannot forget to declare an origin", () => {
  assert.equal(
    provenanceOf({ kind: "vendor", vendor: "V", document: "D" }, "X").confidence,
    "datasheet",
  );
  assert.equal(provenanceOf({ kind: "unknown", note: "n" }, "X").confidence, "estimated");
});

// ── File-level rules ────────────────────────────────────────────────────────────────────────────────

test("a library is read card by card: an unusable card does not lose the usable ones", () => {
  // A real vendor library is mostly cards this kernel cannot use. Throwing on the file would make the
  // reader useless; the refusals are kept beside the models instead.
  const lib = libraryOf(
    [CARD_1N4148, ".MODEL nch NMOS(LEVEL=49 VTH0=0.4)", ".MODEL J1 NJF(VTO=-2)", CARD_2N3904].join(
      "\n",
    ),
  );
  assert.equal(lib.models.size, 2, "both usable cards survived");
  assert.equal(lib.refused.size, 2, "and both refusals are remembered under their own names");
  assert.equal(lib.problems.length, 2);
});

test("a statement that is neither a card nor a subcircuit is recorded, not dropped", () => {
  const lib = libraryOf(
    ["A title line from a deck", ".LIB nom.lib", CARD_1N4148, ".END"].join("\n"),
  );
  assert.equal(lib.models.size, 1);
  assert.deepEqual(
    lib.ignored.map((s) => s.text),
    ["A title line from a deck", ".LIB nom.lib", ".END"],
  );
});

test("case does not matter: `.model`, `.MODEL`, `npn` and `NPN` are one card", () => {
  const { model } = modelNamed(".model q1 npn(is=1f bf=200)", "Q1");
  assert.equal(model.kind, "bjt");
  assert.equal((model as ImportedBjt).type, "npn");
  assert.equal((model as ImportedBjt).params.bf, 200);
});

test("`.END` is the end of the FILE and never closes a .SUBCKT", () => {
  // A truncated vendor download — one whose `.ENDS` is past the byte the transfer stopped at — used to
  // be silently DEFINED from whatever body happened to precede the `.END`, at full confidence. That is
  // the same "a subcircuit whose extent is a guess is a different circuit" the mismatched-terminator
  // path already refuses by name, so it must arrive as that refusal and not as a definition.
  const truncated = readSpiceLibrary(".SUBCKT HALF 1 2\nR1 1 mid 1k\nR2 mid 2 1k\n.END\n", {
    source: "truncated.lib",
    origin: VENDOR,
  });
  assert.equal(truncated.subcircuits.size, 0, "an unterminated .SUBCKT must not be defined");
  const problem = truncated.problems.find((p) => p.name === "HALF");
  assert.ok(problem, `no refusal for HALF: ${JSON.stringify(truncated.problems)}`);
  assert.ok(problem!.reason.includes("never closed by a .ENDS"), problem!.reason);
  assert.equal(
    resolveSpiceModel(truncated, "HALF").kind,
    "refused",
    "and the name answers with it",
  );

  // MUST-FAIL CONTROL: the same file with its `.ENDS` present defines the subcircuit, so the refusal
  // above is about the missing terminator and not about `.END` appearing at all.
  const whole = readSpiceLibrary(".SUBCKT HALF 1 2\nR1 1 mid 1k\nR2 mid 2 1k\n.ENDS\n.END\n", {
    source: "whole.lib",
    origin: VENDOR,
  });
  assert.equal(whole.subcircuits.size, 1);
  assert.deepEqual(whole.problems, []);
});

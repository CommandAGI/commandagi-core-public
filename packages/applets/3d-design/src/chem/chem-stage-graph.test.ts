// A MOLECULE'S REAL STRUCTURE, and the graph built out of it.
//
// Every claim here is asserted against something that is not this code: a molecule's connectivity (a
// published structural fact), `perceive()`'s own atom types read back off a BUILT solver, the compiled
// plan, and the stage runtime's own coupling resolver. Each central claim is paired with a MUST-FAIL
// CONTROL — a second input, or a second graph, that must come out DIFFERENTLY — because "benzene is one
// rigid unit" is worth nothing if the code would say that about aspirin too.
//
// NOTHING HERE ASSERTS AN ENERGY OR A GEOMETRY. A graph compile runs no solver, so this module has no
// energies to check; the one thing read off a solver (atom types) is read off `MolecularSolver` after it
// has actually built the molecule, never off a table this test hopes matches.

import { test } from "node:test";
import assert from "node:assert/strict";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import type {
  DynamicsSpec,
  MoleculeFeature,
  MoleculeRepresentation,
  ThreeDDocument,
} from "@commandagi/3d-core/types";
import {
  commonChain,
  stage,
  stageGraph,
  stagePlan,
  type BundleMember,
  type StagePlan,
} from "@commandagi/document/stage";
import { defaultStageGraph, documentStageCtx } from "@commandagi/3d-core/stage-graph";
import { BENZENE } from "./benzene.fixture";
import {
  bondClassification,
  elementSymbol,
  moleculeTopology,
  type BondFacts,
  type ChemPopulation,
} from "./topology";
import {
  CHEM_STRUCTURE_READERS,
  chemStageCtx,
  chemStageGraph,
  moleculeFeatures,
  readStructureText,
} from "./chem-stage-graph";
import { smilesToMoleculeFeature } from "./smiles";
import { chemCapabilities } from "./coverage";
import type { OpGraph } from "@commandagi/document/graph";

import { literals } from "@commandagi/document/graph";
import { wiresInto } from "@commandagi/document/graph";
// ── Fixtures: the connectivity of the molecules the chemistry studio ships as starters ───────────────
//
// Connectivity ONLY. Every fixture below except benzene carries ZERO coordinates, because nothing in this
// file reads one: a decomposition is a property of the bond table, and giving these plausible-looking
// geometries would invite a later test to measure something off numbers nobody computed. Benzene is the
// exception and it is the real thing — `sim/condensed-phase.ts`'s D6h template, with its measured bond
// lengths cited there — because one test does build a solver and a solver needs a geometry.

/** A molecule feature from bare connectivity. Positions are ZERO and are not coordinates of anything. */
function connectivity(
  id: string,
  name: string,
  elements: number[],
  bonds: number[],
  bondOrders: number[],
  extra: Partial<MoleculeFeature> = {},
): MoleculeFeature {
  return {
    id,
    name,
    type: "molecule",
    positions: new Array(elements.length * 3).fill(0),
    elements,
    bonds,
    bondOrders,
    source: { format: "connectivity", title: name, atomCount: elements.length },
    ...extra,
  };
}

/** Attach `count` hydrogens to `parent`, appending to the arrays in place. Returns the next free index. */
function hydrogens(
  elements: number[],
  bonds: number[],
  orders: number[],
  parent: number,
  count: number,
): void {
  for (let h = 0; h < count; h++) {
    bonds.push(parent, elements.length);
    orders.push(1);
    elements.push(1);
  }
}

/** BENZENE, `c1ccccc1` — the real D6h template, geometry and aromatic bond orders included. */
const benzene: MoleculeFeature = connectivity(
  "feat_benzene",
  "Benzene",
  [...BENZENE.elements],
  [...BENZENE.bonds],
  [...BENZENE.bondOrders],
  { positions: [...BENZENE.positions] },
);

/** PYRROLE, `N1C=CC=C1` — one five-membered aromatic ring, N-H, four C-H. */
const pyrrole: MoleculeFeature = (() => {
  const elements = [7, 6, 6, 6, 6];
  const bonds = [0, 1, 1, 2, 2, 3, 3, 4, 4, 0];
  const orders = [1, 2, 1, 2, 1];
  hydrogens(elements, bonds, orders, 0, 1);
  for (const c of [1, 2, 3, 4]) hydrogens(elements, bonds, orders, c, 1);
  return connectivity("feat_pyrrole", "Pyrrole", elements, bonds, orders);
})();

/**
 * ASPIRIN, `CC(=O)OC1=CC=CC=C1C(=O)O`.
 *   0 methyl C · 1 ester carbonyl C · 2 its O · 3 ester O · 4-9 the aromatic ring · 10 carboxyl C ·
 *   11 its O · 12 the hydroxyl O.
 */
const aspirin: MoleculeFeature = (() => {
  const elements = [6, 6, 8, 8, 6, 6, 6, 6, 6, 6, 6, 8, 8];
  const bonds = [0, 1, 1, 2, 1, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 4, 9, 10, 10, 11, 10, 12];
  const orders = [1, 2, 1, 1, 4, 4, 4, 4, 4, 4, 1, 2, 1];
  hydrogens(elements, bonds, orders, 0, 3);
  for (const c of [5, 6, 7, 8]) hydrogens(elements, bonds, orders, c, 1);
  hydrogens(elements, bonds, orders, 12, 1);
  return connectivity("feat_aspirin", "Aspirin", elements, bonds, orders);
})();

/**
 * CAFFEINE, `CN1C=NC2=C1C(=O)N(C)C(=O)N2C` — a fused imidazole/pyrimidinone bicycle with three N-methyls.
 * Indices follow the SMILES exactly: 0 methyl · 1 N · 2 C · 3 N · 4,5 the fusion carbons · 6 C=O ·
 * 7 O · 8 N · 9 methyl · 10 C=O · 11 O · 12 N · 13 methyl.
 */
const caffeine: MoleculeFeature = (() => {
  const elements = [6, 7, 6, 7, 6, 6, 6, 8, 7, 6, 6, 8, 7, 6];
  const bonds = [
    0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 1, 5, 6, 6, 7, 6, 8, 8, 9, 8, 10, 10, 11, 10, 12, 12, 4, 12,
    13,
  ];
  const orders = [1, 1, 2, 1, 2, 1, 1, 2, 1, 1, 1, 2, 1, 1, 1];
  hydrogens(elements, bonds, orders, 0, 3);
  hydrogens(elements, bonds, orders, 2, 1);
  hydrogens(elements, bonds, orders, 9, 3);
  hydrogens(elements, bonds, orders, 13, 3);
  return connectivity("feat_caffeine", "Caffeine", elements, bonds, orders);
})();

/** BUTANE, `CCCC` — the paired control's rotatable arm: one genuinely free central C–C. */
const butane: MoleculeFeature = (() => {
  const elements = [6, 6, 6, 6];
  const bonds = [0, 1, 1, 2, 2, 3];
  const orders = [1, 1, 1];
  hydrogens(elements, bonds, orders, 0, 3);
  hydrogens(elements, bonds, orders, 1, 2);
  hydrogens(elements, bonds, orders, 2, 2);
  hydrogens(elements, bonds, orders, 3, 3);
  return connectivity("feat_butane", "Butane", elements, bonds, orders);
})();

/** N-METHYLACETAMIDE, `CC(=O)NC` — the paired control's rigid arm: the same shape, an amide in the middle. */
const nMethylacetamide: MoleculeFeature = (() => {
  const elements = [6, 6, 8, 7, 6];
  const bonds = [0, 1, 1, 2, 1, 3, 3, 4];
  const orders = [1, 2, 1, 1];
  hydrogens(elements, bonds, orders, 0, 3);
  hydrogens(elements, bonds, orders, 3, 1);
  hydrogens(elements, bonds, orders, 4, 3);
  return connectivity("feat_nma", "N-methylacetamide", elements, bonds, orders);
})();

/** A DISCONNECTED pair — sodium acetate, `CC(=O)[O-].[Na+]`. Two components, no bond between them. */
const sodiumAcetate: MoleculeFeature = (() => {
  const elements = [6, 6, 8, 8, 11];
  const bonds = [0, 1, 1, 2, 1, 3];
  const orders = [1, 2, 1];
  hydrogens(elements, bonds, orders, 0, 3);
  return connectivity("feat_naoac", "Sodium acetate", elements, bonds, orders);
})();

const STARTERS = [benzene, pyrrole, aspirin, caffeine];

// ── The document the chemistry studio builds ────────────────────────────────────────────────────────

/** The same document `deployments/platform/cloudflare/web-app-worker/…/chemistry/lib/molecule.ts` builds for a trial. */
function chemDoc(
  feature: MoleculeFeature,
  opts: { temperature?: number; live?: boolean; representation?: MoleculeRepresentation } = {},
): ThreeDDocument {
  const molecule: MoleculeFeature = { ...feature, representation: opts.representation };
  const doc = addFeature(newDocument(feature.name ?? "molecule"), molecule);
  const live = opts.live !== false;
  const dynamics: DynamicsSpec = {
    backend: "client",
    live,
    activation: { molecular: live ? "always" : "simulation" },
    timestep: 1 / 120,
    bindings: [
      {
        feature: molecule.id,
        solver: "molecular",
        params: {
          temperature: opts.temperature ?? 300,
          dtFs: 1,
          substeps: 20,
          tauFs: 100,
          cutoff: 10,
          seed: 1,
        },
      },
    ],
  };
  return { ...doc, dynamics };
}

const planFor = (doc: ThreeDDocument, population?: "whole" | "component" | "fragment"): StagePlan =>
  stagePlan(chemStageGraph(doc, population ? { population } : {}), chemStageCtx(doc));

const stageOf = (plan: StagePlan, id: string) => plan.stages.find((s) => s.id === id);
const tapOf = (plan: StagePlan, id: string) => plan.outputs.find((o) => o.id === id);

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// 1. The decomposition
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("the molecule stops being one lump — and the graph it replaces really did carry one member", () => {
  const doc = chemDoc(aspirin);

  // The control: what a molecule document compiled to before this builder existed.
  const before = stagePlan(defaultStageGraph(doc), documentStageCtx(doc));
  const beforeTap = before.outputs[0]!;
  assert.equal(
    beforeTap.members.length,
    1,
    "the default graph carried the whole molecule as ONE member",
  );
  assert.equal(
    beforeTap.members[0]!.representation.level,
    "part",
    "…described at the generic CAD lift's PART rung, in a molecule — `../model/stage-graph.ts`'s " +
      "`featureReader` names every lifted feature this way regardless of domain, which is exactly " +
      "why this test exists: it is the rung `chemStageGraph` replaces with real molecular structure",
  );

  const after = tapOf(planFor(doc, "fragment"), "out_render")!;
  assert.equal(after.members.length, 4, "aspirin is four rigid units");
  assert.ok(
    after.members.every((m) => m.representation.level === "molecular"),
    "…every one of them at the molecular rung",
  );
});

test("benzene is one component, one rigid unit and one aromatic ring — and that IS its structure", () => {
  const t = moleculeTopology(benzene);
  assert.equal(t.formula, "C6H6");
  assert.equal(t.components.length, 1);
  assert.equal(t.fragments.length, 1, "no rotatable bond can be cut out of a ring");
  assert.equal(t.bondFacts.filter((b) => b.rotatable).length, 0);
  assert.equal(t.ringSystems.length, 1);
  assert.equal(t.ringSystems[0]!.aromatic, true);
  assert.equal(t.ringSystems[0]!.atoms.length, 6);

  // MUST-FAIL CONTROL. "One rigid unit" has to be a fact about benzene, not about this code path.
  const a = moleculeTopology(aspirin);
  assert.equal(a.fragments.length, 4, "aspirin must NOT come out as one rigid unit");
  assert.equal(a.bondFacts.filter((b) => b.rotatable).length, 3);
});

test("aspirin's three rotatable bonds are exactly the three, and every exclusion names its clause", () => {
  const facts = bondClassification(aspirin);
  const at = (a: number, b: number): BondFacts =>
    facts.find((f) => f.a === Math.min(a, b) && f.b === Math.max(a, b))!;

  assert.deepEqual(
    facts.filter((f) => f.rotatable).map((f) => [f.a, f.b]),
    [
      [1, 3], // ester carbonyl C — ester O
      [3, 4], // ester O — aryl C
      [9, 10], // aryl C — carboxyl C
    ],
  );

  // Each excluded bond, and WHICH clause excluded it. A single boolean would have made all four the
  // same fact; they are four different facts with four different fixes.
  assert.equal(at(0, 1).terminal, true, "the methyl carbon has one heavy neighbour");
  assert.equal(at(0, 1).rotatable, false);
  assert.equal(at(1, 2).order, 2, "the carbonyl is a double bond");
  assert.equal(at(4, 5).inRing, true, "a ring bond is not a bridge");
  assert.equal(at(10, 12).terminal, true, "the hydroxyl oxygen has one heavy neighbour");
  // …and the ring bond's exclusion is NOT the order clause, which would have been the lazy reading:
  // these bonds arrive aromatic here, but a PDB import would deliver them as implicit singles.
  assert.equal(at(4, 5).rotatable, false);
});

test("the amide C–N is the ONLY thing separating N-methylacetamide from butane", () => {
  const b = bondClassification(butane).find((f) => f.a === 1 && f.b === 2)!;
  const n = bondClassification(nMethylacetamide).find((f) => f.a === 1 && f.b === 3)!;

  // Three of the four clauses agree exactly. The fourth is the whole difference.
  assert.equal(b.order, n.order);
  assert.equal(b.inRing, n.inRing);
  assert.equal(b.terminal, n.terminal);
  assert.equal(b.amide, false);
  assert.equal(n.amide, true, "perceive() types the nitrogen next to a carbonyl as an amide N");
  assert.equal(b.rotatable, true);
  assert.equal(n.rotatable, false);

  assert.equal(moleculeTopology(butane).fragments.length, 2);
  assert.equal(moleculeTopology(nMethylacetamide).fragments.length, 1);

  // MUST-FAIL CONTROL — the same cut with clause 4 dropped. If the amide exclusion were not doing the
  // work, this arm would agree with the real one, and the test above would be measuring nothing.
  const controlPieces = piecesAfterCutting(
    nMethylacetamide,
    bondClassification(nMethylacetamide).filter((f) => f.order === 1 && !f.inRing && !f.terminal),
  );
  assert.equal(
    controlPieces,
    2,
    "without the amide clause the peptide bond would be cut and NMA would split",
  );
});

/** How many connected pieces a molecule falls into when the given bonds are removed. The control arm. */
function piecesAfterCutting(feature: MoleculeFeature, cut: BondFacts[]): number {
  const n = feature.elements.length;
  const removed = new Set(cut.map((f) => `${f.a}:${f.b}`));
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r]!;
    return r;
  };
  for (let e = 0; e + 1 < feature.bonds.length; e += 2) {
    const a = Math.min(feature.bonds[e]!, feature.bonds[e + 1]!);
    const b = Math.max(feature.bonds[e]!, feature.bonds[e + 1]!);
    if (removed.has(`${a}:${b}`)) continue;
    parent[find(a)] = find(b);
  }
  return new Set(Array.from({ length: n }, (_, i) => find(i))).size;
}

test("every rung is a PARTITION, and the fine rung refines the coarse one", () => {
  for (const feature of [...STARTERS, sodiumAcetate]) {
    const t = moleculeTopology(feature);
    const cover = (parts: { atoms: number[] }[]): number[] =>
      parts.flatMap((p) => p.atoms).sort((x, y) => x - y);
    const all = Array.from({ length: t.atoms }, (_, i) => i);

    assert.deepEqual(
      cover(t.components),
      all,
      `${t.name}: components must cover every atom exactly once`,
    );
    assert.deepEqual(
      cover(t.fragments),
      all,
      `${t.name}: rigid units must cover every atom exactly once`,
    );

    // Refinement: every rigid unit lies wholly inside one component, and says which.
    const byId = new Map(t.components.map((c) => [`${t.feature}/${c.key}`, new Set(c.atoms)]));
    for (const f of t.fragments) {
      const inside = byId.get(f.parent);
      assert.ok(inside, `${t.name}: ${f.key} names a parent component that does not exist`);
      assert.ok(
        f.atoms.every((i) => inside.has(i)),
        `${t.name}: ${f.key} straddles two components`,
      );
    }
    assert.ok(t.fragments.length >= t.components.length);
  }
});

test("a disconnected structure is genuinely two components; a connected one is genuinely not", () => {
  const salt = moleculeTopology(sodiumAcetate);
  assert.equal(salt.components.length, 2, "no bond joins the sodium to the acetate");
  assert.deepEqual(salt.components.map((c) => c.formula).sort(), ["C2H3O2", "Na"]);
  // MUST-FAIL CONTROL — caffeine has the same number of heavy atoms in two RINGS, and is one component.
  assert.equal(moleculeTopology(caffeine).components.length, 1);
});

test("caffeine's fused bicycle is ONE aromatic ring system, not two rings drawn near each other", () => {
  const t = moleculeTopology(caffeine);
  assert.equal(t.formula, "C8H10N4O2");
  assert.equal(t.ringSystems.length, 1, "the two rings share a bond, so they are one fused system");
  assert.equal(t.ringSystems[0]!.aromatic, true);
  assert.equal(t.ringSystems[0]!.atoms.length, 9);
  assert.equal(t.fragments.length, 1, "three methyls are terminal; nothing else can rotate");
  // MUST-FAIL CONTROL: an acyclic molecule has no ring system at all.
  assert.equal(moleculeTopology(butane).ringSystems.length, 0);
});

test("the MD stage governs `molecular` and the density stage governs `quantum` — neither is mixed", () => {
  const plan = planFor(
    chemDoc(aspirin, { representation: { bonds: "ball-stick", electron: "cloud" } }),
    "fragment",
  );
  assert.deepEqual(plan.errors, {}, "every stage must be satisfiable by the descriptions it names");

  const md = stageOf(plan, "solver_md")!;
  const density = stageOf(plan, "solver_density")!;
  assert.equal(md.level, "molecular");
  assert.equal(density.level, "quantum");
  assert.equal(md.members.length, 4);
  assert.equal(density.members.length, 4);
  assert.ok(md.members.every((m) => m.representation.kind === "atoms"));
  assert.ok(density.members.every((m) => m.representation.kind === "volume"));

  // The plan's execution order records the physics: the nuclei move, THEN the density is built at them.
  assert.ok(
    plan.stages.findIndex((s) => s.id === "solver_md") <
      plan.stages.findIndex((s) => s.id === "solver_density"),
  );
});

test("the view layers are resolution-gated clusters: turning one off removes the stages that produce it", () => {
  const withCloud = planFor(
    chemDoc(benzene, { representation: { bonds: "ball-stick", electron: "cloud" } }),
  );
  const withoutCloud = planFor(
    chemDoc(benzene, { representation: { bonds: "ball-stick", electron: "none" } }),
  );

  assert.ok(stageOf(withCloud, "solver_density"), "the cloud is on, so the density stage exists");
  assert.ok(tapOf(withCloud, "out_density"));
  // MUST-FAIL CONTROL — the same document with one toggle moved. If the density stage were present either
  // way, the assertion above would be about nothing.
  assert.equal(stageOf(withoutCloud, "solver_density"), undefined);
  assert.equal(tapOf(withoutCloud, "out_density"), undefined);
  assert.equal(
    withoutCloud.couplings.length,
    0,
    "no density stage, so nothing to exchange nuclear positions with",
  );

  // …and the plan SAYS WHY, rather than leaving the absence to be guessed at.
  const decision = withoutCloud.routing.find((r) => r.node === "router_chem")!;
  assert.ok(decision.off.includes("solver_density"));
  assert.ok(decision.cases.some((c) => c.label === "Electron density" && !c.matched));
});

test("each of the three view layers gates its own cluster, and only its own", () => {
  const taps = (r: MoleculeRepresentation): string[] =>
    planFor(chemDoc(benzene, { representation: r }))
      .outputs.map((o) => o.id)
      .sort();

  assert.deepEqual(taps({ bonds: "ball-stick" }), ["out_render"]);
  // Spacefill is a different rung of the SAME axis, so it leaves through the same tap — the chooser
  // decided which description travels, and the tap says which one it was. (See the kind assertions below:
  // one tap with two possible descriptions is a stronger statement than two taps, not a weaker one.)
  assert.deepEqual(taps({ bonds: "spacefill" }), ["out_render"]);
  assert.deepEqual(taps({ bonds: "none", electron: "cloud" }), ["out_density"]);
  assert.deepEqual(taps({ bonds: "ball-stick", nucleus: "nuclei" }), ["out_nuclei", "out_render"]);
  assert.deepEqual(
    taps({ bonds: "ball-stick", electron: "cloud", nucleus: "nuclei" }),
    ["out_density", "out_nuclei", "out_render"],
    "the three layers COMPOSE — they are not alternatives",
  );

  // Each tap really is a different DESCRIPTION of the same member, which is the claim "resolution ladder"
  // makes and which a count of taps would not check.
  const all = planFor(
    chemDoc(benzene, {
      representation: { bonds: "spacefill", electron: "cloud", nucleus: "nuclei" },
    }),
  );
  assert.equal(tapOf(all, "out_render")!.members[0]!.representation.kind, "brep");
  assert.equal(tapOf(all, "out_nuclei")!.members[0]!.representation.kind, "particles");
  assert.equal(tapOf(all, "out_density")!.members[0]!.representation.kind, "volume");
  assert.equal(tapOf(all, "out_render")!.members[0]!.id, tapOf(all, "out_density")!.members[0]!.id);
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// 3b. The render mode is a CHOICE the graph makes, not a branch the builder took
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("the render-mode parameter picks which render node engages, and the tap carries what it picked", () => {
  const stick = planFor(chemDoc(benzene, { representation: { bonds: "ball-stick" } }));
  const fill = planFor(chemDoc(benzene, { representation: { bonds: "spacefill" } }));

  // What leaves the document is a DIFFERENT DESCRIPTION of the same member under the two modes…
  assert.equal(tapOf(stick, "out_render")!.members[0]!.representation.kind, "atoms");
  // A van der Waals envelope is the union of one exact sphere per atom, so the description is a `brep`.
  // A tessellation of it is what a renderer makes, at a fineness it picks per frame; the document does not
  // describe the molecule as the approximation somebody drew of it.
  assert.equal(tapOf(fill, "out_render")!.members[0]!.representation.kind, "brep");
  assert.equal(
    tapOf(stick, "out_render")!.members[0]!.id,
    tapOf(fill, "out_render")!.members[0]!.id,
  );

  // …because the chooser was TOLD which case to take, and it says so.
  const pickedIn = (p: StagePlan) => p.routing.find((r) => r.node === "choose_render")!;
  assert.equal(pickedIn(stick).picked, "skeleton");
  assert.equal(pickedIn(fill).picked, "envelope");

  // MUST-FAIL CONTROL — the branch it did NOT take is switched off, not merely unused. A chooser that
  // only forwarded a value would leave the other description compiled, and "one render node engages"
  // would be a claim about nothing.
  assert.ok(
    pickedIn(stick).off.includes("res_envelope"),
    "spacefill's node is gated when sticks win",
  );
  assert.ok(
    pickedIn(fill).off.includes("res_skeleton"),
    "the skeleton's node is gated when spacefill wins",
  );
  assert.ok(!pickedIn(stick).off.includes("res_skeleton"));
  assert.ok(!pickedIn(fill).off.includes("res_envelope"));

  // `wire` is the SAME rung as `ball-stick` — a line width, not a description — and the graph says so by
  // taking the same case. If it did not, "the bonds axis has two branches" would be wrong.
  const wire = planFor(chemDoc(benzene, { representation: { bonds: "wire" } }));
  assert.equal(pickedIn(wire).picked, "skeleton");
  assert.equal(tapOf(wire, "out_render")!.members[0]!.representation.kind, "atoms");
});

test("hiding the bond layer is the ROUTER's decision, and it is a different decision from the chooser's", () => {
  const hidden = planFor(
    chemDoc(benzene, { representation: { bonds: "none", electron: "cloud" } }),
  );

  // The layer is not drawn…
  assert.equal(tapOf(hidden, "out_render"), undefined);
  const router = hidden.routing.find((r) => r.node === "router_chem")!;
  assert.ok(router.off.includes("out_render"));
  assert.ok(router.cases.some((c) => c.label === "Bond layer" && !c.matched));

  // …and the router did it by switching the TAP off, never by reaching into the chooser's alternatives.
  // Gating is not selection: one decision may not be expressible as the other, or a reader can no longer
  // tell a muted layer from a description that lost a choice.
  assert.ok(!router.off.includes("res_skeleton"));
  assert.ok(!router.off.includes("res_envelope"));
  assert.ok(!router.off.includes("choose_render"));

  // MUST-FAIL CONTROL — the same document with the mode moved off `none` draws it.
  const shown = planFor(
    chemDoc(benzene, { representation: { bonds: "ball-stick", electron: "cloud" } }),
  );
  assert.ok(tapOf(shown, "out_render"));
});

test("switching molecular dynamics off removes the stage, and leaves the scene intact", () => {
  const live = planFor(chemDoc(benzene, { live: true }));
  const still = planFor(chemDoc(benzene, { live: false, representation: { bonds: "ball-stick" } }));
  assert.ok(stageOf(live, "solver_md"));
  assert.ok(
    stageOf(still, "solver_md"),
    "`simulation` activation is not `off` — the stage still engages",
  );

  const doc = chemDoc(benzene);
  const off: ThreeDDocument = {
    ...doc,
    dynamics: { ...doc.dynamics!, activation: { molecular: "off" } },
  };
  const plan = stagePlan(chemStageGraph(off), chemStageCtx(off));
  assert.equal(stageOf(plan, "solver_md"), undefined);
  // A muted stage is a BYPASS, never a break in the chain: the molecule still reaches the viewport.
  assert.equal(tapOf(plan, "out_render")!.members.length, 1);
});

test("the population rung changes which OBJECTS exist, not how they are described", () => {
  const doc = chemDoc(aspirin, { representation: { bonds: "ball-stick" } });
  const members = (p: "whole" | "component" | "fragment"): string[] =>
    tapOf(planFor(doc, p), "out_render")!.members.map((m) => m.id);

  assert.deepEqual(members("whole"), ["feat_aspirin"]);
  assert.deepEqual(members("component"), ["feat_aspirin/component_0"]);
  assert.deepEqual(members("fragment"), [
    "feat_aspirin/component_0/fragment_0",
    "feat_aspirin/component_0/fragment_1",
    "feat_aspirin/component_0/fragment_2",
    "feat_aspirin/component_0/fragment_3",
  ]);

  // Every rung describes the same thing the same way — the population changed, the representation did not.
  for (const p of ["whole", "component", "fragment"] as const) {
    const tap = tapOf(planFor(doc, p), "out_render")!;
    assert.ok(
      tap.members.every(
        (m) => m.representation.level === "molecular" && m.representation.kind === "atoms",
      ),
    );
  }
  // …and the total atom count is conserved across the rungs, which is what "partition" means downstream.
  const atoms = (p: "whole" | "component" | "fragment"): number =>
    tapOf(planFor(doc, p), "out_render")!.members.reduce(
      (n, m) => n + (m.representation.cost ?? 0),
      0,
    );
  assert.equal(atoms("whole"), aspirin.elements.length);
  assert.equal(atoms("component"), aspirin.elements.length);
  assert.equal(atoms("fragment"), aspirin.elements.length);
});

test("a rigid unit remembers the component it came out of", () => {
  const doc = chemDoc(sodiumAcetate, { representation: { bonds: "ball-stick" } });
  const plan = planFor(doc, "fragment");
  const ids = tapOf(plan, "out_render")!.members.map((m) => m.id);
  // Two components, and every rigid unit's id names the one it belongs to — provenance in the id itself.
  assert.ok(ids.some((id) => id.startsWith("feat_naoac/component_0/")));
  assert.ok(ids.some((id) => id.startsWith("feat_naoac/component_1/")));
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// 4. The periodic cell — real state, or no stage at all
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("a declared unit cell is the only licence for a condensed-phase stage", () => {
  const withoutCell = planFor(chemDoc(benzene, { representation: { bonds: "ball-stick" } }));
  assert.equal(
    stageOf(withoutCell, "solver_condensed"),
    undefined,
    "a SMILES document declares no cell",
  );

  const crystal: MoleculeFeature = { ...benzene, cell: [7.46, 9.67, 6.81, 90, 90, 90] };
  const withCell = planFor(chemDoc(crystal, { representation: { bonds: "ball-stick" } }));
  const condensed = stageOf(withCell, "solver_condensed")!;
  assert.ok(condensed, "a cell in the document is what makes a bulk phase a thing that exists");
  // One lattice shell: the 26 neighbours of the origin cell, and the origin cell is NOT regenerated.
  assert.equal(condensed.members.length, 26);
  assert.equal(
    condensed.level,
    "molecular",
    "the images are the same rung as what they are images of",
  );
  assert.ok(condensed.members.every((m) => m.id.startsWith("cell:image_")));
  // The images are a SEPARATE population: the MD stage does not integrate them.
  assert.equal(stageOf(withCell, "solver_md")!.members.length, 1);
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// 5. Honesty
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("every solver stage carries what it is claiming, and cites where that was measured", () => {
  const plan = planFor(
    chemDoc(
      { ...benzene, cell: [7.46, 9.67, 6.81, 90, 90, 90] },
      {
        representation: { bonds: "ball-stick", electron: "cloud", nucleus: "nuclei" },
      },
    ),
  );
  assert.ok(plan.stages.length >= 3);
  for (const s of plan.stages) {
    const params = s.params as Record<string, unknown> | undefined;
    assert.ok(params, `${s.id} carries no params, so its claim travels nowhere`);
    assert.equal(typeof params!.capability, "string", `${s.id} names no capability`);
    assert.ok(
      /FORCEFIELD\.md|electron-density\.ts/.test(String(params!.source)),
      `${s.id} cites "${params!.source}", which is not a document that measured anything`,
    );
  }
});

test("no stage reports an energy, because a graph compile evaluates no force field", () => {
  const plan = planFor(
    chemDoc(aspirin, { representation: { bonds: "ball-stick", electron: "cloud" } }),
  );
  const forbidden = /^(energy|enthalpy|barrier|charge|dipole|logp|pka|deltaG|deltaH)$/i;
  for (const s of plan.stages) {
    for (const key of Object.keys(s.params ?? {})) {
      assert.ok(!forbidden.test(key), `${s.id} reports "${key}" — nothing computed it`);
    }
    for (const m of s.members) {
      for (const key of Object.keys(m.quantities ?? {})) {
        assert.ok(!forbidden.test(key), `${s.id}/${m.id} reports "${key}" — nothing computed it`);
      }
    }
  }
});

test("the one quantitative thing the graph computes is equipartition, and it is exact", () => {
  const T = 450;
  const plan = planFor(
    chemDoc(benzene, { temperature: T, representation: { bonds: "ball-stick" } }),
    "whole",
  );
  const member = stageOf(plan, "solver_md")!.members[0]!;
  const q = member.quantities!;
  const kB = 0.0019872041; // sim/molecular.ts's own KB_KCAL, in kcal/mol/K
  assert.equal(q.atoms, 12);
  assert.ok(Math.abs(q.thermalEnergy! - kB * T) < 1e-12);
  assert.ok(Math.abs(q.equipartitionKinetic! - 1.5 * 12 * kB * T) < 1e-12);
  // MUST-FAIL CONTROL — the number really does follow the document's temperature.
  const cold = planFor(
    chemDoc(benzene, { temperature: 10, representation: { bonds: "ball-stick" } }),
    "whole",
  );
  assert.ok(stageOf(cold, "solver_md")!.members[0]!.quantities!.thermalEnergy! < q.thermalEnergy!);
});

test("what the force field cannot do is recorded as unearned, with the size of the hole", () => {
  const byId = new Map(chemCapabilities().map((c) => [c.id, c]));
  assert.equal(byId.get("electrostatics")!.level, "unearned");
  assert.equal(byId.get("polar-condensed-phase")!.level, "unearned");
  assert.equal(byId.get("macromolecular-dynamics")!.level, "unearned");
  // Every unearned row quotes a NUMBER for how big the gap is — "we do not model this" with no magnitude
  // is a sentence a reader cannot act on.
  for (const cap of chemCapabilities()) {
    if (cap.level !== "unearned") continue;
    assert.ok(/\d/.test(cap.evidence), `${cap.id} says it is unearned without saying by how much`);
  }
  // And no row cites a document that is not in this repository.
  for (const cap of chemCapabilities()) {
    assert.ok(
      /FORCEFIELD\.md|electron-density\.ts/.test(cap.source),
      `${cap.id} cites "${cap.source}"`,
    );
  }
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// 6. It compiles, for every starter, at every rung, under every view
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("every starter compiles cleanly at every population rung and every view combination", () => {
  const views: MoleculeRepresentation[] = [
    { bonds: "ball-stick" },
    { bonds: "spacefill", electron: "cloud" },
    { bonds: "none", electron: "cloud", nucleus: "nuclei" },
    { bonds: "wire", nucleus: "nuclei" },
  ];
  for (const feature of [...STARTERS, sodiumAcetate, butane, nMethylacetamide]) {
    for (const population of ["whole", "component", "fragment"] as const) {
      for (const representation of views) {
        const doc = chemDoc(feature, { representation });
        const plan = planFor(doc, population);
        assert.deepEqual(
          plan.errors,
          {},
          `${feature.name} · ${population} · ${representation.bonds}`,
        );
        assert.ok(plan.outputs.length > 0, `${feature.name}: nothing reaches an output`);
        for (const s of plan.stages) {
          assert.notEqual(s.level, "mixed", `${feature.name}: stage ${s.id} spans two rungs`);
        }
      }
    }
  }
});

test("a document with no molecule in it is refused, not lumped", () => {
  const empty = newDocument("nothing");
  assert.equal(moleculeFeatures(empty).length, 0);
  assert.throws(() => chemStageGraph(empty), /no molecule feature/);
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// 7. The parse is IN the graph
//
// Everything below goes through the REAL SMILES reader — `./smiles.ts`, the one the studio renders from —
// on the four structures the chemistry studio ships as starters. Nothing here uses the hand-written
// connectivity fixtures above: the whole claim is that a string becomes a structure during evaluation, and
// a fixture would have let this file assert that while the parser did something else entirely.
// ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The four starter SMILES, exactly as `ChemistryStudio.tsx` offers them. */
const STARTER_SMILES: Array<[name: string, smiles: string]> = [
  ["Benzene", "c1ccccc1"],
  ["Pyrrole", "N1C=CC=C1"],
  ["Aspirin", "CC(=O)OC1=CC=CC=C1C(=O)O"],
  ["Caffeine", "CN1C=NC2=C1C(=O)N(C)C(=O)N2C"],
];

/** The document the studio builds for a trial whose coordinates ARE the SMILES projection. */
function smilesDoc(
  smiles: string,
  opts: { name?: string; representation?: MoleculeRepresentation } = {},
): ThreeDDocument {
  const parsed = smilesToMoleculeFeature(smiles);
  return chemDoc(
    { ...parsed, id: "feat_trial", name: opts.name ?? "Trial" },
    {
      representation: opts.representation ?? { bonds: "ball-stick" },
    },
  );
}

function smilesGraph(smiles: string, doc: ThreeDDocument, population?: ChemPopulation): OpGraph {
  return chemStageGraph(doc, {
    source: { notation: "smiles", text: smiles },
    ...(population ? { population } : {}),
  });
}

function smilesPlan(
  smiles: string,
  opts: Parameters<typeof smilesDoc>[1] = {},
  population?: ChemPopulation,
): StagePlan {
  const doc = smilesDoc(smiles, opts);
  return stagePlan(smilesGraph(smiles, doc, population), chemStageCtx(doc));
}

test("the SMILES is a text param node, and the structure node reads it — the parse is a wire, not a build step", () => {
  const doc = smilesDoc("c1ccccc1");
  const graph = smilesGraph("c1ccccc1", doc);

  // The text is IN the graph, as an ordinary parameter on an ordinary node.
  const text = graph.nodes.code_structure_text!;
  assert.equal(text.type, "expr");
  assert.equal((literals(text) as { constants: { text: string } }).constants.text, "c1ccccc1");

  // …and the node that consumes it reads it off the wire rather than off a constant of its own.
  const parse = graph.nodes.structure_source!;
  assert.equal(parse.type, "structure");
  assert.equal((literals(parse) as { notation: string; from: string }).notation, "smiles");
  assert.equal((literals(parse) as { notation: string; from: string }).from, "structure");
  assert.deepEqual(wiresInto(parse, "signals"), [{ node: "code_structure_text", port: "value" }]);

  // The decomposition rows are NOT authored anywhere — the file path writes them into a `code` node's
  // source as a literal, and this path has no such node at all.
  assert.equal(graph.nodes.code_topology, undefined);
  assert.equal(graph.nodes.group_molecule, undefined);

  const plan = stagePlan(graph, chemStageCtx(doc));
  assert.deepEqual(plan.errors, {});
  assert.equal(tapOf(plan, "out_render")!.members.length, 1, "benzene is one rigid unit");
});

test("EDITING the text param changes the structure downstream — which is what putting the parse in the graph buys", () => {
  const doc = smilesDoc("c1ccccc1");
  const graph = smilesGraph("c1ccccc1", doc);
  const ctx = chemStageCtx(doc);

  const idsOf = (g: OpGraph): string[] =>
    tapOf(stagePlan(g, ctx), "out_render")!.members.map((m) => m.id);
  const atomsOf = (g: OpGraph): number =>
    tapOf(stagePlan(g, ctx), "out_render")!.members.reduce(
      (n, m) => n + (m.representation.cost ?? 0),
      0,
    );

  assert.equal(idsOf(graph).length, 1, "benzene: one rigid unit");
  // C6H6 — twelve. This read `6` while the reader capped every aromatic atom's valence at 3, which left
  // an aromatic carbon's two ring bonds (1.5 each) consuming its whole budget. See `smiles.test.ts`.
  assert.equal(atomsOf(graph), 12, "benzene: six carbons and six hydrogens");

  // ONE param edit — no rebuild, no new document, nothing recomputed in TypeScript.
  const edited: OpGraph = {
    ...graph,
    nodes: {
      ...graph.nodes,
      code_structure_text: {
        ...graph.nodes.code_structure_text!,
        inputs: {
          ...graph.nodes.code_structure_text!.inputs,
          constants: { text: "CC(=O)OC1=CC=CC=C1C(=O)O" },
        },
      },
    },
  };
  assert.equal(
    idsOf(edited).length,
    4,
    "aspirin: four rigid units, cut at its three rotatable bonds",
  );
  assert.equal(atomsOf(edited), 21, "aspirin: C9H8O4");
  // The molecular-dynamics stage governs the new objects too — the whole pipeline moved, not just a label.
  assert.equal(stageOf(stagePlan(edited, ctx), "solver_md")!.members.length, 4);

  // MUST-FAIL CONTROL. The numbers above have to follow the TEXT, so the same edit made to a node that is
  // not the text param must change nothing. (The render-mode node is the other param node in the graph.)
  const unrelated: OpGraph = {
    ...graph,
    nodes: {
      ...graph.nodes,
      code_render_mode: {
        ...graph.nodes.code_render_mode!,
        inputs: { ...graph.nodes.code_render_mode!.inputs, constants: { bonds: "wire" } },
      },
    },
  };
  assert.equal(idsOf(unrelated).length, 1);
  assert.equal(atomsOf(unrelated), 12);
});

test("the typed particle graph rides on the wire: every particle has a type, a state, and a position", () => {
  const smiles = "CC(=O)OC1=CC=CC=C1C(=O)O"; // aspirin — nine element/environment combinations, not one
  const member = tapOf(smilesPlan(smiles, {}, "whole"), "out_render")!.members[0]!;
  const graph = member.representation.particles!;
  assert.ok(graph, "the `atoms` description of a parsed structure carries the population it IS");

  assert.equal(graph.particles.length, 21, "aspirin is twenty-one particles");
  assert.equal(graph.links.length, 21, "…joined by twenty-one bonds");

  for (const p of graph.particles) {
    assert.equal(typeof p.id, "string");
    assert.ok(p.type.length > 0, "a particle with no species is a point");
    assert.equal(p.state.position.length, 3);
    assert.ok(p.state.position.every((c) => Number.isFinite(c)));
  }
  assert.equal(new Set(graph.particles.map((p) => p.id)).size, 21, "every particle is addressable");

  // THE TYPE IS `perceive()`'S OWN — the OPLS-AA atom type the molecular-dynamics solver parameterises
  // itself from, read off the same perception `./topology.ts` classifies bonds with. Asserted against the
  // perception rather than against a list written here, because a list written here is a list this file
  // could keep agreeing with while the solver moved.
  const perception = moleculeTopology(smilesToMoleculeFeature(smiles)).perception;
  assert.deepEqual(
    graph.particles.map((p) => p.type),
    [...perception.type],
  );

  // MUST-FAIL CONTROL for that claim: an atom TYPE is not an element symbol. Aspirin's carbons are typed
  // four different ways by their environment (methyl, carbonyl, aromatic…), and a graph that had put the
  // element in this field would pass every other assertion above.
  const symbols = [...smilesToMoleculeFeature(smiles).elements].map(elementSymbol);
  assert.notDeepEqual(
    graph.particles.map((p) => p.type),
    symbols,
  );
  assert.ok(new Set(graph.particles.map((p) => p.type)).size > new Set(symbols).size);

  // The atomic number rides in the state as a number, so nothing downstream has to parse a symbol back.
  const z = [...new Set(graph.particles.map((p) => p.state.quantities!.z ?? -1))].sort(
    (a, b) => a - b,
  );
  assert.deepEqual(z, [1, 6, 8], "aspirin is H, C and O");

  // A LINK carries the bond ORDER THE DOCUMENT STATES, and no invented name for it. Asserted against the
  // bond table, so nothing here decides what a bond is.
  const stated = [
    ...new Set(bondClassification(smilesToMoleculeFeature(smiles)).map((b) => b.order)),
  ].sort();
  assert.deepEqual([...new Set(graph.links.map((l) => l.weight ?? -1))].sort(), stated);

  // MUST-FAIL CONTROL — a different molecule must produce a different population. "Twenty-one particles"
  // is worth nothing if this code would say that about caffeine too.
  const other = tapOf(smilesPlan("CN1C=NC2=C1C(=O)N(C)C(=O)N2C", {}, "whole"), "out_render")!
    .members[0]!.representation.particles!;
  assert.equal(other.particles.length, 24, "caffeine is C8H10N4O2");
  assert.equal(
    other.links.length,
    25,
    "…and its fused bicycle carries one more bond than it has atoms",
  );
});

test("a part's particles are ITS particles — the bonds cut to make it are not bonds of it", () => {
  const aspirin = "CC(=O)OC1=CC=CC=C1C(=O)O";
  const units = tapOf(smilesPlan(aspirin, {}, "fragment"), "out_render")!.members;
  assert.equal(units.length, 4);

  // The rigid units PARTITION the atoms — that is what the rung means, and it has to survive into the
  // populations riding on the wire, not just into the counts.
  const total = units.reduce((n, m) => n + m.representation.particles!.particles.length, 0);
  assert.equal(total, 21, "every atom is in exactly one rigid unit");
  const ids = units.flatMap((m) => m.representation.particles!.particles.map((p) => p.id));
  assert.equal(new Set(ids).size, 21, "…and no atom is in two of them");

  // Aspirin's three rotatable bonds are the cuts. They join atoms in DIFFERENT units, so no unit may carry
  // them — the bonds inside the parts are the whole molecule's minus exactly those three.
  const whole = tapOf(smilesPlan(aspirin, {}, "whole"), "out_render")!.members[0]!;
  const inside = units.reduce((n, m) => n + m.representation.particles!.links.length, 0);
  assert.equal(
    whole.representation.particles!.links.length - inside,
    3,
    "exactly the three rotatable bonds",
  );

  // MUST-FAIL CONTROL — benzene has no rotatable bond, so cutting at them cuts nothing and the fine rung's
  // population is the coarse rung's. If the subtraction above were counting something else, this would not
  // come out at zero.
  const ring = tapOf(smilesPlan("c1ccccc1", {}, "fragment"), "out_render")!.members;
  assert.equal(ring.length, 1);
  // C6H6: six ring bonds plus six C–H.
  assert.equal(ring[0]!.representation.particles!.links.length, 12);
});

test("only a description that IS a population carries one — a mesh generated from particles does not", () => {
  const all = smilesPlan(
    "c1ccccc1",
    { representation: { bonds: "spacefill", electron: "cloud", nucleus: "nuclei" } },
    "whole",
  );
  // The vdW envelope is generated FROM the particles and the density is sampled AT them; neither is them.
  assert.equal(tapOf(all, "out_render")!.members[0]!.representation.kind, "brep");
  assert.equal(tapOf(all, "out_render")!.members[0]!.representation.particles, undefined);
  assert.equal(tapOf(all, "out_density")!.members[0]!.representation.particles, undefined);
  // The nuclei ARE the population — the same particles, described without reference to the bonds.
  assert.equal(tapOf(all, "out_nuclei")!.members[0]!.representation.kind, "particles");
  assert.equal(
    tapOf(all, "out_nuclei")!.members[0]!.representation.particles!.particles.length,
    12,
  );
});

test("the graph's structure agrees with the studio's picture, for every starter and every rung", () => {
  for (const [name, smiles] of STARTER_SMILES) {
    // What the studio renders: the feature it derived from the same string.
    const feature = smilesToMoleculeFeature(smiles);
    const topology = moleculeTopology(feature);

    for (const population of ["whole", "component", "fragment"] as const) {
      const plan = smilesPlan(smiles, { name }, population);
      assert.deepEqual(plan.errors, {}, `${name} · ${population}`);
      const members = tapOf(plan, "out_render")!.members;
      const expected =
        population === "whole"
          ? 1
          : population === "component"
            ? topology.components.length
            : topology.fragments.length;
      assert.equal(members.length, expected, `${name} · ${population}: object count`);
      // The atoms the graph puts on the wire are the atoms the parser found — a graph describing a
      // different molecule from the picture is the one failure this whole path exists to prevent.
      const atoms = members.reduce((n, m) => n + m.representation.particles!.particles.length, 0);
      assert.equal(atoms, feature.elements.length, `${name} · ${population}: atom count`);
      for (const s of plan.stages)
        assert.notEqual(s.level, "mixed", `${name}: stage ${s.id} spans two rungs`);
    }
  }
});

test("the positions on the wire are labelled a PROJECTION, because that is what they are", () => {
  const member = tapOf(smilesPlan("c1ccccc1", {}, "whole"), "out_render")!.members[0]!;
  // `./smiles.ts` lays the atoms out with a force-directed embedding. It is a picture with the right
  // connectivity, not a conformer and not a minimum, and every description carrying those coordinates says
  // so — so nothing downstream can read them as measured geometry.
  assert.equal(member.representation.source, "smiles-layout");
  assert.equal(member.representation.particles!.particles.length, 12);
});

test("a structure node with no reader for its notation is a named error, never an empty bundle", () => {
  const doc = smilesDoc("c1ccccc1");
  const graph = smilesGraph("c1ccccc1", doc);

  // The SAME graph, compiled without the readers its domain supplies.
  const plan = stagePlan(graph, documentStageCtx(doc));
  assert.match(plan.errors.structure_source ?? "", /no reader for it/);
  // …and nothing downstream quietly carries on with an empty scene.
  assert.equal(tapOf(plan, "out_render")!.members.length, 0);

  // MUST-FAIL CONTROL — with the readers, the same graph compiles clean.
  assert.deepEqual(stagePlan(graph, chemStageCtx(doc)).errors, {});
});

test("a text that did not produce the document's atoms is refused at build time, per notation", () => {
  // A PubChem conformer or a provider-optimised geometry REPLACES the projection, and once it has, the
  // string is no longer what the picture is of. A parse node over it would describe a different molecule.
  const conformer: MoleculeFeature = {
    ...benzene,
    source: { format: "mol", title: "benzene.sdf", atomCount: 12 },
  };
  const doc = chemDoc(conformer);
  assert.throws(
    () => chemStageGraph(doc, { source: { notation: "smiles", text: "c1ccccc1" } }),
    /rather than "smiles-layout"/,
  );

  // The check is PER NOTATION, not a SMILES special case: this document's atoms genuinely are a molfile's,
  // so the molfile notation is the one it accepts and the projection notation is the one it refuses.
  assert.doesNotThrow(() =>
    chemStageGraph(doc, { source: { notation: "molfile", text: BENZENE_MOLFILE } }),
  );
  const projection = chemDoc(smilesToMoleculeFeature("c1ccccc1"));
  assert.throws(
    () => chemStageGraph(projection, { source: { notation: "molfile", text: BENZENE_MOLFILE } }),
    /rather than "mol"/,
  );

  // MUST-FAIL CONTROL — the same document with no `source` builds the file-path graph, which is correct
  // for it: its coordinates ARE the file's.
  const graph = chemStageGraph(doc);
  assert.ok(
    graph.nodes.group_molecule,
    "a structure that came from a file is the document's own feature",
  );
  assert.equal(
    graph.nodes.code_structure_text,
    undefined,
    "…and no parse happened, so no parse node claims one",
  );
});

test("a notation nothing reads is refused at build time, and an identifier is refused BY NAME", () => {
  const doc = chemDoc(smilesToMoleculeFeature("c1ccccc1"));
  assert.throws(
    () =>
      chemStageGraph(doc, {
        source: { notation: "inchikey", text: "UHOVQNZJYSORNB-UHFFFAOYSA-N" },
      }),
    /no reader for that notation/,
  );
  // …and an InChIKey pasted into a notation that DOES have a reader is refused for what it is, rather
  // than parsed. Every character of an InChIKey is a legal SMILES token — B is boron, S is sulfur, `-`
  // is an explicit single bond — so without the recognizer this graph would carry a twenty-five-atom
  // molecule that exists nowhere in chemistry, with a formula and a picture. Not an error: an ANSWER.
  const pasted = stagePlan(smilesGraph("UHOVQNZJYSORNB-UHFFFAOYSA-N", doc), chemStageCtx(doc));
  assert.match(pasted.errors.structure_source ?? "", /InChIKey/);
  assert.match(pasted.errors.structure_source ?? "", /not invertible by design/);
  assert.equal(
    tapOf(pasted, "out_render")!.members.length,
    0,
    "…and nothing carries on with a scene",
  );

  // MUST-FAIL CONTROL — a real SMILES of fourteen carbons is not mistaken for the fourteen-letter block
  // of an InChIKey. The recognizer is strict about the whole 14-10-1 shape, precisely so that refusing a
  // real structure costs more than it can.
  const chain = chemDoc(smilesToMoleculeFeature("CCCCCCCCCCCCCC"));
  assert.deepEqual(stagePlan(smilesGraph("CCCCCCCCCCCCCC", chain), chemStageCtx(chain)).errors, {});
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// 8. The other notations — the same graph, read out of a molfile and an XYZ
//
// A benzene molfile and a benzene XYZ, both carrying the D6h geometry `sim/condensed-phase.ts` cites
// (r(CC) = 1.397 Å, r(CH) = 1.084 Å; Tamagawa, Iijima & Kimura 1976). The whole point of the cross-check
// is that ONE MOLECULE written three ways compiles to one structure, so nothing below is asserted
// against what a reader emits — it is asserted against benzene.
// ────────────────────────────────────────────────────────────────────────────────────────────────────

/** BENZENE as an MDL V2000 molfile: twelve explicit atoms, aromatic (type 4) ring bonds. */
const BENZENE_MOLFILE = benzeneMolfile();
/** BENZENE as an XYZ: the same twelve atoms, and NO bond table — the connectivity is derived. */
const BENZENE_XYZ = benzeneXyz();

function benzeneAtoms(): Array<[symbol: string, x: number, y: number, z: number]> {
  const rows: Array<[string, number, number, number]> = [];
  for (let i = 0; i < 6; i++) {
    const at = i * 3;
    rows.push([
      "C",
      BENZENE.positions[at]!,
      BENZENE.positions[at + 1]!,
      BENZENE.positions[at + 2]!,
    ]);
  }
  for (let i = 6; i < 12; i++) {
    const at = i * 3;
    rows.push([
      "H",
      BENZENE.positions[at]!,
      BENZENE.positions[at + 1]!,
      BENZENE.positions[at + 2]!,
    ]);
  }
  return rows;
}

function benzeneMolfile(): string {
  const pad = (n: number) => n.toFixed(4).padStart(10);
  const atoms = benzeneAtoms().map(
    ([s, x, y, z]) => `${pad(x)}${pad(y)}${pad(z)} ${s.padEnd(3)} 0  0  0  0  0`,
  );
  const bonds: string[] = [];
  for (let i = 0; i < 6; i++)
    bonds.push(`${String(i + 1).padStart(3)}${String(((i + 1) % 6) + 1).padStart(3)}  4  0`);
  for (let i = 0; i < 6; i++)
    bonds.push(`${String(i + 1).padStart(3)}${String(i + 7).padStart(3)}  1  0`);
  return [
    "benzene",
    "  cagi-test",
    "",
    " 12 12  0  0  0  0  0  0  0  0999 V2000",
    ...atoms,
    ...bonds,
    "M  END",
  ].join("\n");
}

function benzeneXyz(): string {
  const rows = benzeneAtoms().map(
    ([s, x, y, z]) => `${s} ${x.toFixed(6)} ${y.toFixed(6)} ${z.toFixed(6)}`,
  );
  return ["12", "benzene — D6h, r(CC) = 1.397 Å, r(CH) = 1.084 Å", ...rows].join("\n");
}

/** The document + plan for a structure read out of `text` in `notation`, exactly as the studio builds it. */
function notationPlan(
  notation: string,
  text: string,
  population: ChemPopulation = "fragment",
): StagePlan {
  const read = readStructureText(notation, text);
  const doc = chemDoc(
    { ...read.feature, id: "feat_trial", name: "Trial" },
    { representation: { bonds: "ball-stick" } },
  );
  return stagePlan(
    chemStageGraph(doc, { source: { notation, text }, population }),
    chemStageCtx(doc),
  );
}

/** The three spellings of benzene this section cross-checks, as [notation, text] pairs. */
const BENZENE_SPELLINGS: Array<[notation: string, text: string]> = [
  ["smiles", "c1ccccc1"],
  ["molfile", BENZENE_MOLFILE],
  ["xyz", BENZENE_XYZ],
];

test("ONE MOLECULE, THREE NOTATIONS — SMILES, molfile and XYZ compile to the same structure", () => {
  for (const [notation, text] of BENZENE_SPELLINGS) {
    // Benzene is C6H6, twelve atoms, one connected molecule and one rigid unit (a ring cannot be cut).
    // Every one of those is a fact about the SUBSTANCE, so all three spellings owe them — which is what
    // makes this the strongest cross-check available: no reader is asserted against its own output.
    const topology = moleculeTopology(readStructureText(notation, text).feature);
    assert.equal(topology.formula, "C6H6", `${notation}: formula`);
    assert.equal(topology.atoms, 12, `${notation}: atom count`);
    assert.equal(topology.components.length, 1, `${notation}: one connected molecule`);
    assert.equal(topology.ringSystems.length, 1, `${notation}: one ring system`);

    const plan = notationPlan(notation, text);
    assert.deepEqual(plan.errors, {}, notation);
    const members = tapOf(plan, "out_render")!.members;
    assert.equal(members.length, 1, `${notation}: benzene is one rigid unit`);
    assert.equal(
      members[0]!.representation.particles!.particles.length,
      12,
      `${notation}: twelve particles`,
    );
  }

  // The coordinates DIFFER and say so: the molfile's and the XYZ's are the measured D6h geometry, the
  // SMILES's are this package's own projection. Agreement on the STRUCTURE is not agreement about where
  // the atoms are, and the representations keep the two apart.
  const sourceOf = (notation: string, text: string): string =>
    tapOf(notationPlan(notation, text), "out_render")!.members[0]!.representation.source!;
  assert.equal(sourceOf("smiles", "c1ccccc1"), "smiles-layout");
  assert.equal(sourceOf("molfile", BENZENE_MOLFILE), "mol");
  assert.equal(sourceOf("xyz", BENZENE_XYZ), "xyz");
});

test("a notation that states no bonds has them DERIVED, and the derivation is what the geometry says", () => {
  // XYZ carries no bond table at all. Left empty, `./topology.ts` would read benzene as TWELVE separate
  // components — one per atom — which looks exactly like a molecule that is simply very simple.
  const xyz = readStructureText("xyz", BENZENE_XYZ);
  assert.equal(xyz.provenance.bonds, "inferred");
  assert.equal(
    moleculeTopology(xyz.feature).components.length,
    1,
    "benzene is one connected molecule",
  );
  assert.equal(moleculeTopology(xyz.feature).bondFacts.length, 12, "six ring bonds and six C–H");

  // MUST-FAIL CONTROL — the derivation is a MEASUREMENT of the coordinates, not a wish. The same twelve
  // atoms pulled 20 Å apart are twelve components, because at that separation they genuinely are.
  const scattered = BENZENE_XYZ.split("\n")
    .map((line, i) => {
      if (i < 2) return line;
      const [s, x, y, z] = line.split(/\s+/);
      return `${s} ${(Number(x) * 20).toFixed(6)} ${(Number(y) * 20).toFixed(6)} ${z}`;
    })
    .join("\n");
  assert.equal(moleculeTopology(readStructureText("xyz", scattered).feature).components.length, 12);

  // …and a notation that DOES state its bonds is never second-guessed.
  assert.equal(readStructureText("molfile", BENZENE_MOLFILE).provenance.bonds, "stated");
});

test("the reading's provenance rides on the wire, because it changes what every count downstream means", () => {
  // What the `structure` node PUBLISHES, read off the reader the graph evaluation is actually handed —
  // not off a copy of the registry this file keeps.
  const published = (notation: string, text: string): Record<string, unknown> =>
    CHEM_STRUCTURE_READERS[notation]!(text, {}).signal as unknown as Record<string, unknown>;

  // A SMILES has no coordinates of its own and fills its hydrogens by valence. An XYZ states both its
  // coordinates and its hydrogens and states no bonds at all. Same molecule, same atom count, three
  // different reasons the count is what it is — so all three travel with it rather than being remembered
  // by whoever called the reader.
  const smiles = published("smiles", "c1ccccc1");
  assert.equal(smiles.coordinates, "projected");
  assert.equal(smiles.bondSource, "stated");
  assert.equal(smiles.hydrogens, "filled-by-valence");

  const xyz = published("xyz", BENZENE_XYZ);
  assert.equal(xyz.coordinates, "stated");
  assert.equal(xyz.bondSource, "inferred");
  assert.equal(xyz.hydrogens, "as-written");

  // MUST-FAIL CONTROL — the provenance is not a constant with three fields. A molfile states its bonds,
  // so it must NOT come out "inferred" the way the XYZ of the same molecule does.
  assert.equal(published("molfile", BENZENE_MOLFILE).bondSource, "stated");
});

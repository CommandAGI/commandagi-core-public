/**
 * A MOLECULE AS A STAGE GRAPH — what `bio/body-stage-graph.ts` is to a body.
 *
 * A molecule document carries no authored `graph`, so it used to fall through to `defaultStageGraph`,
 * whose first node is `stage.group({ features: everything })` labelled "All bodies". One member. One
 * `molecular` solver over it. That is a lump, and it is a lump in a domain that has MORE structure to
 * offer than the body does, not less: a molecule's parts are already written down in its bond table, and
 * its visualization axes are already a resolution ladder — the app's own VISUALIZATION.md says so in a
 * comment while the graph does nothing with it.
 *
 *   [ SMILES (code param) ]──text──▶[ Structure from SMILES ]──┬──▶[ Components (expand) ]─▶[ Rigid units ]─┐
 *                                    (or, for a structure that   │signals                                    │
 *                                     came from a FILE, the      └──────────────────────────────────────┐    │
 *                                     [ Molecule ]+[ Topology ]                                         ▼    ▼
 *                                     pair — see below)                                       [ Subject (group) ]
 *   [ Periodic images (produce) ]─▶[ Periodic cell ]                                                    │
 *                    │                                             [ Detail ]◀──────────────────────────┘
 *                    │                                                 │
 *                    │                                 [ Engagement (code) ]──signals──▶[ Router ]
 *                    │                                                                       │
 *                    └─▶[ Scene ]◀─[ Nuclei and bonds (resolution) ]◀─────────────────────────┘
 *                            │
 *                            ▼   the linear dynamics series
 *          [ Thermal state (code) ]─▶[ Molecular dynamics ]─▶[ Periodic cell dynamics ]─┐
 *                                                                                        │ head
 *      ┌───────────────────────────────────────────────────────────────────────────────┘
 *      ├─▶[ Bond skeleton (molecular·atoms) ]──┐
 *      │                                       ├─▶[ Bond render (choose) ]─▶[ Render (output) ]
 *      ├─▶[ vdW envelope (molecular·brep) ]────┘          ▲
 *      │                                    [ Render mode (code param) ]
 *      ├─▶[ Nuclei (resolution) ]───────────────────────────────────▶[ Nuclei (output) ]
 *      └─▶[ Electron density (resolution) ]─▶[ Promolecule density ]─▶[ Density (output) ]
 *                                                    ▲
 *                       [ Molecular dynamics ]───────┴── couple: nuclear positions, molecular → quantum
 *
 * ── THE PARSE IS IN THE GRAPH, AND THAT IS THE POINT ───────────────────────────────────────────────
 *
 * A molecule that came from a SMILES string used to reach this builder ALREADY PARSED: the studio ran
 * `smilesToMoleculeFeature`, the graph was built over the resulting atoms, and the most interesting thing
 * that happened to the document — the step that turns eleven characters into a structure — was invisible.
 * Every downstream number (the decomposition, the atom counts, the formula) was then baked into a `code`
 * node's source as literal rows, so editing the graph could not change the molecule and reading the graph
 * could not tell you where the molecule came from.
 *
 * Now the text is a PARAM NODE and the parse is a `structure` NODE whose reader is
 * {@link readSmilesStructure}. Change the text and the members, the decomposition, the particle graph and
 * every count downstream change with it, because they are computed from it during evaluation.
 *
 * It is NOT a `code` node, and could not be. `@commandagi/document/stage/expr` has no loop, no fold and no terminating
 * recursion by construction — that is what makes it safe to evaluate a document a stranger sent — and a
 * SMILES reader is a tokenizer with a branch stack and a ring-closure table. Widening the interpreter until
 * it fit would trade the whole trust model for one node. So the substrate grew a node type whose evaluation
 * calls a real reader, the readers are handed to the evaluation ({@link chemStageCtx}), and the language a
 * document may contain is unchanged.
 *
 * A document whose coordinates did NOT come from a SMILES string — a PDB, a CIF, a PubChem conformer, a
 * provider-optimised geometry — has no such node, because no such parse happened: its atoms are the file's,
 * and the graph says that by holding a `group` of the document's own features instead. The two shapes are
 * two different provenances, both stated.
 *
 * ── THE FOUR THINGS THE LUMP GRAPH THREW AWAY ──────────────────────────────────────────────────────
 *
 *   1. THE MOLECULE DECOMPOSES, and it decomposes into a PARTITION at every rung — components, then
 *      rigid units cut at the rotatable bonds. `./topology.ts` reads both off the bond table and off the
 *      same `perceive()` the solver parameterises itself from. An `expand` node is how that population
 *      comes into being from the parent, so a rigid unit records the component it came out of and the
 *      compiled plan can say which coarse thing a fine thing belongs to.
 *   2. THE VISUALIZATION AXES ARE A RESOLUTION LADDER. Spacefill is an exact envelope (`molecular`·`brep`),
 *      the cloud is the density itself (`quantum`·`volume`), the nuclei are the scattering centres
 *      (`molecular`·`particles`), and ball-and-stick is what the force field integrates
 *      (`molecular`·`atoms`). Four descriptions of ONE member; a `resolution` node picks which one a
 *      branch is looking at, and the router decides which of those branches is produced at all.
 *   3. `molecular` → `quantum` IS A REAL REFINEMENT WITH A REAL SOLVER ON EACH SIDE. The force field
 *      integrates the nuclei; `sim/electron-density.ts` builds ρ(r) at the nuclear coordinates. What
 *      passes between them is a NAMED, ONE-WAY exchange — see the coupling note below.
 *   4. A PERIODIC CELL IS A DIFFERENT POPULATION AT THE SAME RUNG. When the document declares one (a CIF
 *      import does; a SMILES never does), the lattice translations are a parametric series and a
 *      `produce` node generates them — the exact shape the body's rib cluster has.
 *
 * ── THE COUPLING, AND WHY IT IS ONE-WAY ────────────────────────────────────────────────────────────
 *
 * `couple_density` exchanges `nuclear-positions`, `coarse-to-fine`, from the molecular stage to the
 * quantum one. It is NOT two-way, and that is a statement about the physics this repository actually has:
 * a promolecule density is a superposition of neutral spherical atomic densities, so it has no charge
 * transfer, no polarisation and no forces to hand back. Declaring it `two-way` would claim a self-
 * consistent electronic structure that nothing here computes. `sim/electron-density.ts` says the same
 * thing in its own header; this graph says it in a direction field.
 *
 * ── WHAT THIS GRAPH REFUSES TO REPORT ──────────────────────────────────────────────────────────────
 *
 * No energies, no charges, no dipoles, no pKa, no logP, no spectra. A graph COMPILE runs no solver, so
 * any energy on a node here would be a number nobody computed; and the two the force field could compute
 * are labelled rather than quoted, because `./coverage.ts` carries what `sim/FORCEFIELD.md` measured and
 * a stage's params carry that label. The one quantitative thing a `code` node does compute — the thermal
 * energy scale — is equipartition from the document's own temperature and the Boltzmann constant the MD
 * solver itself uses, and nothing else.
 *
 * PURE: no solver, no renderer, no DOM. Builds an `OpGraph`; `stagePlan` compiles it.
 */

import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import type { ExprData } from "@commandagi/document/stage/expr";
import { MAX_SOURCE } from "@commandagi/document/stage/expr";
import {
  EXPR_LANGUAGE,
  inGroup,
  stage,
  stageGraph,
  type BundleMember,
  type ChooseCase,
  type ParticleGraph,
  type ParticleLink,
  type Representation,
  type RouterCase,
  type StageCtx,
  type StructureReader,
  type StructureReading,
} from "@commandagi/document/stage";
import type { DynamicsBinding, MoleculeFeature, ThreeDDocument } from "@commandagi/3d-core/types";
import { featureReader } from "@commandagi/3d-core/stage-graph";
import { chemClaim } from "./coverage";
import {
  MAX_STRUCTURE_TEXT,
  STRUCTURE_NOTATIONS,
  readStructureText,
  structureNotation,
  type ReadingProvenance,
} from "./notations";
import {
  moleculeTopology,
  partsAt,
  type ChemPart,
  type ChemPopulation,
  type MoleculeTopology,
} from "./topology";

export { CHEM_POPULATIONS, type ChemPopulation } from "./topology";
export { SMILES_SOURCE_FORMAT } from "./smiles";
export {
  IDENTIFIER_NOTATIONS,
  MAX_STRUCTURE_TEXT,
  STRUCTURE_NOTATIONS,
  identifierIn,
  notationForExtension,
  readStructureText,
  structureNotation,
  type IdentifierNotation,
  type ReadingProvenance,
  type StructureNotation,
  type StructureRead,
} from "./notations";

/** Boltzmann's constant in kcal/mol/K — `sim/molecular.ts`'s own `KB_KCAL`, the one the solver integrates with. */
export const BOLTZMANN_KCAL_PER_MOL_K = 0.0019872041;

/**
 * How many lattice shells a periodic cell's image producer generates: 1 ⇒ the 26 neighbours of the origin
 * cell. One shell is what the minimum-image convention ever needs — `sim/molecular.ts` enforces a cutoff
 * below half the cell edge precisely so that no pair reaches past the first shell — so a second one would
 * be objects nothing can interact with.
 */
export const PERIODIC_SHELL = 1;

export interface ChemGraphOptions {
  /**
   * WHICH OBJECTS EXIST — the population rung the scene is described at.
   *
   * A POPULATION decision, not a fidelity one, exactly as the body's `skeletalDetail` is: at `fragment`
   * an aspirin is four rigid units, at `whole` it is one object, and there is no representation OF an
   * aspirin that turns four members into one. So the graph gates two `expand` nodes rather than
   * re-routing one member list. Defaults to `"fragment"`.
   */
  population?: ChemPopulation;
  /**
   * THE TEXT THE STRUCTURE WAS READ OUT OF — present exactly when the document's atoms ARE that text's
   * reading, and absent for every other provenance.
   *
   * It is an option rather than something read off the feature because the studio overwrites
   * `source.title` with the trial's NAME when it assembles the document, so the text is genuinely not in
   * the document by the time this builder sees it. The caller knows which of its coordinate sources won
   * (`featureFor` reports it) and states that here; passing a text for a document whose atoms are a
   * PubChem conformer would put a parse node in the graph that describes a different molecule from the one
   * on screen, which is the exact lie this option exists to make impossible to tell by accident. The
   * NOTATION is checked against the document the same way — see {@link chemStageGraph}.
   */
  source?: ChemStructureSource;
  /** Document id the graph is built for (used for the graph id only). */
  docId?: string;
}

/** A structure the document was read out of: the notation, and the text written in it. */
export interface ChemStructureSource {
  /** A key of {@link STRUCTURE_NOTATIONS} — `smiles`, `molfile`, `mol2`, `xyz`, `pdb`, `cif`. */
  notation: string;
  /** The text itself. Becomes a param node in the graph, which the `structure` node reads off the wire. */
  text: string;
}

/**
 * The evaluation context a chemistry stage graph needs: the document, and the notation readers its
 * `structure` nodes are written in.
 *
 * One exported helper rather than a `{ doc }` literal at each call site, because a caller that forgets the
 * readers gets a named node error at compile time — loud, but avoidable, and there is exactly one right
 * answer for this domain.
 */
export function chemStageCtx(doc: ThreeDDocument): StageCtx {
  return { features: featureReader(doc), readers: CHEM_STRUCTURE_READERS };
}

/**
 * The notations a chemistry document may be written in, and what reads each.
 *
 * ONE ENTRY PER NOTATION IN `./notations.ts`, built from that registry rather than listed again here.
 * A second list would eventually offer a notation in the studio that the graph has no reader for — a
 * document that compiles to a named error the moment somebody selects it — or the reverse, a reader
 * nothing can reach. The registry is the one place a notation exists.
 */
export const CHEM_STRUCTURE_READERS: Readonly<Record<string, StructureReader>> = Object.freeze(
  Object.fromEntries(STRUCTURE_NOTATIONS.map((n) => [n.key, structureReaderFor(n.key)])),
);

/** The notation key a SMILES `structure` node names. */
export const SMILES_NOTATION = "smiles";

/**
 * A node LABEL for a structure text — its first non-blank line, elided.
 *
 * A SMILES fits on a node and reads as itself; a PDB is forty thousand characters and a graph whose one
 * visible label is forty thousand characters is a graph you cannot read. The first line of every block
 * notation here is the one a human wrote (a molfile's title, an XYZ's count, a CIF's `data_` name), so
 * it is the most informative thing that fits.
 */
function textPreview(text: string): string {
  const first =
    text
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
  const head = first.length > 48 ? `${first.slice(0, 47)}…` : first;
  return lines > 1 ? `${head} (+${lines - 1} lines)` : head;
}

/** Every molecule feature in a document, in document order. */
export function moleculeFeatures(doc: ThreeDDocument): MoleculeFeature[] {
  return Object.values(doc.features).filter((f): f is MoleculeFeature => f.type === "molecule");
}

/** The document's molecular binding — where the studio's temperature, timestep and substeps actually live. */
function molecularBinding(doc: ThreeDDocument): DynamicsBinding | undefined {
  return (doc.dynamics?.bindings ?? []).find(
    (b) => b.solver === "molecular" && b.enabled !== false,
  );
}

function numberParam(binding: DynamicsBinding | undefined, key: string, fallback: number): number {
  const value = binding?.params?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

// ── The four descriptions every part of a molecule carries ──────────────────────────────────────────

/**
 * One member's representations, coarsest description first.
 *
 * The order matters twice: the first is the ACTIVE one before any routing (so an un-routed molecule is
 * the atoms-and-bonds picture the force field integrates), and an `"at-most"` resolution to `molecular`
 * keeps the first of the equally-ranked molecular rungs, which is the same one.
 *
 * THE ENVELOPE IS A `brep`, NOT A `mesh`, AND THAT IS THE ACCURATE READING. A van der Waals envelope is the
 * union of one SPHERE per atom, of that atom's van der Waals radius, at that atom's centre — an exact
 * analytic surface with a centre and a radius, which is what `brep` means here ("watertight, parametric,
 * tiny"). Tessellating it into triangles is the step that LOSES accuracy, it happens in the renderer, at a
 * fineness chosen per frame and per viewport, and the document has no business asserting a triangle count
 * for it. Calling the description a `mesh` would have baked the renderer's approximation into the document
 * as though it were the thing being described.
 *
 * THE LINE, stated once so it does not have to be re-litigated per rung: a surface DEFINED analytically is
 * a `brep`; a surface SAMPLED off a grid is a `mesh`. The van der Waals envelope is the first. So would a
 * ball-and-stick model's spheres and cylinders be, if the graph described the drawing rather than the
 * atoms — it describes the atoms, `molecular`·`atoms`, because that is what the force field integrates and
 * what the geometry is generated FROM. An isosurface pulled off ρ(r) by marching cubes is the second, and
 * would be a `mesh`; this document does not carry one, because the density is drawn as the fuzzy volume it
 * is (`quantum`·`volume`) rather than given a hard shell the physics does not have.
 *
 * TWO of the four carry NO `cost`, deliberately. A cost is "the natural unit of `kind`" — and for an exact
 * surface there is no such unit until somebody tessellates it, exactly as ρ(r) has no voxel count until
 * somebody samples it. Both are the renderer's choices, made per frame and per viewport. Writing a
 * plausible one would put a number in a budget calculation that nothing produced.
 */
function representationsFor(
  atomCount: number,
  source: string,
  facts: Record<string, unknown>,
  particles?: ParticleGraph,
): Representation[] {
  return [
    {
      level: "molecular",
      kind: "atoms",
      cost: atomCount,
      source,
      params: facts,
      ...(particles ? { particles } : {}),
    },
    { level: "molecular", kind: "brep", source },
    {
      level: "molecular",
      kind: "particles",
      cost: atomCount,
      source,
      ...(particles ? { particles } : {}),
    },
    { level: "quantum", kind: "volume", source: "promolecule" },
  ];
}

// ── The typed particle graph a molecule IS ──────────────────────────────────────────────────────────
//
// The substrate's {@link ParticleGraph} is the general shape — typed particles, each with a state that
// includes a position, and the links among them — and a molecule is the case it is most obviously an
// instance of. Two things about the chemistry filling it are worth stating, because both are places where
// a plausible-looking invention would have been easy:
//
//   THE TYPE IS `perceive()`'S OWN. A particle's `type` is the OPLS-AA atom type the molecular-dynamics
//   solver parameterises itself from — read off the same perception `./topology.ts` reads its bond
//   classification off, at build time, once. It is NOT the element symbol dressed up, and it is not a
//   SMARTS table invented here: it is the label whose consequences `sim/FORCEFIELD.md` §2 measures.
//
//   THE POSITIONS ARE A PROJECTION AND SAY SO. On the SMILES path the coordinates come from
//   `./smiles.ts`'s force-directed layout, which is a picture with the right connectivity and roughly the
//   right bond lengths — not a conformer and not a minimum. Every representation carrying them also
//   carries `source: "smiles-layout"`, so nothing downstream can read them as measured geometry.
//
// A LINK carries the bond ORDER as its weight and no name. The document states an order; naming it
// "aromatic" or "conjugated" would be this module deciding something the bond table did not say.

/**
 * The particle graph of a set of atoms, indices into the feature's own flat arrays.
 *
 * `atoms` is the subset (a component, a rigid unit) or `null` for the whole feature. Links are the bonds
 * with BOTH ends inside the subset — a bond that was cut to make this part is not a bond of this part, and
 * carrying it would give a rigid unit an edge to a particle it does not contain.
 */
export function particleGraphOf(
  feature: MoleculeFeature,
  topology: MoleculeTopology,
  atoms: readonly number[] | null,
): ParticleGraph {
  const indices = atoms ?? feature.elements.map((_, i) => i);
  /** Feature-array index → index within THIS population, which is what a link names. */
  const local = new Map<number, number>();
  indices.forEach((i, at) => local.set(i, at));

  const particles = indices.map((i) => ({
    id: `atom_${i}`,
    type: topology.perception.type[i] ?? "X",
    state: {
      position: [
        feature.positions[i * 3] ?? 0,
        feature.positions[i * 3 + 1] ?? 0,
        feature.positions[i * 3 + 2] ?? 0,
      ] as [number, number, number],
      quantities: { z: feature.elements[i] ?? 0 },
    },
  }));

  const links: ParticleLink[] = [];
  for (const bond of topology.bondFacts) {
    const a = local.get(bond.a);
    const b = local.get(bond.b);
    if (a === undefined || b === undefined) continue;
    links.push({ a: Math.min(a, b), b: Math.max(a, b), weight: bond.order });
  }
  return { particles, links };
}

/** The molecule as ONE object — the coarsest rung, and what a `whole` scene contains. */
function moleculeMember(t: MoleculeTopology, particles?: ParticleGraph): BundleMember {
  return {
    id: t.feature,
    name: `${t.name} · ${t.formula}`,
    // No layer. A molecule spans every chain and every component it contains, so it belongs to none of
    // them — the same rule the substrate's `aggregate` node applies when its parts disagree.
    representations: representationsFor(
      t.atoms,
      t.source,
      {
        formula: t.formula,
        heavyAtoms: t.heavyAtoms,
        bonds: t.bonds,
        rings: t.ringSystems.length,
        aromaticRings: t.ringSystems.filter((r) => r.aromatic).length,
        rotatableBonds: t.bondFacts.filter((f) => f.rotatable).length,
        chains: t.chains,
      },
      particles,
    ),
  };
}

// ── Authoring an expression literal ─────────────────────────────────────────────────────────────────

/** Record keys a program may use — plain identifiers, which is all `./expr.ts` accepts unquoted. */
const EXPR_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * A value as `cagi-expr` source.
 *
 * Strings are single-quoted and stripped of quotes, backslashes and newlines rather than escaped: every
 * string that reaches here is DISPLAY TEXT (a name, a layer, a key), losing a stray apostrophe from one
 * costs nothing, and an escape sequence that a future tokenizer reads differently would break the whole
 * program rather than one label.
 */
export function exprLiteral(value: unknown): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error(`cannot write ${value} into a program — it is not a finite number`);
    return String(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return `'${value.replace(/['\\\n\r]/g, "")}'`;
  if (Array.isArray(value)) return `[${value.map(exprLiteral).join(", ")}]`;
  if (value !== null && typeof value === "object") {
    const body = Object.entries(value)
      .map(([k, v]) => {
        if (!EXPR_KEY.test(k)) throw new Error(`"${k}" is not a usable record key in a program`);
        return `${k}: ${exprLiteral(v)}`;
      })
      .join(", ");
    return `{ ${body} }`;
  }
  throw new Error(`cannot write ${value === null ? "null" : typeof value} into a program`);
}

/** One decomposition row, as the topology node publishes it and the parts rule consumes it. */
export interface ChemPartRow {
  parent: string;
  key: string;
  name: string;
  layer: string;
  atomCount: number;
  heavyAtoms: number;
  formula: string;
  rings: number;
  aromaticRings: number;
  rotatableBonds: number;
  /**
   * Where the parent molecule's coordinates came from. PER ROW rather than a constant on the producer,
   * because a document may hold two molecules from two sources and a producer-level constant would have
   * quietly stamped the first one's provenance on both.
   */
  source: string;
  /**
   * THE PART'S OWN PARTICLES, when the structure was constructed rather than read from a document feature.
   *
   * Absent on the file path, and absent DELIBERATELY: those rows are written into a `code` node's source
   * as a literal ({@link exprLiteral}), so inlining a population there would blow the program's character
   * ceiling long before it helped, and the atoms are already in the document where the feature is. On the
   * SMILES path the rows are a VALUE on a signal, there is no document feature to point at, and a part
   * whose description carried no atoms would be a name with nothing behind it.
   */
  particles?: ParticleGraph;
}

export function partRow(part: ChemPart, source: string): ChemPartRow {
  return {
    parent: part.parent,
    key: part.key,
    name: part.name,
    layer: part.layer,
    source,
    atomCount: part.atoms.length,
    heavyAtoms: part.heavyAtoms,
    formula: part.formula,
    rings: part.rings,
    aromaticRings: part.aromaticRings,
    rotatableBonds: part.rotatableBonds,
  };
}

/** One decomposition row WITH the part's own particles — the SMILES path's row. */
function particleRow(
  part: ChemPart,
  feature: MoleculeFeature,
  topology: MoleculeTopology,
): ChemPartRow {
  return {
    ...partRow(part, topology.source),
    particles: particleGraphOf(feature, topology, part.atoms),
  };
}

/**
 * THE NOTATION READERS — the `structure` node's evaluation, and the one place a molecule comes into being
 * from text.
 *
 * One factory rather than six hand-written readers, because everything after the parse is IDENTICAL for
 * every notation: perceive the topology, declare the molecule as one member, publish the decomposition.
 * Only the parse differs, and that lives in `./notations.ts` where it can be selected by key. Six copies
 * of the part that does not vary would be six places for the SMILES path and the molfile path to start
 * disagreeing about what a decomposition is.
 *
 * What is different from what the studio used to do is WHEN — this runs during graph evaluation, from the
 * text on the wire, so the members it declares and the decomposition it publishes are consequences of
 * that text rather than of whatever the builder happened to be handed.
 *
 * The signal it publishes has the same shape `chemTopologyProgram` produces on the file path, which is
 * what lets one pair of `expand` nodes serve both provenances: the rule that turns rows into objects is
 * generic, and only where the rows came from differs. It also carries the READING'S PROVENANCE — whether
 * the coordinates were stated or projected, whether the bonds were stated or inferred from distance, and
 * whether the hydrogens are the text's own or were filled by valence. Those three change what every
 * number downstream MEANS, so they travel with the numbers rather than being remembered by the caller.
 */
export function structureReaderFor(notationKey: string): StructureReader {
  const notation = structureNotation(notationKey);
  if (!notation)
    throw new Error(`there is no structure notation "${notationKey}" to build a reader for`);
  return (text, params) => {
    const read = readStructureText(
      notation.key,
      text,
      typeof params.name === "string" ? params.name : undefined,
    );
    const feature: MoleculeFeature = {
      ...read.feature,
      id: typeof params.id === "string" && params.id ? params.id : read.feature.id,
      name: typeof params.name === "string" && params.name ? params.name : read.feature.name,
    };
    return structureReading(feature, read.provenance);
  };
}

/** The bundle and the derivation a read molecule publishes, whatever notation it was read out of. */
function structureReading(
  feature: MoleculeFeature,
  provenance: ReadingProvenance,
): StructureReading {
  const topology = moleculeTopology(feature);
  const member = moleculeMember(topology, particleGraphOf(feature, topology, null));
  const components = partsAt(topology, "component").map((p) => particleRow(p, feature, topology));
  const fragments = partsAt(topology, "fragment").map((p) => particleRow(p, feature, topology));
  const onWire = new Set<string>([member.id]);
  return {
    members: [member],
    signal: {
      molecules: 1,
      atoms: topology.atoms,
      components,
      fragments,
      // The same count the file path's program computes, by the same rule: rows describing a parent that
      // is not on the wire HERE. It is a diagnostic, not an assertion — the fine rung's parents are the
      // coarse rung's parts, which come into being one node downstream.
      orphanRows: [...components, ...fragments].filter((r) => !onWire.has(r.parent)).length,
      coordinates: provenance.coordinates,
      bondSource: provenance.bonds,
      hydrogens: provenance.hydrogens,
    } as unknown as ExprData,
  };
}

// ── The programs ────────────────────────────────────────────────────────────────────────────────────

/**
 * THE TOPOLOGY NODE — the "region parameters" half of the definition cluster, and the one place this
 * design has to be honest about a limit of the expression language.
 *
 * The body's equivalent derives its one number from the wire (`count` the thoracic vertebrae). This one
 * cannot derive its rows the same way, and not for want of trying: a ring search, a bridge test and a
 * connected-component pass are graph algorithms, and `./expr.ts` has no loop, no fold and no terminating
 * recursion — by construction, because that is what makes it safe to evaluate a document a stranger sent.
 * So what the document carries is the RESULT of the perception, stated once as data, and the RULES that
 * turn it into objects, which are generic and live in the `expand` nodes.
 *
 * It still reads the wire for the things it can: how many molecules actually arrived, how many atoms they
 * carry between them, and — the check that matters — how many rows describe a parent that is NOT on the
 * wire. A row whose parent is missing is a producer that will find nothing to expand, and it is far better
 * to see the count than to watch a node fail three steps later.
 */
export function chemTopologyProgram(components: ChemPartRow[], fragments: ChemPartRow[]): string {
  return [
    "# The perceived decomposition of this document — read off the bond table and off the same",
    "# `perceive()` the molecular solver parameterises itself from. Data, not a rule, because a ring",
    "# search and a connected-component pass are graph algorithms and this language has no loop; the",
    "# RULES that turn these rows into objects are in the expand nodes downstream.",
    `let componentRows = ${exprLiteral(components)};`,
    `let fragmentRows = ${exprLiteral(fragments)};`,
    "let onWire = map(members, m -> m.id);",
    "{",
    "  molecules: memberCount,",
    "  atoms: sum(map(members, m -> m.cost)),",
    "  components: componentRows,",
    "  fragments: fragmentRows,",
    "  orphanRows: count(filter(concat(componentRows, fragmentRows), r -> !contains(onWire, r.parent)))",
    "}",
  ].join("\n");
}

/**
 * THE PARTS RULE — one program, used by both `expand` nodes, differing only in which rung's rows it reads.
 *
 * This is the half a `group` cannot do. A group gathers things that are already somewhere; this
 * CONSTRUCTS a member per row, gives it the four descriptions of itself that the resolution branches
 * downstream select between, and — because it is an `expand` and not a `produce` — records the member it
 * came out of, so `couple` can report a coarse/fine correspondence that nobody had to assert by hand.
 */
export const CHEM_PARTS_PROGRAM = `
let rows = filter(get(signals.topology, params.rung, []), r -> r.parent == member.id);
map(rows, r -> {
  key: r.key,
  name: r.name,
  layer: r.layer,
  representations: [
    { level: 'molecular', kind: 'atoms', cost: r.atomCount, source: r.source,
      particles: get(r, 'particles', null),
      params: { formula: r.formula, heavyAtoms: r.heavyAtoms, rings: r.rings,
                aromaticRings: r.aromaticRings, rotatableBonds: r.rotatableBonds } },
    { level: 'molecular', kind: 'brep', source: r.source },
    { level: 'molecular', kind: 'particles', cost: r.atomCount, source: r.source,
      particles: get(r, 'particles', null) },
    { level: 'quantum', kind: 'volume', source: 'promolecule' }
  ]
})`.trim();

/**
 * THE ENGAGEMENT PROGRAM — which stages this document actually runs, decided from the wire.
 *
 * Every clause was going to be an `if` in this file. Written as an expression it tests THE DOCUMENT
 * rather than the TypeScript that built it: `density` asks whether anything on the wire really is
 * described at the quantum rung, so a scene with no such description engages no density stage however
 * loudly the view toggle asks for one.
 *
 * `components` and `fragments` are a different KIND of decision riding the same wire, and worth reading as
 * such: every other clause decides whether a STAGE runs, while those two decide which OBJECTS EXIST.
 * `fragments` implies `components` because the rungs nest — a rigid unit is a part of a component, and
 * expanding to units without first expanding to components would leave the fine rows describing a parent
 * that is not there.
 */
export const CHEM_ENGAGEMENT_PROGRAM = `
let want = params;
let atLevel = level -> count(filter(members, m -> contains(m.levels, level))) > 0;
let molecular = levelIndex >= scale.molecular;
{
  components:  want.population == 'component' || want.population == 'fragment',
  fragments:   want.population == 'fragment',
  dynamics:    want.dynamics && molecular && atLevel('molecular'),
  periodic:    want.periodic && want.dynamics,
  bonds:       want.bonds != 'none',
  nuclei:      want.nuclei,
  density:     want.electron && atLevel('quantum'),
  coupling:    want.dynamics && want.electron && molecular && atLevel('quantum')
}`.trim();

/**
 * THE RENDER MODE — the one categorical decision in this document, and the reason it is a `choose` and
 * not a fifth router case.
 *
 * The bonds axis is a MODE: exactly one of `ball-stick`, `wire`, `spacefill`, `none`, never two at once.
 * Two of those are the SAME description (`molecular`·`atoms` — nuclei and the bonds the force field
 * integrates, drawn thick or thin, which is a line width and not a rung) and one is a genuinely different
 * one (`molecular`·`brep` — the van der Waals envelope). So the axis has exactly two branches, they are
 * ALTERNATIVES over the same members, and picking between them is what `choose` is: many bundles in, one
 * out, named by a categorical signal. The substrate then derives the gate — the branch it did not take,
 * and everything that exists only to feed it, is switched off by the same pass a router's decision goes
 * through, so the description nobody picked is absent from the plan rather than quietly compiled.
 *
 * This program returns the CASE NAME, a bare string, because that is what a chooser reads. Returning a
 * number would select by position and reordering the cases would silently change which branch runs.
 *
 * WHAT IT DELIBERATELY DOES NOT DECIDE: whether the bond layer is drawn at all. That is `none`, it is a
 * different question, and it is the router's — see {@link CHEM_ENGAGEMENT_PROGRAM}'s `bonds`. Gating is not
 * selection; a chooser that also had to mean "off" would be a switch that is sometimes a mute and
 * sometimes a multiplexer, and no reader could tell which from looking at it.
 */
export const CHEM_RENDER_MODE_PROGRAM = `params.bonds == 'spacefill' ? 'envelope' : 'skeleton'`;

/** The two branches the bonds axis can take, and the node that supplies each. */
export const CHEM_RENDER_CASES: ChooseCase[] = [
  { name: "skeleton", node: "res_skeleton", label: "Nuclei and bonds (molecular·atoms)" },
  { name: "envelope", node: "res_envelope", label: "van der Waals envelope (molecular·brep)" },
];

/**
 * THE THERMAL STATE — the only quantitative thing this graph computes, and every input to it is either a
 * document parameter or the Boltzmann constant `sim/molecular.ts` itself integrates with.
 *
 * Equipartition, and nothing more: kT is the energy scale of one degree of freedom, and (3/2)Nk_BT is the
 * kinetic energy a thermostat at this setpoint is holding the member at. It is the same statement the
 * solver makes when it converts kinetic energy to a temperature, written where a reader can see it.
 *
 * What it deliberately does NOT compute: any potential energy, any barrier, any population of conformers.
 * Those need the force field EVALUATED, a graph compile evaluates nothing, and a plausible number here
 * would be indistinguishable from a measured one.
 */
export const CHEM_THERMAL_PROGRAM = `
let kB = params.boltzmannKcal;
let T = params.temperature;
let atoms = max(member.cost, 1);
{
  atoms: atoms,
  thermalEnergy: kB * T,
  equipartitionKinetic: 1.5 * atoms * kB * T
}`.trim();

/**
 * THE PERIODIC IMAGES — the parametric series a molecule document genuinely has, and the one place
 * `produce` (rather than `expand`) is the right node: these objects are not parts of anything on the wire,
 * they are the lattice translations of the whole cell.
 *
 * One shell, so twenty-six neighbours. The origin cell is excluded because it is already in the scene;
 * generating it again would put every atom in the document twice.
 */
export const CHEM_IMAGES_PROGRAM = `
let n = params.shell;
let axis = range(0 - n, n);
let cells = flatten(map(axis, i -> flatten(map(axis, j -> map(axis, k -> { a: i, b: j, c: k })))));
map(filter(cells, t -> !(t.a == 0 && t.b == 0 && t.c == 0)), t -> {
  key: 'image_' + str(t.a + n) + '_' + str(t.b + n) + '_' + str(t.c + n),
  name: 'Periodic image (' + str(t.a) + ', ' + str(t.b) + ', ' + str(t.c) + ')',
  layer: 'chem:periodic-image',
  representations: [{
    level: 'molecular',
    kind: 'atoms',
    cost: params.atoms,
    source: 'lattice-translation',
    params: { a: t.a, b: t.b, c: t.c, edgeA: params.edgeA, edgeB: params.edgeB, edgeC: params.edgeC }
  }]
})`.trim();

// ── The graph ───────────────────────────────────────────────────────────────────────────────────────

/** The cluster hierarchy the node dock collapses. Declared as data so the view never has to guess. */
const CHEM_GROUPS: Record<string, { label: string; parent?: string; collapsed?: boolean }> = {
  structure: { label: "Structure" },
  "structure/parts": { label: "Decomposition", parent: "structure" },
  "structure/periodic": { label: "Periodic cell", parent: "structure" },
  logic: { label: "Engagement" },
  dynamics: { label: "Dynamics" },
  "dynamics/molecular": { label: "Molecular dynamics", parent: "dynamics" },
  "dynamics/condensed": { label: "Condensed phase", parent: "dynamics" },
  "dynamics/quantum": { label: "Electronic structure", parent: "dynamics" },
  "dynamics/coupling": { label: "Cross-scale coupling", parent: "dynamics" },
  render: { label: "Representations", collapsed: true },
  output: { label: "Output" },
};

/**
 * Build a molecule document's stage graph.
 *
 * Throws rather than returning a lump for a document with no molecule in it: this builder's whole subject
 * is a molecule's structure, and a graph with an empty subject group looks exactly like a graph over a
 * molecule that is simply very simple.
 */
export function chemStageGraph(doc: ThreeDDocument, opts: ChemGraphOptions = {}): OpGraph {
  const features = moleculeFeatures(doc);
  if (features.length === 0) {
    throw new Error(
      `this document holds no molecule feature, so there is no molecular structure to build a stage graph ` +
        `over. \`defaultStageGraph\` is the right builder for a document whose subject is solids.`,
    );
  }
  const population: ChemPopulation = opts.population ?? "fragment";
  const topologies = features.map(moleculeTopology);

  // ── Which provenance this document has, checked rather than assumed ───────────────────────────────
  const sourceText = opts.source?.text.trim() ?? "";
  const notation = sourceText ? structureNotation(opts.source!.notation) : null;
  if (sourceText) {
    if (!notation) {
      throw new Error(
        `this graph was told its structure is written in "${opts.source!.notation}", and there is no reader ` +
          `for that notation. A structure node names a notation the evaluation is given a reader for; the ` +
          `ones this domain supplies are ${STRUCTURE_NOTATIONS.map((n) => n.key).join(", ")}.`,
      );
    }
    if (sourceText.length > MAX_STRUCTURE_TEXT) {
      throw new Error(
        `this ${notation.label} text is ${sourceText.length} characters and one structure node's ceiling is ` +
          `${MAX_STRUCTURE_TEXT}. A structure that large belongs in the document as an imported FILE, whose ` +
          `atoms the document carries, rather than as a param on a node that is hashed on every evaluation.`,
      );
    }
    if (features.length !== 1) {
      throw new Error(
        `this graph was told the structure came from ${notation.label} text, and the document holds ` +
          `${features.length} molecule features. One text names one structure; a graph with one parse node ` +
          `and several molecules would describe the wrong one for all but the first.`,
      );
    }
    const format = features[0]!.source?.format;
    if (format !== notation.sourceFormat) {
      throw new Error(
        `this graph was told the structure came from ${notation.label} text, but the document's coordinates ` +
          `are "${format ?? "(unstated)"}" rather than "${notation.sourceFormat}". A parse node over text ` +
          `that did NOT produce the atoms on screen is a graph describing a different molecule from the ` +
          `picture — pass \`source\` only for a structure that IS that text's reading.`,
      );
    }
  }

  const componentRows = topologies.flatMap((t) =>
    partsAt(t, "component").map((p) => partRow(p, t.source)),
  );
  const fragmentRows = topologies.flatMap((t) =>
    partsAt(t, "fragment").map((p) => partRow(p, t.source)),
  );

  const binding = molecularBinding(doc);
  const activation = doc.dynamics?.activation?.molecular;
  const dynamicsEngaged = !!binding && activation !== "off";
  const temperature = numberParam(binding, "temperature", 300);
  const substeps = Math.max(1, Math.round(numberParam(binding, "substeps", 20)));
  const dtFs = numberParam(binding, "dtFs", 1);
  const cutoff = numberParam(binding, "cutoff", 10);
  const tauFs = numberParam(binding, "tauFs", 100);

  const cellOf = topologies.find((t) => t.cell !== null)?.cell ?? null;

  // The three composable view layers, read off the FIRST molecule feature. The chemistry studio applies
  // one representation to a whole trial, so they agree; where a document disagreed, the first is the one
  // the graph is built for and the router's decision says which branch that produced.
  const view = features[0]!.representation;
  const bondsLayer = view?.bonds ?? "ball-stick";
  const electronLayer = view?.electron ?? "none";
  const nucleusLayer = view?.nucleus ?? "none";

  const nodes: GraphNode[] = [];
  const push = <T extends GraphNode>(node: T, group: string): T => {
    nodes.push(inGroup(node, group));
    return node;
  };

  // ── The definition cluster ────────────────────────────────────────────────────────────────────────
  //
  // Two provenances, two shapes, and the difference between them is exactly the difference between the
  // two documents: a structure that came from TEXT gets the text as a param node and a `structure` node
  // that reads it; a structure that came from a FILE gets the document's own features and the perception
  // stated as data. Both leave one bundle and one `topology` signal, so everything after this is one path.
  let source: GraphNode;
  let topologyNode: GraphNode;
  /** How many parts a rung's `expand` may make. Known on the file path; the TEXT decides on the other. */
  let componentLimit: number | undefined;
  let fragmentLimit: number | undefined;

  if (notation) {
    const text = push(
      stage.expr(
        {
          language: EXPR_LANGUAGE,
          scope: "graph",
          name: "structure",
          // The whole program: publish the parameter. It is a text INPUT node — the value is the dial, and
          // the node exists so the text is a thing in the graph that can be seen, edited and rewired,
          // rather than an argument the builder was handed and threw away.
          code: "params.text",
          constants: { text: sourceText },
        },
        [],
        {},
        `${notation.label} · ${textPreview(sourceText)}`,
        "code_structure_text",
      ),
      "structure",
    );
    source = push(
      stage.structure(
        {
          notation: notation.key,
          from: "structure",
          name: "topology",
          constants: {
            // The member id the reader names its one object by — the document's own feature id, so a
            // structure that came from text and one that came from a file are addressed the same way.
            id: features[0]!.id,
            name: topologies[0]!.name,
            ...chemClaim("topology-perception"),
          },
          // One text names one structure. No `limit` on what it DECOMPOSES into, below: that is the text's
          // to decide, and a ceiling read off the molecule this builder happened to be handed would refuse
          // the moment somebody edited the text into a bigger one.
          limit: 1,
        },
        { signals: [text.id] },
        `Structure from ${notation.label}`,
        "structure_source",
      ),
      "structure/parts",
    );
    topologyNode = source;
  } else {
    source = push(
      stage.group(
        { members: topologies.map((t) => moleculeMember(t)) },
        [],
        `Molecule · ${topologies.reduce((n, t) => n + t.atoms, 0)} atoms`,
        "group_molecule",
      ),
      "structure",
    );
    const topologyProgram = chemTopologyProgram(componentRows, fragmentRows);
    if (topologyProgram.length > MAX_SOURCE) {
      throw new Error(
        `the decomposition of this document is ${componentRows.length} components and ${fragmentRows.length} ` +
          `rigid units, which does not fit in one authored program (${topologyProgram.length} characters ` +
          `against a ceiling of ${MAX_SOURCE}). This is refused rather than truncated — a decomposition that ` +
          `silently stops part-way describes a molecule that is missing pieces. Build this document at the ` +
          `"component" or "whole" population instead.`,
      );
    }
    topologyNode = push(
      stage.expr(
        {
          language: EXPR_LANGUAGE,
          scope: "graph",
          name: "topology",
          code: topologyProgram,
          constants: { ...chemClaim("topology-perception") },
        },
        [source.id],
        {},
        `Topology · ${componentRows.length} components, ${fragmentRows.length} rigid units`,
        "code_topology",
      ),
      "structure/parts",
    );
    componentLimit = Math.max(1, componentRows.length);
    fragmentLimit = Math.max(1, fragmentRows.length);
  }

  const components = push(
    stage.expand(
      {
        language: EXPR_LANGUAGE,
        code: CHEM_PARTS_PROGRAM,
        constants: { rung: "components" },
        ...(componentLimit !== undefined ? { limit: componentLimit } : {}),
      },
      [source.id],
      { signals: [topologyNode.id] },
      componentLimit === undefined ? "Components" : `Components · ${componentRows.length}`,
      "expand_components",
    ),
    "structure/parts",
  );

  const fragments = push(
    stage.expand(
      {
        language: EXPR_LANGUAGE,
        code: CHEM_PARTS_PROGRAM,
        constants: { rung: "fragments" },
        ...(fragmentLimit !== undefined ? { limit: fragmentLimit } : {}),
      },
      [components.id],
      { signals: [topologyNode.id] },
      fragmentLimit === undefined ? "Rigid units" : `Rigid units · ${fragmentRows.length}`,
      "expand_fragments",
    ),
    "structure/parts",
  );

  // THE GROUP BLOCK — every definition cluster's output joins here and leaves as ONE connection. Every
  // stage's `select` wire points at this node, so "which members does this stage govern" is a wire the
  // dock draws rather than a thirty-element array buried in params.
  const subject = push(stage.group({}, [fragments.id], "Subject", "group_subject"), "structure");

  const detail = push(
    stage.resolution(
      { level: "molecular", policy: "at-most" },
      [subject.id],
      "Detail: molecular",
      "res_detail",
    ),
    "structure",
  );

  // ── The periodic cell, when the document declares one ─────────────────────────────────────────────
  let periodic: GraphNode | null = null;
  if (cellOf) {
    const images = push(
      stage.produce(
        {
          language: EXPR_LANGUAGE,
          prefix: "cell",
          code: CHEM_IMAGES_PROGRAM,
          constants: {
            shell: PERIODIC_SHELL,
            atoms: topologies.reduce((n, t) => n + t.atoms, 0),
            edgeA: cellOf[0],
            edgeB: cellOf[1],
            edgeC: cellOf[2],
          },
          // (2·shell+1)³ − 1. The ceiling is the number this cluster MEANS to make, so a parameter typo
          // fails here with a count in the message rather than downstream with an unrenderable scene.
          limit: (2 * PERIODIC_SHELL + 1) ** 3 - 1,
        },
        {},
        `Periodic images · ${(2 * PERIODIC_SHELL + 1) ** 3 - 1}`,
        "produce_images",
      ),
      "structure/periodic",
    );
    periodic = push(
      stage.group({}, [images.id], "Periodic cell", "group_periodic"),
      "structure/periodic",
    );
  }

  // ── The engagement decision, as two nodes instead of nine `if`s ───────────────────────────────────
  const engagement = push(
    stage.expr(
      {
        language: EXPR_LANGUAGE,
        scope: "graph",
        name: "engaged",
        code: CHEM_ENGAGEMENT_PROGRAM,
        constants: {
          population,
          dynamics: dynamicsEngaged,
          periodic: cellOf !== null,
          bonds: bondsLayer,
          electron: electronLayer === "cloud",
          nuclei: nucleusLayer === "nuclei",
        },
      },
      [detail.id],
      {},
      "Engagement",
      "code_engagement",
    ),
    "logic",
  );

  const cases: RouterCase[] = [
    {
      label: "Components as separate objects",
      when: "signals.engaged.components",
      enable: ["expand_components"],
    },
    {
      label: "Rigid units (cut at the rotatable bonds)",
      when: "signals.engaged.fragments",
      enable: ["expand_components", "expand_fragments"],
    },
    {
      label: "Molecular dynamics",
      when: "signals.engaged.dynamics",
      enable: ["res_md", "code_thermal", "solver_md"],
    },
    // WHETHER the bond layer is drawn — not WHICH description it takes, which is `choose_render`'s.
    // The router owns the output tap alone, so the two decisions never overlap: this one can switch the
    // layer off, and it cannot reach inside the chooser's alternatives.
    { label: "Bond layer", when: "signals.engaged.bonds", enable: ["out_render"] },
    { label: "Nuclei", when: "signals.engaged.nuclei", enable: ["res_nuclei", "out_nuclei"] },
    {
      label: "Electron density",
      when: "signals.engaged.density",
      enable: ["res_density", "solver_density", "out_density"],
    },
    {
      label: "Nuclear positions → density coupling",
      when: "signals.engaged.coupling",
      enable: ["couple_density"],
    },
  ];
  if (periodic) {
    cases.splice(3, 0, {
      label: "Periodic cell",
      when: "signals.engaged.periodic",
      enable: ["produce_images", "group_periodic", "solver_condensed"],
    });
  }

  const router = push(
    stage.router(
      { language: EXPR_LANGUAGE, cases },
      [detail.id],
      { signals: [engagement.id] },
      "Engaged stages",
      "router_chem",
    ),
    "logic",
  );

  // ── The linear dynamics series ────────────────────────────────────────────────────────────────────
  // Nuclei and bonds first, because that is the description the force field integrates: an envelope has no
  // bonds to stretch and a density has no nuclei to move.
  const nucleiAndBonds = push(
    stage.resolution(
      { level: "molecular", kind: "atoms", policy: "exact" },
      [router.id],
      "Nuclei and bonds",
      "res_md",
      {
        select: [subject.id],
      },
    ),
    "dynamics/molecular",
  );

  const scene = push(
    stage.group(
      {},
      periodic ? [nucleiAndBonds.id, periodic.id] : [nucleiAndBonds.id],
      "Scene",
      "group_scene",
    ),
    "dynamics/molecular",
  );

  const thermal = push(
    stage.expr(
      {
        language: EXPR_LANGUAGE,
        scope: "member",
        name: "thermal",
        code: CHEM_THERMAL_PROGRAM,
        constants: {
          temperature,
          /** kcal/mol/K — `sim/molecular.ts`'s `KB_KCAL`, the constant the solver converts KE↔T with. */
          boltzmannKcal: BOLTZMANN_KCAL_PER_MOL_K,
        },
      },
      [scene.id],
      { select: [subject.id] },
      `Thermal state · ${temperature} K`,
      "code_thermal",
    ),
    "dynamics/molecular",
  );

  const md = push(
    stage.solver(
      {
        solver: "molecular",
        // `substeps` is the document's own number, and the substrate blesses the one-number form: a
        // container with `maxSteps` is the general fold, and wrapping a single stage in a boundary to say
        // one integer is ceremony. It is ALSO the only form that works here — a `couple` in this graph
        // wires to the MD stage's node id, and a container's inner solver is not addressable from outside
        // its boundary, so folding this stage would silently disconnect the exchange below.
        substeps,
        params: {
          temperature,
          dtFs,
          cutoff,
          tauFs,
          substeps,
          ...chemClaim("conformational-energetics"),
        },
      },
      [thermal.id],
      { select: [subject.id] },
      "Molecular dynamics",
      "solver_md",
    ),
    "dynamics/molecular",
  );

  let head = md.id;
  if (periodic) {
    head = push(
      stage.solver(
        {
          solver: "condensed-phase",
          params: {
            edgeA: cellOf![0],
            edgeB: cellOf![1],
            edgeC: cellOf![2],
            cutoff,
            ...chemClaim("nonpolar-condensed-phase"),
          },
        },
        [md.id],
        { select: [periodic.id] },
        "Periodic cell dynamics",
        "solver_condensed",
      ),
      "dynamics/condensed",
    ).id;
  }

  // ── The resolution branches, and the ONE place they are alternatives ──────────────────────────────
  //
  // Each cluster is a BRANCH off the end of the series, not another link in it, because the three view
  // layers COMPOSE — the studio draws all the enabled ones at once — and a member carries exactly one
  // active representation per wire. Chaining them would mean the last one silently won, and so would
  // merging them into one tap: a bundle fan-in de-duplicates by member id and keeps the FIRST arrival, so
  // "combine the layers into one render output" is an operation that deletes every description but one.
  // That is why the sticks, the nuclei and the cloud still leave through taps of their own.
  //
  // The BONDS axis is the exception, and it is a real one: its rungs are a MODE, exactly one at a time, so
  // its two branches genuinely are alternatives over the same members — and alternatives are what a
  // `choose` node exists for. Both branches run into it, one bundle leaves, and the chooser's derived gate
  // switches off the branch it passed over, so the description nobody asked for is absent from the plan
  // rather than compiled and discarded.
  const renderMode = push(
    stage.expr(
      {
        language: EXPR_LANGUAGE,
        scope: "graph",
        name: "render",
        code: CHEM_RENDER_MODE_PROGRAM,
        constants: { bonds: bondsLayer },
      },
      [],
      {},
      `Render mode · ${bondsLayer}`,
      "code_render_mode",
    ),
    "render",
  );

  // `res_md` already routed the subject to `molecular`·`atoms`, so this node re-states rather than
  // re-routes — and it has to exist anyway, because a chooser names the NODE that supplies each case and
  // "the head of the dynamics series" is not a description of anything.
  push(
    stage.resolution(
      { level: "molecular", kind: "atoms", policy: "exact" },
      [head],
      "Bond skeleton",
      "res_skeleton",
      {
        select: [subject.id],
      },
    ),
    "render",
  );
  push(
    stage.resolution(
      { level: "molecular", kind: "brep", policy: "exact" },
      [head],
      "van der Waals envelope",
      "res_envelope",
      { select: [subject.id] },
    ),
    "render",
  );
  const render = push(
    stage.choose(
      { cases: CHEM_RENDER_CASES, signal: "render" },
      { signal: [renderMode.id] },
      "Bond render",
      "choose_render",
    ),
    "render",
  );
  push(stage.output({ role: "viewport" }, [render.id], "Render", "out_render"), "output");

  const nuclei = push(
    stage.resolution(
      { level: "molecular", kind: "particles", policy: "exact" },
      [head],
      "Nuclei as scattering centres",
      "res_nuclei",
      { select: [subject.id] },
    ),
    "render",
  );
  push(stage.output({ role: "viewport" }, [nuclei.id], "Nuclei", "out_nuclei"), "output");

  // The one place this document crosses a rung. `molecular` → `quantum` is a refinement of the same
  // matter, which is what makes it a resolution and not a change of subject.
  const density = push(
    stage.resolution(
      { level: "quantum", kind: "volume", policy: "exact" },
      [head],
      "Electron density",
      "res_density",
      {
        select: [subject.id],
      },
    ),
    "dynamics/quantum",
  );
  const densitySolver = push(
    stage.solver(
      { solver: "electron-density", params: { ...chemClaim("promolecule-density") } },
      [density.id],
      { select: [subject.id] },
      "Promolecule density",
      "solver_density",
    ),
    "dynamics/quantum",
  );
  push(stage.output({ role: "viewport" }, [densitySolver.id], "Density", "out_density"), "output");

  // ── The coupling: the only place two rungs exchange anything ──────────────────────────────────────
  push(
    stage.couple(
      {
        quantity: "nuclear-positions",
        // PRESCRIBE. The MD stage hands the density stage a configuration; the density stage does not
        // contribute to it and nothing else may either. Not `transfer` (a geometry is not conserved and
        // two of them do not add) and not `estimate` (nobody is uncertain about where the nuclei were
        // put — they were put there). A second publisher is a CONFLICT, and this is the law that says
        // so instead of silently letting whichever link ran last win.
        combine: "prescribe",
        // Ångström — the space `molecular` integrates in and the viewport renders molecules in.
        unit: "angstrom",
        // ONE-WAY. See the module header: a promolecule density is a superposition of neutral spherical
        // atomic densities, so it has no forces to hand back, and `two-way` would claim a self-consistent
        // electronic structure that nothing in this repository computes.
        direction: "coarse-to-fine",
      },
      [md.id],
      [densitySolver.id],
      "Nuclear positions → density",
      "couple_density",
    ),
    "dynamics/coupling",
  );

  return stageGraph(`stage:${opts.docId ?? doc.id}`, nodes, { groups: CHEM_GROUPS });
}

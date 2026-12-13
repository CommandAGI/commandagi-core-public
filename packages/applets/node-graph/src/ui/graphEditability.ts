// ─────────────────────────────────────────────────────────────────────────────
// WHEN A GRAPH MAY BE EDITED, AND WHAT THE PERSON IS TOLD FIRST.
//
// The dock's founding law is that the graph IS the document (docs/architecture/platform/EDITORS.md: "Graph = source of
// truth; each editor UI is a projection"). For four editors that is literally true — a drawing's node edit
// is an edit of its `.draw.tsx`. For one it is not: a circuit carries KiCad s-expressions and its circuit graph is
// DERIVED from them, so some graph edits have an inverse back into the file and some do not.
//
// The first answer shipped was `readOnly: true` — the graph could be read and never touched. That is the
// wrong answer, and it is wrong in the direction that matters: it makes the substrate's own doctrine a
// lie in one editor, and it decides on the user's behalf that they may not do a thing that is in their
// long-term interest to be able to do. A projection is not a reason to lock a document; it is a reason to
// SAY something before the first edit.
//
// So the rule is:
//
//   • a graph that is the document           → edit it, no ceremony (Draw / Video / Music / 3D);
//   • a graph that is a PROJECTION           → the first edit of the session opens a confirm sheet that
//     names, concretely, what stops working — and then it is the user's call, once, for the session;
//   • a genuinely read-only binding           → refuse, with the reason (a shared document you cannot
//     write, a preview surface). This is about PERMISSION, never about invertibility.
//
// The consequences are declared by the editor that publishes the graph, because only it knows them. This
// module never learns a domain's vocabulary — it decides the GATE and formats the sentences.
//
// PURE: no React, no DOM.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * An editor's declaration that its graph is a projection of something else, and what editing it costs.
 *
 * Written by the editor publishing the handle. Every field is shown to the user verbatim, so it is
 * copy — not a code — and it must be true.
 */
export interface GraphProjection {
  /** What the graph is a projection OF, as a noun phrase: "the schematic and board". */
  of: string;
  /**
   * The one sentence that says what an edit here MEANS. Not a warning label — an explanation of where
   * the truth moves to.
   */
  summary: string;
  /** The concrete things that stop working, or go stale, once the graph is edited. One per line. */
  consequences: string[];
}

/**
 * Every way the editor can change a graph. Named so the gate can tell the two KINDS apart, below.
 */
export type GraphMutation =
  | "move"
  | "connect"
  | "disconnect"
  | "setParam"
  | "addNode"
  | "removeNode"
  | "setMuted"
  | "setOutput"
  | "wrapNodes"
  | "runNode"
  // The three verbs of an ORDERED INPUT SET. Separate names because they are separate acts (a resize
  // renumbers nothing, a removal renumbers, a move destroys nothing) and a gate that could not tell them
  // apart would be describing an edit the user did not ask for.
  | "setPortCount"
  | "removePort"
  | "movePortBinding"
  // A wire dropped on "+ Channel": one more channel, wired — one act, one edit.
  | "appendChannel";

/**
 * WHICH MUTATIONS CHANGE WHAT THE DOCUMENT MEANS.
 *
 * `move` does not. Dragging a node to a readable position is the first thing anyone does to a graph
 * they have just opened — and it is also what the editor itself does automatically, for every node at
 * once, the first time a graph arrives without stored positions. Making that raise a confirm sheet
 * about invertibility would put a modal in front of a gesture that changed nothing, teach the user to
 * dismiss the sheet without reading it, and then the ONE time it mattered it would be dismissed too.
 *
 * Everything else here changes the circuit, the drawing, the song. Those are the ones worth a sentence.
 */
export const SUBSTANTIVE_MUTATIONS: ReadonlySet<GraphMutation> = new Set<GraphMutation>([
  "connect",
  "disconnect",
  "setParam",
  "addNode",
  "removeNode",
  "setMuted",
  "setOutput",
  "wrapNodes",
  "runNode",
  // Changing how many inputs a node has, or which one is first, changes what it computes.
  "setPortCount",
  "removePort",
  "movePortBinding",
  "appendChannel",
]);

export function isSubstantive(mutation: GraphMutation): boolean {
  return SUBSTANTIVE_MUTATIONS.has(mutation);
}

/** What the editor should do about a mutation someone just asked for. */
export type EditGate =
  /** Apply it. */
  | { kind: "allow" }
  /** Show the sheet first; apply on confirm. */
  | { kind: "confirm"; projection: GraphProjection }
  /** Do not apply it, and say why. */
  | { kind: "refuse"; reason: string };

export interface EditGateInput {
  /** The binding refuses writes outright (permission, not invertibility). */
  readOnly?: boolean;
  /**
   * WHY it is read-only, in the editor's own words, and what the reader can do about it.
   *
   * A generic "you cannot edit this" is a dead end; the reasons are all specific and all actionable
   * (EDA's is "this project has no board yet — add one and the graph becomes editable"). A binding that
   * locks itself without saying why gets the fallback sentence below, which at least does not pretend.
   */
  readOnlyReason?: string;
  /** The sentence to use when the binding locked itself without saying why — worded by the caller,
   *  because this module is pure logic and has no translator. */
  readOnlyFallback: string;
  /** The projection declaration, when the graph is one. */
  projection?: GraphProjection | null;
  /** Whether the user has already accepted this projection's terms in this session. */
  confirmed: boolean;
  /** Which mutation is being attempted — see {@link SUBSTANTIVE_MUTATIONS}. */
  mutation: GraphMutation;
}

/** The gate for one mutation. See the header for the three cases and why they are three. */
export function editGate(input: EditGateInput): EditGate {
  // Permission outranks everything. A confirmed projection on a document you may not write is still a
  // document you may not write — the two facts are about different things and must not cancel out.
  if (input.readOnly) {
    return {
      kind: "refuse",
      reason: input.readOnlyReason ?? input.readOnlyFallback,
    };
  }
  if (input.projection && !input.confirmed && isSubstantive(input.mutation)) {
    return { kind: "confirm", projection: input.projection };
  }
  return { kind: "allow" };
}

/** The confirm sheet's copy, decided here so it can be asserted without rendering anything. */
export interface ProjectionPrompt {
  title: string;
  /** The lead paragraph: where the truth is now, and where it moves to. */
  body: string;
  /** The list under it — the declared consequences, verbatim. */
  consequences: string[];
  /** The closing line: this is your call, and it is remembered for this session. */
  footer: string;
  confirmLabel: string;
  cancelLabel: string;
}

/**
 * The sheet's own sentences, worded by the caller.
 *
 * This module is pure and locale-free, so it cannot write English into the prompt — the editor holds
 * the translator and passes the four fixed lines plus the already-interpolated body. What is decided
 * HERE is the SHAPE, and the shape is the point: lead with the FACT (this graph is derived from X),
 * then the editor's declared consequences VERBATIM, then hand the decision over.
 */
export type ProjectionCopy = Omit<ProjectionPrompt, "consequences">;

/**
 * Turn a projection into what the sheet says.
 *
 * The consequences are the projection's own, in its own order, and are never invented or padded — a
 * projection that declares none produces a sheet that declares none.
 */
export function projectionPrompt(
  projection: GraphProjection,
  copy: ProjectionCopy,
): ProjectionPrompt {
  return { ...copy, consequences: projection.consequences };
}

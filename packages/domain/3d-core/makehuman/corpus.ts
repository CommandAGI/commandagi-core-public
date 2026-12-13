/**
 * THE INSTALLED CORPUS — the one place a synchronous rebuild can reach the mirrored assets.
 *
 * `rebuild()` is synchronous and the corpus is fetched (`loader.ts`), so something has to bridge the two.
 * This is that bridge, and it is deliberately the SAME contract `externalPart` already uses for linked
 * geometry: whoever owns the async side resolves the bytes first, and a rebuild that reaches an
 * unresolved asset **throws** rather than drawing something else. `rebuild.ts:723` says "linked part
 * geometry not loaded yet" for exactly this reason.
 *
 * WHY A REGISTRY AND NOT A REBUILD ARGUMENT, given `parts` is a rebuild argument. Linked parts are
 * PER-DOCUMENT — two open documents reference different files — so they belong to the rebuild call. The
 * MakeHuman corpus is a process-global immutable asset: one base mesh, one weight file, one
 * content-addressed target store, identical for every document and every body in it. Threading a
 * singleton through every rebuild signature would say it varies when it does not.
 *
 * NO DEFAULT, NO LAZY SELF-INSTALL, NO `fetch` IN HERE. The browser, the api Worker and `node --test`
 * each have a different right answer for how bytes arrive, and a module that guesses gets one of them
 * wrong in a way that only shows up in production. {@link makeHumanCorpus} throws with an actionable
 * message instead.
 */

import type { BaseMesh } from "./format";
import type { ThoraxRibModel } from "./ribs";
import type { MakeHumanSkeleton } from "./skeleton";
import type { NormalizedSkinWeights } from "./weights";

export interface MakeHumanCorpus {
  /** The hm08 base mesh: all 19,158 vertices, including the helper and joint-cube blocks. */
  readonly base: BaseMesh;
  /**
   * Packed bytes for one solved target path (relative to `targets/`).
   *
   * MUST throw on a path it cannot supply. A macro target the mirror is missing does not make the body
   * a little rough — a missing height family reads as an ordinary short person — so there is no
   * defensible empty return here.
   */
  readonly targetBytes: (path: string) => Uint8Array;
  /** MakeHuman's shipped skin weights, already normalised per vertex. See `weights.ts`. */
  readonly skinWeights: NormalizedSkinWeights;
  /**
   * `default.mhskel`, decoded — the armature declaration every rigged body is built from.
   *
   * REQUIRED, not optional. The platform has one skeleton and every body can be posed; an optional
   * field here would let a corpus install that silently produces unriggable bodies, which is the exact
   * class of failure this port exists to fix (`joints.ts`).
   */
  readonly skeleton: MakeHumanSkeleton;
  /**
   * The baked thorax rib model — the detail channel's anatomy (`ribs.ts`).
   *
   * REQUIRED, for the same reason `skeleton` is. A rebuild is synchronous and the engine never reads a
   * file, so this is the only route the channel has into `rebuild()`; making it optional would let a
   * corpus install that renders a `subdivision: 2` body with a chest that has no ribs in it — which is
   * exactly the gap this field closes, and it would close silently. It is 12 KB against the base mesh's
   * 490 KB, so there is no cost argument for deferring it either.
   */
  readonly thoraxRibs: ThoraxRibModel;
}

let installed: MakeHumanCorpus | null = null;

/** Install (or, with `null`, clear) the corpus. Idempotent; the last call wins. */
export function setMakeHumanCorpus(corpus: MakeHumanCorpus | null): void {
  installed = corpus;
}

/** Whether a corpus is installed. The one honest question a caller may ask before building. */
export function hasMakeHumanCorpus(): boolean {
  return installed !== null;
}

/** The installed corpus. Throws — a body built from a corpus that is not there is not a body. */
export function makeHumanCorpus(): MakeHumanCorpus {
  if (!installed)
    throw new Error(
      "no MakeHuman corpus is installed — call setMakeHumanCorpus() with the base mesh, a target-byte " +
        "resolver, the normalised skin weights, the skeleton declaration and the thorax rib model " +
        "before rebuilding a makeHuman feature",
    );
  return installed;
}

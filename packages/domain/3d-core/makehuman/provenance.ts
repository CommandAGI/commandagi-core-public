/**
 * WHERE THE MAKEHUMAN CORPUS COMES FROM, AND WHAT WE MAY DO WITH IT.
 *
 * MakeHuman splits its licence deliberately and the split is the whole story here:
 *
 *   • **The ASSETS are CC0 1.0.** `LICENSE.md` §C names them explicitly — the base mesh and proxies,
 *     targets and modifiers, textures, clothes, poses and expressions. `default.mhskel` and
 *     `default_weights.mhw` each carry `"license": "CC0"` inside the file. MPFB2's asset licence is the
 *     same document and additionally names rigs, poses and "JSON data with mesh information", which is
 *     what `macro.json` is. In `docs/architecture/platform/HUMAN_BODY_ASSETS.md`'s vocabulary every entry below is
 *     therefore **`mirror`**: permissive enough to copy onto our own R2 with attribution. §D goes further
 *     and disclaims any interest in output — exports, MPFB imports, data generated via scripting.
 *
 *   • **The PYTHON is not.** MakeHuman's is AGPL-3.0 and MPFB2's is GPL-3.0. Neither may be
 *     redistributed into a proprietary bundle **in any form, including a line-by-line TypeScript
 *     transliteration.**
 *
 * So this port is written from the DATA. `macro.json` declares the axes, their reserved value keywords
 * and the five target families; the target filenames declare each target's factor dependencies; the base
 * mesh declares the joint groups. That is the entire specification, which is why the spike could verify
 * the algorithm at 4,000 slider points against nothing but a directory listing. Every module here cites
 * the data file it was derived from and every one of them is checked back against that file by a test.
 *
 * Attribution is not a condition of CC0. We do it anyway, in `data/NOTICE.md` and in the mirrored
 * manifest, because a provenance record that only exists when it is legally compelled is not a
 * provenance record.
 */

/** Same vocabulary as `bio/atlas-sources.ts` — this is the one that matters for a stager. */
export type Redistribution = "mirror" | "share-alike" | "fetch-only" | "research-only";

export interface CorpusSource {
  readonly id: string;
  readonly name: string;
  /** Upstream repository, pinned to the exact commit the mirror was built from. */
  readonly repository: string;
  readonly commit: string;
  /** Paths within that repository, as globs. */
  readonly paths: readonly string[];
  readonly license: string;
  readonly redistribution: Redistribution;
  readonly attribution: string;
  readonly url: string;
}

/**
 * The upstream sources, pinned.
 *
 * The commit is load-bearing, not decoration: a target file is `(index, Δ)` against a specific base mesh,
 * so a corpus assembled from two commits is a body built from two different meshes. `MANIFEST.json`
 * records a SHA-256 per file so that claim is checkable rather than asserted.
 */
export const MAKEHUMAN_SOURCES: readonly CorpusSource[] = [
  {
    id: "makehuman-assets",
    name: "MakeHuman base mesh, macro targets and default rig",
    repository: "https://github.com/makehumancommunity/makehuman",
    commit: "a8bc2d54ff0ac92e78ff71431b1023eda42bf482",
    paths: [
      "makehuman/data/3dobjs/base.obj",
      "makehuman/data/targets/macrodetails/**/*.target",
      "makehuman/data/targets/breast/female-*.target",
      "makehuman/data/rigs/default.mhskel",
      "makehuman/data/rigs/default_weights.mhw",
    ],
    license: "CC0-1.0",
    redistribution: "mirror",
    attribution:
      "MakeHuman Community — assets released CC0 in September 2020. " +
      "Copyright (C) 2020 Data Collection AB, Joel Palmius, Jonas Hauquier; " +
      "original copyright (C) 2014 Manuel Bastioni.",
    url: "http://www.makehumancommunity.org/",
  },
  {
    id: "mpfb2-macro-declaration",
    name: "MPFB2 macro.json — the declarative macro specification",
    repository: "https://github.com/makehumancommunity/mpfb2",
    commit: "master",
    paths: ["src/mpfb/data/targets/macrodetails/macro.json"],
    license: "CC0-1.0",
    redistribution: "mirror",
    attribution: "MakeHuman Plugin For Blender (MPFB2), MakeHuman Community — CC0 assets.",
    url: "http://static.makehumancommunity.org/mpfb.html",
  },
];

/**
 * The thorax detail channel's source, which is NOT MakeHuman and NOT CC0.
 *
 * It sits here rather than in {@link MAKEHUMAN_SOURCES} because that list is pinned to one upstream
 * commit of one repository and a corpus assembled from two commits is a body built from two meshes —
 * a rule that says nothing about a CT archive. What the two have in common is the only thing that
 * matters to a stager: both are `mirror`, so both may ship, and both carry their attribution with
 * them. `data/NOTICE.md` has the citation, the subject ids and the selection criteria.
 */
export const THORAX_ANATOMY_SOURCE: CorpusSource = {
  id: "totalsegmentator-v2",
  name: "TotalSegmentator v2 — CT volumes and 117 per-structure segmentations, 1,228 studies",
  repository: "https://doi.org/10.5281/zenodo.10047292",
  commit: "v2.0.1",
  paths: ["s*/ct.nii.gz", "s*/segmentations/rib_{left,right}_*.nii.gz", "s*/segmentations/sternum.nii.gz"],
  license: "CC-BY-4.0",
  redistribution: "mirror",
  attribution:
    "Wasserthal, J. et al. TotalSegmentator: dataset with segmentations of 117 important anatomical " +
    "structures in 1228 CT images. Zenodo, doi:10.5281/zenodo.10047292. CC BY 4.0.",
  url: "https://zenodo.org/records/10047292",
};

/** The committed rib model, derived from {@link THORAX_ANATOMY_SOURCE}. */
export const THORAX_RIBS_OBJECT_NAME = "thorax-ribs.json.gz";

/** One mirrored object, as recorded in `data/MANIFEST.json`. */
export interface MirroredObject {
  /** Path relative to `targets/` for a target, or the file name for the base mesh. */
  readonly path: string;
  /** Upstream path inside the source repository. */
  readonly upstream: string;
  /** SHA-256 of the ORIGINAL upstream bytes, so the mirror can be re-derived and checked. */
  readonly upstreamSha256: string;
  readonly upstreamBytes: number;
  /** SHA-256 of the repacked bytes we actually serve. */
  readonly packedSha256: string;
  readonly packedBytes: number;
  /** Number of `(index, Δ)` rows; absent for the base mesh. */
  readonly deltas?: number;
}

export interface CorpusManifest {
  readonly generatedAt: string;
  readonly sources: readonly CorpusSource[];
  /** R2 key prefix the objects are served under. */
  readonly prefix: string;
  readonly objects: readonly MirroredObject[];
  readonly totals: {
    readonly files: number;
    readonly upstreamBytes: number;
    readonly packedBytes: number;
    readonly deltas: number;
  };
}

/**
 * The R2 prefix for the mirrored corpus, under the public assets bucket
 * (`commandagi-public-assets`, served from `NEXT_PUBLIC_PUBLIC_ASSETS_BASE`).
 *
 * Versioned by the format generation, not by the upstream commit: the commit is recorded in the manifest,
 * and re-pointing at a new upstream is a manifest change rather than a URL change for every consumer.
 */
export const MAKEHUMAN_R2_PREFIX = "makehuman/hm08-v1";

/** The object key for one target path (relative to `targets/`). */
export function targetObjectKey(path: string): string {
  if (!path.endsWith(".target")) throw new Error(`not a target path: ${path}`);
  return `${MAKEHUMAN_R2_PREFIX}/targets/${path.slice(0, -".target".length)}.mht`;
}

/**
 * The packed skin weights.
 *
 * Mirrored like everything else, but ALSO committed under `data/` — because unlike a target, which one
 * body in eighty needs, every skinned body needs this exact file, and it repacks to 54 KB gzipped. The
 * base mesh is committed for the same reason.
 */
export const SKIN_WEIGHTS_OBJECT_NAME = "default-weights.mhw1";

/** The object key for the packed skin weights on the mirror. */
export function skinWeightsObjectKey(): string {
  return `${MAKEHUMAN_R2_PREFIX}/${SKIN_WEIGHTS_OBJECT_NAME}`;
}

/**
 * `default.mhskel` restaged: the armature declaration.
 *
 * Committed under `data/` for the same reason as the two above — every rigged body needs this exact
 * file, and it is 8 KB gzipped, smaller than either.
 */
export const RIG_OBJECT_NAME = "default-rig.json";

/** The object key for the rig declaration on the mirror. */
export function rigObjectKey(): string {
  return `${MAKEHUMAN_R2_PREFIX}/${RIG_OBJECT_NAME}`;
}

# MakeHuman CC0 data — provenance, attribution, and how the mirror is (re)built

Everything in this directory is **CC0 1.0 Universal** data from the MakeHuman Community, mirrored
verbatim or repacked losslessly. In `docs/architecture/platform/HUMAN_BODY_ASSETS.md`'s vocabulary the redistribution
class is **`mirror`**: permissive enough to copy onto our own R2 with attribution.

> **MakeHuman Community** — assets released CC0 in September 2020.
> Copyright (C) 2020 Data Collection AB, Joel Palmius, Jonas Hauquier;
> original copyright (C) 2014 Manuel Bastioni. <http://www.makehumancommunity.org/>
>
> `macro.json` is from **MPFB2** (MakeHuman Plugin For Blender), same CC0 asset licence.

Attribution is not a condition of CC0. It is here because a provenance record that only exists when it is
legally compelled is not a provenance record.

**The upstream Python is AGPL-3.0 (MakeHuman) / GPL-3.0 (MPFB2) and is NOT the source of any line in
`../`.** The macro system is fully specified by the CC0 data — `macro.json` declares the axes, their
reserved value keywords and the five target families; the target filenames declare each target's factor
dependencies — which is why every module in `../` cites the data file it was read off and is checked back
against that file by a test. See `../provenance.ts`.

## Pinned upstream

| repository                                     | commit                                     |
| ---------------------------------------------- | ------------------------------------------ |
| `makehumancommunity/makehuman`                 | `a8bc2d54ff0ac92e78ff71431b1023eda42bf482` |
| `makehumancommunity/mpfb2` (`macro.json` only) | `master`                                   |

The commit is load-bearing: a `.target` is `(index, Δ)` against a specific base mesh, so a corpus
assembled from two commits is a body built from two different meshes. `MANIFEST.json` carries a SHA-256
of both the upstream bytes and the repacked bytes for all 566 objects, so that claim is checkable.

## What is committed here, and why so little

| file                            | bytes  | why it is in the repo rather than on R2                                                    |
| ------------------------------- | ------ | ------------------------------------------------------------------------------------------ |
| `basemesh-hm08.mhb.gz`          | 490 KB | always needed, by every body, and small                                                    |
| `default-weights.mhw1.gz`       | 54 KB  | same: EVERY skinned body needs this exact file, and it is smaller than the base mesh        |
| `rig-bone-names.json`           | 2.6 KB | `default.mhskel`'s 163 bone names — the anchor for "24 of them deform nothing"              |
| `default-rig.json.gz`           | 8.1 KB | `default.mhskel` restaged: 163 bones, 326 joint vertex sets, 163 rotation planes            |
| `macro.json`                    | 4.7 KB | the specification the axis declarations are checked against                                |
| `macro-target-index.json`       | 41 KB  | the 564 upstream filenames — the anti-toy anchor the solver is tested against              |
| `MANIFEST.json`                 | 271 KB | provenance + digests for the whole mirror                                                  |
| `fixtures/*.target.gz` (1 file) | 128 KB | one target in its ORIGINAL ASCII, so "the int16 repack is lossless" has an external anchor |
| `fixtures/*.mhw.gz` (1 file)    | 238 KB | `default_weights.mhw` in its ORIGINAL JSON — the same external anchor, for the weight codec |
| `fixtures/*.mht.gz` (9 files)   | 522 KB | exactly the eight targets a neutral body uses, plus one sparse target for codec coverage   |

The skin weights repack **233 KB raw → 54 KB gzipped** from 897 KB of upstream JSON, and the transform is
lossless: every weight in the file is exactly three decimals in [0.001, 1.000] (1,000 distinct values), so
a uint16 at a 1e-3 step represents every one of the 57,107 pairs exactly. `weights.test.ts` checks that
row for row against the original JSON rather than against our own encoder.

The other **564 packed targets are 43 MB** and belong on R2. A single body needs 8 of them at neutral
sliders and at most 84 anywhere in the parameter space, so they are fetched on demand and cached
(`../loader.ts`), never bundled.

## Rebuilding the mirror

```bash
git clone --depth 1 --filter=blob:none --no-checkout --sparse \
    https://github.com/makehumancommunity/makehuman.git /tmp/makehuman
git -C /tmp/makehuman sparse-checkout set --no-cone \
    makehuman/data/targets/macrodetails makehuman/data/targets/breast \
    makehuman/data/3dobjs makehuman/data/rigs
git -C /tmp/makehuman checkout

cd packages/applets/3d-design
node --import tsx src/model/makehuman/tools/stage-corpus.ts \
    --source /tmp/makehuman --out /tmp/mh-mirror
```

Measured output (2026-08-26): **567 objects, 115.65 MB upstream → 43.47 MB packed**, 5,300,082 target
deltas plus 57,107 weight pairs, largest delta anywhere 10.67 dm (10,670 of int16's 32,767 steps).

Then refresh the committed subset. The two JSON files get a prettier pass on the way in — the repo formats
everything it does not ignore, and `JSON.stringify` collapses short arrays differently, so without this
step `format:check` and the generator would disagree forever:

```bash
D=src/model/makehuman/data
gzip -9 -c /tmp/mh-mirror/basemesh-hm08.mhb > $D/basemesh-hm08.mhb.gz
gzip -9 -c /tmp/mh-mirror/default-weights.mhw1 > $D/default-weights.mhw1.gz
gzip -9 -c /tmp/mh-mirror/default-rig.json > $D/default-rig.json.gz
cp /tmp/mh-mirror/MANIFEST.json /tmp/mh-mirror/macro-target-index.json /tmp/mh-mirror/rig-bone-names.json $D/
npx prettier --write "$D/*.json"
# fixtures: the eight neutral-stack targets + one sparse one, gzipped from /tmp/mh-mirror/targets/…
#           plus makehuman/data/rigs/default_weights.mhw gzipped as fixtures/default_weights.mhw.gz
```

## `targets/` — an adult's macro targets (2026-11-21)

The human avatar (`scripts/workbench/cad/human_avatar.mjs`, docs/devices.md § the human avatar) builds an adult of
either gender, young (25) and old (90), at every corner of muscle, weight, height and proportions (0, 0.5 and 1 each)
and of each ethnicity alone: 192 targets, of which the fixtures above hold 13. The other 179 (6.7 MB; the young adult's
83 first, the old adult's 96 after) (`targets/macrodetails/universal-…`, `height/…`, `proportions/…`, 3.2 MB) are the
packed targets of the R2 mirror below, gzipped, each checked against the `packedSha256` this directory's `MANIFEST.json`
records before it was committed. CC0-1.0, as the rest.

## `faceunits/` — ARKit's face units as MakeHuman targets (2026-11-21)

The 52 targets of `makehumancommunity/extra-targets` `assets/faceunits01/targets/faceunits` (CC0-1.0, "Autogenerated
ARKit face units" on hm08), gzipped as they are; `faceunits/MANIFEST.json` names the commit and each file's SHA-256.
The avatar's face moves by them (docs/formats.md § a person in the scene, its face).

## `proxies/` — MakeHuman's system clothes and hair (2026-11-21)

Ten hair styles, twelve outfits and six pairs of shoes from MakeHuman's CC0 system assets
(`https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip`: "This asset
was explicitly released as CC0 in september 2020", each file says), staged by `scripts/workbench/cad/makehuman_proxies.mjs`: a proxy's fit
to the hm08 base mesh as its `.mhclo` gives it (three base vertices, their weights and an offset per vertex, the offset
scaled by the base's extent between two named vertices along each axis; its `delete_verts`), its mesh's faces, and its
texture as each vertex's colour and each face's share of opaque texels (a hair card's strands). `proxies/MANIFEST.json`
names the SHA-256 of every file each one was read from. The textures themselves are not kept.

## The R2 mirror — STAGED 2026-08-26

**567 objects live** in the public assets bucket `commandagi-public-assets`, served from
`NEXT_PUBLIC_PUBLIC_ASSETS_BASE` (`https://pub-2a1c7eb4427441dd8bfed80905dce1c9.r2.dev`) under the prefix
`makehuman/hm08-v1/` that `../provenance.ts` `MAKEHUMAN_R2_PREFIX` declares: 564 targets, the base mesh,
`default-weights.mhw1`, `default-rig.json`, and `MANIFEST.json`.

**`default-weights.mhw1` and `default-rig.json` went up 2026-08-26 — the mirror is now COMPLETE.** Both
had been committed under `../data/` (where every in-process consumer reads them from) but were absent
from the bucket, so nothing that resolves the corpus over HTTP could build a rigged body. That is no
longer a gap, and the first thing to depend on it already does:
`scripts/drive/accounts/user-commandagi/assets/humans/build-humans.mjs` builds the whole twelve-body People
library with the base mesh, the rig, the weights and the macro targets all fetched from this prefix and
nothing read off disk.

Verified live by fetching each object back and hashing the bytes the bucket returned:

| object | content-type | bytes | SHA-256 |
| ------ | ------------ | ----- | ------- |
| `default-weights.mhw1` | `application/octet-stream` | 233,168 | `0e226d0658b3d76e44e579ab1d5e9e11279f03bdd90d015ed04d3c71b688d18a` |
| `default-rig.json` | `application/json` | 55,188 | `a0497d95c2e8e41111c4ce5d5eea635941da62256062e936ac7c103578e11997` |
| `MANIFEST.json` | `application/json` | 271,816 | `290c8b16ac4253d8f92511de26bd0c7b688380e69f94c1285f2f692be4a37953` |

`default-weights.mhw1`'s digest is the check that matters, because it is not self-referential: it equals
the `packedSha256` this directory's own `MANIFEST.json` already recorded for that object, written before
the upload existed.

Also verified: `GET …/makehuman/hm08-v1/targets/macrodetails/caucasian-female-young.mht` returns
`200 · application/octet-stream · 153,208 bytes`, SHA-256
`b65412278b1445605342cfba475bd8d5c42eab3f957cfad28859f24ac8df2cd3` — exactly the `packedSha256`
`MANIFEST.json` records for it.

### The mirrored `MANIFEST.json` is one entry AHEAD of the committed one

The copy on R2 carries **567** objects; the copy committed here carries **566**. That is not drift, it is
a refresh that has not happened yet: this directory's `MANIFEST.json` was regenerated before
`default-rig.json.gz` was staged, so it records the weight file and not the rig. The uploaded copy adds
exactly one object, in the generator's own field shape and slot order, with the upstream digest taken
from `makehuman/data/rigs/default.mhskel` at the pinned commit:

```json
{ "path": "default-rig.json",
  "upstream": "makehuman/data/rigs/default.mhskel",
  "upstreamSha256": "99f179bce0aa850b45d4191a1d0d234c5851f881c057439470ded3bddf729a24",
  "upstreamBytes": 117790,
  "packedSha256": "a0497d95c2e8e41111c4ce5d5eea635941da62256062e936ac7c103578e11997",
  "packedBytes": 55188 }
```

The arithmetic is the check that this is the generator's own 567 and not a hand-made 567: adding it takes
`totals` to 567 files / 115,647,746 upstream / 43,473,324 packed — **115.65 MB → 43.47 MB**, which is
exactly the measured output the "Rebuilding the mirror" section above records. Re-running the stager and
refreshing the committed copy reconciles the two; until then the R2 copy is the complete one and this
paragraph is why.

Re-run it idempotently with rclone against R2's S3 endpoint. Nothing new is stored: R2's S3 access-key IS
the API token's id and the secret is SHA-256 of the token value, the same derivation
`scripts/release/r2-s3.mjs` uses.

```bash
TOKEN="${CLOUDFLARE_R2_API_TOKEN:?set CLOUDFLARE_R2_API_TOKEN}"
ID=$(curl -s https://api.cloudflare.com/client/v4/user/tokens/verify \
       -H "Authorization: Bearer $TOKEN" | python3 -c "import sys,json;print(json.load(sys.stdin)['result']['id'])")
export RCLONE_S3_PROVIDER=Cloudflare
export RCLONE_S3_ACCESS_KEY_ID=$ID
export RCLONE_S3_SECRET_ACCESS_KEY=$(printf '%s' "$TOKEN" | shasum -a 256 | cut -d' ' -f1)
export RCLONE_S3_ENDPOINT="https://${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com"
export RCLONE_CONFIG=/dev/null

rclone copy /tmp/mh-mirror/targets :s3:commandagi-public-assets/makehuman/hm08-v1/targets \
    --transfers 16 --checkers 16 --header-upload "Content-Type: application/octet-stream"
rclone copy /tmp/mh-mirror/basemesh-hm08.mhb :s3:commandagi-public-assets/makehuman/hm08-v1/ \
    --header-upload "Content-Type: application/octet-stream"
rclone copy /tmp/mh-mirror/default-weights.mhw1 :s3:commandagi-public-assets/makehuman/hm08-v1/ \
    --header-upload "Content-Type: application/octet-stream"
rclone copy /tmp/mh-mirror/default-rig.json :s3:commandagi-public-assets/makehuman/hm08-v1/ \
    --header-upload "Content-Type: application/json"
rclone copy /tmp/mh-mirror/MANIFEST.json :s3:commandagi-public-assets/makehuman/hm08-v1/ \
    --header-upload "Content-Type: application/json"
```

For a handful of objects rather than a whole re-mirror, `scripts/drive/lib/bucket.mjs` `putObject()` is
the house path and needs no rclone and no derived S3 credentials — it is the Cloudflare R2 REST API with
the token read from the `.env` cascade, which is how the two rig objects above were landed.

Every object's `packedSha256` must match what the bucket returns. A blob that differs from its digest is a
corpus built from a different upstream commit, which is the one failure this whole record exists to catch.

---

## `thorax-ribs.json.gz` — TotalSegmentator, CC-BY-4.0

The thorax detail channel is **not** MakeHuman data and is not CC0. It is derived from the
TotalSegmentator v2 dataset (Zenodo record 10047292), released under **CC BY 4.0**, which carries
`ct.nii.gz` and 117 per-structure segmentations for each of 1,228 CT studies.

> Wasserthal, J. et al. *TotalSegmentator: dataset with segmentations of 117 important anatomical
> structures in 1228 CT images.* Zenodo, <https://doi.org/10.5281/zenodo.10047292>. CC BY 4.0.

**What was taken, and from whom.** Twelve rib centrelines with an outward radius, in hm08's frame, from
subject **s1067**; and an attenuation law fitted over **s0310, s1157, s1070, s1067, s0365** — the five
female subjects of that cohort with the whole rib cage inside the field of view and no recorded
pathology. Selection criteria were fixed before anything was measured. The subject ids are recorded in
the artifact because the result is a chimera: hm08 is a CC0 morph fitted to nobody and the rib cage is
one named person's.

**Redistribution.** `docs/architecture/platform/HUMAN_BODY_ASSETS.md`'s vocabulary calls CC-BY-4.0 **`mirror`** — it
may be copied and shipped, including into a proprietary export, provided attribution travels with it.
That is the whole reason this source was chosen over BodyParts3D and Z-Anatomy, which are `share-alike`
and whose derivatives could never reach one. Attribution is this section plus the `source` block inside
the artifact itself, so it survives the file being copied somewhere this document is not.

**The skin surface is computed, not predicted.** TotalSegmentator's `body` task (`body`, `body_trunc`,
`body_extremities`, `skin`) is Apache-2.0 and would produce the outer surface, but the same archive
already carries the CT it would be run on, and at the air/tissue boundary the segmentation is a −300 HU
threshold rather than an inference. `tools/ct-volume.ts` computes it directly. That removes a model, its
error bar, and any question about which licence the surface arrived under, and it keeps the pairing
exact: rib and skin are two readings of one voxel grid of one person.

**Rebuild it with** `tools/bake-thorax-ribs.ts`; the command line is in that file's header. The CT
volumes are not committed — the archive is 23.5 GB and the bake reads whichever subjects it is pointed
at. Only the 12 KB result is in the tree.

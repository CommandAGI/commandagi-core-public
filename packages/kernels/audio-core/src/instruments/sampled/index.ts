// The kernel's sample sets: one file a set, written by `scripts/music/samples.mts build` from the recordings it
// names (docs/music.md § the sampled instruments). The sound files are in CommandAGI's Drive, not here.
import type { SampleSet } from "./types";
import { SETS } from "./sets";

export const SAMPLE_SETS = SETS satisfies Record<string, SampleSet>;
export type SampleSetName = keyof typeof SETS;
export const SAMPLE_SET_NAMES = Object.keys(SETS) as SampleSetName[];
export { SAMPLES_ADDRESS, type SampleSet, type SampleSource, type SampleZone } from "./types";

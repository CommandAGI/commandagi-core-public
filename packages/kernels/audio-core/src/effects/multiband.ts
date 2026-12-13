// The multiband compressor: the sound is split into bands (`dsp/crossover.ts`: the bands sum back flat), each band
// has its own compressor, and the bands are added. A loud bass then does not pull the voice down, and a harsh
// passage is held without dulling the rest.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Crossover } from "../dsp/crossover";
import { CompressorCore, type CompressorBand } from "./compressor";
import { num } from "./spec";

export interface MultibandSpec extends EffectSpec {
  kind: "multiband";
  /** The frequencies between the bands, rising. Default [120, 2000]: three bands. At most 5. */
  crossovers?: readonly number[];
  /** One compressor per band, lowest band first. A band with none has the defaults of `compressor`. */
  bands?: readonly CompressorBand[];
}

registerEffect("multiband", (spec, ctx): Effect => {
  const given = Array.isArray(spec.crossovers) ? (spec.crossovers as unknown[]) : [120, 2000];
  const frequencies = given
    .slice(0, 5)
    .map((hz) => num(hz, 1000, 20, ctx.sampleRate * 0.45))
    .sort((a, b) => a - b);
  const bands = Array.isArray(spec.bands) ? (spec.bands as CompressorBand[]) : [];
  const split = [new Crossover(frequencies, ctx.sampleRate), new Crossover(frequencies, ctx.sampleRate)];
  const count = frequencies.length + 1;
  const cores = Array.from({ length: count }, (_, b) => new CompressorCore(bands[b] ?? {}, ctx.sampleRate));
  const bandLeft = new Float64Array(count);
  const bandRight = new Float64Array(count);
  return {
    // The crossovers ring for a few periods of the lowest one.
    tail: Math.min(1, 4 / (frequencies[0] ?? 100)),
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        split[0]!.split(left[i]!, bandLeft);
        split[1]!.split(right[i]!, bandRight);
        let outLeft = 0;
        let outRight = 0;
        for (let b = 0; b < count; b++) {
          const gain = cores[b]!.gain(bandLeft[b]!, bandRight[b]!);
          outLeft += bandLeft[b]! * gain;
          outRight += bandRight[b]! * gain;
        }
        left[i] = outLeft;
        right[i] = outRight;
      }
      split[0]!.flush();
      split[1]!.flush();
      for (const core of cores) core.flush();
    },
  };
});

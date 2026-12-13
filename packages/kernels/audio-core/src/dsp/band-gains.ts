// A filter that has one gain in each of three bands (low, mid, high): a gain, a low shelf and a high shelf. A wall's
// absorption and a reverberator's decay are given per band, and this is the filter between the bands.
import { biquadCoefficients, biquadMagnitude, type BiquadCoefficients } from "../biquad";

export interface BandGains {
  gain: number;
  lowShelf: BiquadCoefficients;
  highShelf: BiquadCoefficients;
}

/** The three frequencies at which a band's gain is held: an octave under the low corner, the middle of the two
 *  corners, and an octave over the high corner. */
export function bandCentres(sampleRate: number, lowHz: number, highHz: number): [number, number, number] {
  return [lowHz / 2, Math.sqrt(lowHz * highHz), Math.min(highHz * 2, sampleRate * 0.4)];
}

/**
 * The filter whose gain is `lowDb`, `midDb` and `highDb` at the three band centres. `extraDb(hz)` is a loss the
 * signal path has besides this filter (a moving delay's interpolation): the fit takes it off, so the whole path
 * has the gains asked.
 */
export function fitBandGains(
  sampleRate: number,
  lowHz: number,
  highHz: number,
  lowDb: number,
  midDb: number,
  highDb: number,
  extraDb: (hz: number) => number = () => 0,
): BandGains {
  const centres = bandCentres(sampleRate, lowHz, highHz);
  const want = [lowDb, midDb, highDb];
  let gainDb = midDb;
  let lowShelfDb = lowDb - midDb;
  let highShelfDb = highDb - midDb;
  const db = (x: number) => 20 * Math.log10(x);
  let lowShelf = biquadCoefficients("lowshelf", sampleRate, lowHz, Math.SQRT1_2, lowShelfDb);
  let highShelf = biquadCoefficients("highshelf", sampleRate, highHz, Math.SQRT1_2, highShelfDb);
  // Each shelf leaks a little into the middle band, so the three gains are corrected by what is measured.
  for (let pass = 0; pass < 6; pass++) {
    const got = centres.map((hz) => gainDb + db(biquadMagnitude(lowShelf, sampleRate, hz)) + db(biquadMagnitude(highShelf, sampleRate, hz)) + extraDb(hz));
    const midError = want[1]! - got[1]!;
    gainDb += midError;
    lowShelfDb += want[0]! - got[0]! - midError;
    highShelfDb += want[2]! - got[2]! - midError;
    lowShelf = biquadCoefficients("lowshelf", sampleRate, lowHz, Math.SQRT1_2, lowShelfDb);
    highShelf = biquadCoefficients("highshelf", sampleRate, highHz, Math.SQRT1_2, highShelfDb);
  }
  return { gain: 10 ** (gainDb / 20), lowShelf, highShelf };
}

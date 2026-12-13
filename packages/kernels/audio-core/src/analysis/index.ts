// The analysis of a recording. Every function is pure: from PCM, or from an earlier result. Times are seconds,
// pitches are MIDI numbers (fractions allowed), levels are dB. docs/music.md § the analysis says each method.
export { stft, istft, frameTime, binHz, type Stft, type StftOptions } from "../dsp/stft";
export { cqt, cqtBinHz, cqtBinPitch, type Cqt, type CqtOptions } from "../dsp/cqt";
export { melSpectrogram, tuning, chroma, spectralFeatures, type MelSpectrogram, type Tuning, type Chroma, type SpectralFeatures, type FrameOptions } from "./spectra";
export { onsets, onsetEnvelope, type Onset, type OnsetEnvelope, type OnsetMethod, type OnsetOptions } from "./onsets";
export { tempo, beats, swing, barOf, type Tempo, type Beats, type Swing, type SwingSlot, type TempoOptions } from "./beats";
export { f0, multiPitch, notes, velocityOf, type F0Track, type F0Options, type MultiPitch, type MultiPitchOptions, type PitchFrame, type AnalyzedNote, type NoteOptions } from "./pitch";
export { key, chords, type Key, type KeyEstimate, type KeySpan, type KeyOptions, type KeyProfile, type Chord, type ChordQuality, type ChordOptions } from "./harmony";
export { hpss, percussiveShare, type Hpss, type HpssOptions } from "./hpss";
export { partials, resynthesize, timbreOf, groupByTimbre, type PartialsModel, type PartialPoint, type PartialsOptions, type Timbre, type TimbreGroup } from "./partials";
export { toneShape, toneDistance, partialDb, levelDb, TONE_TIMES, TONE_SPANS, TONE_BAND_EDGES, type ToneShape, type ToneDistance, type ToneOptions } from "./tone";
export { structure, type Structure, type Section, type StructureOptions } from "./structure";
export { analyze, loudness, type Analysis, type AnalyzeOptions, type AnalysisArray, type LoudnessCurve } from "./analyze";
export { compare, stereoImage, type Comparison, type CompareOptions, type CompareRow, type CompareKind, type StereoBand } from "./compare";
export { octaveBands, pitchName, pitchClassName, type Band } from "./common";
export { edgesOf, type Edges } from "./edges";

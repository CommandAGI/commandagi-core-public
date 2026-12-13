// The effects, the room and the master chain. Loading this file registers every effect kind.
import "./autopan";
import "./autotune";
import "./bitcrush";
import "./chorus";
import "./clipper";
import "./compressor";
import "./convolve";
import "./dc-block";
import "./declick";
import "./deesser";
import "./dehum";
import "./delay";
import "./denoise";
import "./duck";
import "./dynamic-eq";
import "./eq";
import "./exciter";
import "./expander";
import "./filter";
import "./flanger";
import "./frequency-shift";
import "./gain";
import "./gate";
import "./granular";
import "./haas";
import "./harmonizer";
import "./limiter";
import "./lofi";
import "./loudness-match";
import "./multiband";
import "./pan";
import "./phaser";
import "./pitch-shift";
import "./polarity";
import "./reverb";
import "./reverse";
import "./ring-mod";
import "./rotary";
import "./saturate";
import "./shimmer";
import "./spectral-freeze";
import "./stutter";
import "./tape-stop";
import "./transient";
import "./tremolo";
import "./upward-compressor";
import "./vibrato";
import "./vocoder";
import "./waveshape";
import "./voice";
import "./width";

export * from "./loudness";
export * from "./room";
export * from "./master";
export type { AutopanSpec } from "./autopan";
export type { AutotuneSpec } from "./autotune";
export type { BitcrushSpec } from "./bitcrush";
export type { ChorusSpec } from "./chorus";
export type { ClipperSpec } from "./clipper";
export type { CompressorBand, CompressorSpec } from "./compressor";
export type { ConvolveSpec } from "./convolve";
export type { DcBlockSpec } from "./dc-block";
export type { DeclickSpec } from "./declick";
export type { DeesserSpec } from "./deesser";
export type { DehumSpec } from "./dehum";
export type { DelaySpec } from "./delay";
export type { DenoiseSpec } from "./denoise";
export type { DuckSpec } from "./duck";
export type { DynamicEqBand, DynamicEqBandType, DynamicEqSpec } from "./dynamic-eq";
export { eqResponseDb, type EqBand, type EqBandType, type EqSpec } from "./eq";
export type { ExciterSpec } from "./exciter";
export type { ExpanderSpec } from "./expander";
export type { FilterMode, FilterSpec } from "./filter";
export type { FlangerSpec } from "./flanger";
export type { FrequencyShiftSpec } from "./frequency-shift";
export type { GainSpec } from "./gain";
export type { GateSpec } from "./gate";
export type { GranularSpec } from "./granular";
export type { HaasSpec } from "./haas";
export type { HarmonizerSpec } from "./harmonizer";
export type { LimiterSpec } from "./limiter";
export type { LofiSpec } from "./lofi";
export type { LoudnessMatchSpec } from "./loudness-match";
export type { MultibandSpec } from "./multiband";
export type { PanSpec } from "./pan";
export type { PhaserSpec } from "./phaser";
export type { PitchShiftSpec } from "./pitch-shift";
export type { PolaritySpec } from "./polarity";
export { REVERB_PRESETS, type ReverbPreset, type ReverbSpec } from "./reverb";
export type { ReverseSpec } from "./reverse";
export type { RingModSpec } from "./ring-mod";
export type { RotarySpec } from "./rotary";
export type { SaturateSpec, SaturationCurve } from "./saturate";
export type { ShimmerSpec } from "./shimmer";
export type { SpectralFreezeSpec } from "./spectral-freeze";
export type { StutterSpec } from "./stutter";
export type { TapeStopSpec } from "./tape-stop";
export type { TransientSpec } from "./transient";
export type { TremoloSpec } from "./tremolo";
export type { UpwardCompressorSpec } from "./upward-compressor";
export type { VibratoSpec } from "./vibrato";
export type { VocoderSpec } from "./vocoder";
export type { WaveshapeSpec } from "./waveshape";
export type { WidthBand, WidthSpec } from "./width";
export { voiceOptions, type VoiceSpec } from "./voice";
export type { LfoShape } from "./modulation";

import type { AutopanSpec } from "./autopan";
import type { AutotuneSpec } from "./autotune";
import type { BitcrushSpec } from "./bitcrush";
import type { ChorusSpec } from "./chorus";
import type { ClipperSpec } from "./clipper";
import type { CompressorSpec } from "./compressor";
import type { ConvolveSpec } from "./convolve";
import type { DcBlockSpec } from "./dc-block";
import type { DeclickSpec } from "./declick";
import type { DeesserSpec } from "./deesser";
import type { DehumSpec } from "./dehum";
import type { DelaySpec } from "./delay";
import type { DenoiseSpec } from "./denoise";
import type { DuckSpec } from "./duck";
import type { DynamicEqSpec } from "./dynamic-eq";
import type { EqSpec } from "./eq";
import type { ExciterSpec } from "./exciter";
import type { ExpanderSpec } from "./expander";
import type { FilterSpec } from "./filter";
import type { FlangerSpec } from "./flanger";
import type { FrequencyShiftSpec } from "./frequency-shift";
import type { GainSpec } from "./gain";
import type { GateSpec } from "./gate";
import type { GranularSpec } from "./granular";
import type { HaasSpec } from "./haas";
import type { HarmonizerSpec } from "./harmonizer";
import type { LimiterSpec } from "./limiter";
import type { LofiSpec } from "./lofi";
import type { LoudnessMatchSpec } from "./loudness-match";
import type { MultibandSpec } from "./multiband";
import type { PanSpec } from "./pan";
import type { PhaserSpec } from "./phaser";
import type { PitchShiftSpec } from "./pitch-shift";
import type { PolaritySpec } from "./polarity";
import type { ReverbSpec } from "./reverb";
import type { ReverseSpec } from "./reverse";
import type { RingModSpec } from "./ring-mod";
import type { RotarySpec } from "./rotary";
import type { SaturateSpec } from "./saturate";
import type { ShimmerSpec } from "./shimmer";
import type { SpectralFreezeSpec } from "./spectral-freeze";
import type { StutterSpec } from "./stutter";
import type { TapeStopSpec } from "./tape-stop";
import type { TransientSpec } from "./transient";
import type { TremoloSpec } from "./tremolo";
import type { UpwardCompressorSpec } from "./upward-compressor";
import type { VibratoSpec } from "./vibrato";
import type { VocoderSpec } from "./vocoder";
import type { WaveshapeSpec } from "./waveshape";
import type { VoiceSpec } from "./voice";
import type { WidthSpec } from "./width";

/** The spec of every effect kind of this folder: what a song's code may write in an `effects` list. */
export type KnownEffectSpec =
  | AutopanSpec
  | AutotuneSpec
  | BitcrushSpec
  | ChorusSpec
  | ClipperSpec
  | CompressorSpec
  | ConvolveSpec
  | DcBlockSpec
  | DeclickSpec
  | DeesserSpec
  | DehumSpec
  | DelaySpec
  | DenoiseSpec
  | DuckSpec
  | DynamicEqSpec
  | EqSpec
  | ExciterSpec
  | ExpanderSpec
  | FilterSpec
  | FlangerSpec
  | FrequencyShiftSpec
  | GainSpec
  | GateSpec
  | GranularSpec
  | HaasSpec
  | HarmonizerSpec
  | LimiterSpec
  | LofiSpec
  | LoudnessMatchSpec
  | MultibandSpec
  | PanSpec
  | PhaserSpec
  | PitchShiftSpec
  | PolaritySpec
  | ReverbSpec
  | ReverseSpec
  | RingModSpec
  | RotarySpec
  | SaturateSpec
  | ShimmerSpec
  | SpectralFreezeSpec
  | StutterSpec
  | TapeStopSpec
  | TransientSpec
  | TremoloSpec
  | UpwardCompressorSpec
  | VibratoSpec
  | VocoderSpec
  | WaveshapeSpec
  | (VoiceSpec & { kind: "voiceRemove" | "voiceIsolate" })
  | WidthSpec;

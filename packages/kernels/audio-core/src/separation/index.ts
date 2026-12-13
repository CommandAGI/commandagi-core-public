// Source separation: a recording's voice, drums, bass and the rest, by a trained model where one is given, and by
// classical signal processing (docs/music.md § separation). The effects `voiceRemove` and `voiceIsolate` are in ../effects/voice.ts.
export { separate, STEMS, type SeparateOptions, type Stem } from "./separate";
export type { SeparationMethod } from "./engine";
export { MODEL_BINS, MODEL_HOP, MODEL_RATE, MODEL_SIZE, ModelStream, STREAM_PLANS, asStems, modelSeparator, modelStems, modelVoice, planLookahead, shares, stemShares, twoRenders, type Separator, type ShareStream, type StemsModel, type StreamPlan, type VoiceModel } from "./model";

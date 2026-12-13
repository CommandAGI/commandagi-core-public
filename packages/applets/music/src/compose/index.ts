// The composition and performance layer of a song: a score (structure) → `perform` → a performance (sound's
// boundary, `@commandagi/audio-core/performance`). `describe` reads a score without sound. docs/music.md § the song.

export type * from "./score";
export { playerRange } from "./score";
export { ELEMENTS, TRANSFORMS, catalogueMarkdown, type ElementSpec, type FieldSpec } from "./catalogue";
export { RULES, FAMILY_RULES, FAMILY_NEVER, rulesFor, ensembleRules, type RuleName, type RuleSpec, type Rules } from "./rules";
export { STYLES, styleOf, type Style } from "./styles";
export { PATTERNS, DRUM_PITCH, type DrumPattern } from "./patterns";
export { expand, type Expanded, type XBar, type XChord, type XNote, type XPhrase, type XSection } from "./expand";
export { perform, performExpanded, timeMapOf, type PerformOptions } from "./perform";
export { describe, describeExpanded, describeText, type Description, type DescribeOptions } from "./describe";
export { tensionCurve, harmonicTension, roughness, melodicSurprise, syncopation, parseTension, TENSION_WEIGHTS, type TensionPoint } from "./tension";
export { checkCounterpoint, writeCounterpoint, type Finding, type RuleCode, type LineNote } from "./counterpoint";
export { realizeLines, realizeComp, parallels, DEFAULT_COSTS, type VoiceLeadingCosts } from "./voicing";
export { applyChain, applyTransform, transformText } from "./motif";
export { parseNotes, type MNote, type Mark } from "./notes";
export { parseDynamics, dynamicsAt, DYNAMIC_LEVELS } from "./dynamics";
export { parseChord, parseChordSymbol, parseRoman, parseHarmony, chordScale, chordNames, type Chord } from "./theory-chords";
export { parseKey, parsePitch, parseInterval, keyName, degreeToMidi, midiToDegree, spellMidi, SCALES, type Key, type Pitch } from "./theory";
export { parseMeter, metricWeight, type Meter } from "./theory-meter";

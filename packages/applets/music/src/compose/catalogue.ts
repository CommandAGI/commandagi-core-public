// The elements of a song's structure, as data: one entry for each node of `Score` (score.ts). The mapping of a
// `.mus.tsx` file onto a score (`../song-score.ts`; the SDK's `SONG_STRUCTURE` is held to this list by a test) and the
// table in docs/music.md both read this list, so they cannot disagree. Every field is an attribute of its element.

export interface FieldSpec {
  name: string;
  /** `text` is one of the three text grammars; its `grammar` names which. */
  type: "string" | "number" | "boolean" | "text" | "object" | "list";
  grammar?: "notes" | "harmony" | "dynamics" | "tension" | "place" | "bars" | "key" | "meter" | "form" | "steps";
  required?: boolean;
  meaning: string;
}

export interface ElementSpec {
  /** The element's tag. */
  element: string;
  /** The elements it is written in. */
  within: readonly string[];
  /** The field of `Score` that holds it in its parent (`sections`, `voices`, `content`…). */
  field: string;
  /** For an element of a voice's content: the value of its `type`. */
  type?: string;
  meaning: string;
  fields: readonly FieldSpec[];
}

const at: FieldSpec = { name: "at", type: "text", grammar: "place", meaning: "Where it starts in the section (`7`, `8.3`). Default: where the item before it ends." };
const bars: FieldSpec = { name: "bars", type: "number", meaning: "How many bars it lasts. Default: to the end of the section." };
const transform: FieldSpec = { name: "transform", type: "list", meaning: "A chain of transformations (`TRANSFORMS`), applied in order." };

export const ELEMENTS: readonly ElementSpec[] = [
  {
    element: "song",
    within: [],
    field: "",
    meaning: "The song. With a `key` and sections it is a score; with tracks of clips it is the note-by-note form.",
    fields: [
      { name: "name", type: "string", meaning: "The song's name." },
      { name: "key", type: "text", grammar: "key", required: true, meaning: "`D minor`, `Bb`, `F# dorian`." },
      { name: "meter", type: "text", grammar: "meter", required: true, meaning: "`3/4`, `6/8`, `2+2+3/8`." },
      { name: "tempo", type: "number", required: true, meaning: "Pulses a minute; the pulse is the meter's." },
      { name: "style", type: "string", meaning: "A style by name. It gives defaults; the song's own fields replace them." },
      { name: "seed", type: "number", meaning: "The seed of every random choice." },
      { name: "form", type: "text", grammar: "form", meaning: "The order of the sections by name (`A A B A`). Default: as declared." },
      { name: "rules", type: "object", meaning: "Quantities of the performance rules (`RULES`), for every player." },
      { name: "tuningHz", type: "number", meaning: "Hz of A4. Default 440." },
    ],
  },
  {
    element: "player",
    within: ["song"],
    field: "players",
    meaning: "Somebody who plays: a family, a range and a place in the room. It holds its `<instrument>`, its effects and its `<send>`s.",
    fields: [
      { name: "name", type: "string", required: true, meaning: "The name voices use." },
      { name: "family", type: "string", required: true, meaning: "`strings`, `woodwind`, `brass`, `voice`, `keyboard`, `plucked`, `percussion`, `drums`, `synth`: it sets how marks become sound." },
      { name: "range", type: "list", meaning: "Lowest and highest pitch (`[\"G3\", \"A7\"]`)." },
      { name: "place", type: "object", meaning: "`{ azimuth, distance, width }` in the room." },
      { name: "desks", type: "number", meaning: "How many players play the part together." },
      { name: "rules", type: "object", meaning: "Quantities of the performance rules for this player." },
      { name: "gainDb", type: "number", meaning: "The part's gain." },
    ],
  },
  {
    element: "instrument",
    within: ["player", "track"],
    field: "instrument",
    meaning: "The sound kernel's instrument: a preset by name, a kind with its own fields, or a preset with fields changed. Passed to the kernel.",
    fields: [
      { name: "kind", type: "string", meaning: "`string`, `modal`, `wind`, `additive`, `fm`, `subtractive`, `sampler` or `drums`." },
      { name: "preset", type: "string", meaning: "A preset of the kernel (`violin`, `grandPiano`, `marimba` …). The other fields replace the preset's." },
    ],
  },
  {
    element: "send",
    within: ["player", "track", "bus"],
    field: "sends",
    meaning: "A share of the part's sound to a bus.",
    fields: [
      { name: "bus", type: "string", required: true, meaning: "The bus's name." },
      { name: "gainDb", type: "number", meaning: "The level of the send. Default 0." },
    ],
  },
  {
    element: "bus",
    within: ["song"],
    field: "buses",
    meaning: "A sum of parts with effects of its own (a shared reverb). It holds its effects and its `<send>`s.",
    fields: [
      { name: "name", type: "string", required: true, meaning: "The name a `<send>` and an `out` give." },
      { name: "gainDb", type: "number", meaning: "The bus's gain." },
      { name: "pan", type: "number", meaning: "-1 left to 1 right." },
      { name: "out", type: "string", meaning: "The bus it feeds. Default: the master." },
    ],
  },
  {
    element: "motif",
    within: ["song"],
    field: "motifs",
    meaning: "A musical idea declared once: rhythm and scale degrees (or pitches), with articulation.",
    fields: [
      { name: "name", type: "string", required: true, meaning: "The name a `<use>` gives." },
      { name: "notes", type: "text", grammar: "notes", required: true, meaning: "The note line." },
    ],
  },
  {
    element: "groove",
    within: ["song", "section"],
    field: "groove",
    meaning: "Where each subdivision sits against the grid, and how loud it is.",
    fields: [
      { name: "swing", type: "number", meaning: "Long to short of each pair of units: 1 straight, 2 triplet swing." },
      { name: "unit", type: "number", meaning: "The subdivision that swings, in pulses (0.5 eighths, 0.25 sixteenths)." },
      { name: "narrows", type: "boolean", meaning: "The swing ratio falls toward 1 as the tempo rises above 120." },
      { name: "offsets", type: "list", meaning: "Offsets of the equal steps of one cycle, in fractions of a step (positive is late)." },
      { name: "accents", type: "list", meaning: "dB added on the equal steps of one cycle." },
      { name: "bars", type: "number", meaning: "The cycle's length in bars (a clave is 2). Default: one pulse." },
    ],
  },
  {
    element: "section",
    within: ["song"],
    field: "sections",
    meaning: "A part of the form: bars with a harmony, voices and phrasing.",
    fields: [
      { name: "name", type: "string", required: true, meaning: "The name the form and `like` use." },
      { name: "like", type: "string", meaning: "Another section: this one is that one with the fields given here in place of its own." },
      { name: "bars", type: "number", meaning: "Bars of the body." },
      { name: "key", type: "text", grammar: "key", meaning: "The key from here." },
      { name: "meter", type: "text", grammar: "meter", meaning: "The meter from here." },
      { name: "tempo", type: "number", meaning: "The tempo from here." },
      { name: "harmony", type: "text", grammar: "harmony", meaning: "Chords, one cell a bar: `i | iv6 | V7 | i`." },
      { name: "pickup", type: "number", meaning: "Quarter notes of upbeat before the first bar." },
      { name: "repeat", type: "number", meaning: "How many times it is played." },
      { name: "tension", type: "text", grammar: "tension", meaning: "The tension it intends, 0..1 (`0.3 0.8@6 0.4`)." },
      { name: "dynamics", type: "text", grammar: "dynamics", meaning: "Dynamics over the section, where no phrase says." },
    ],
  },
  {
    element: "ending",
    within: ["section"],
    field: "endings",
    meaning: "Bars played after the body on the named passes of a repeat (first and second endings).",
    fields: [
      { name: "pass", type: "number", required: true, meaning: "The pass, from 1, or a list of passes." },
      { name: "bars", type: "number", required: true, meaning: "Its length." },
      { name: "harmony", type: "text", grammar: "harmony", meaning: "Its chords." },
    ],
  },
  {
    element: "tempo",
    within: ["section"],
    field: "tempoChanges",
    meaning: "A change of tempo, with its shape.",
    fields: [
      { name: "at", type: "text", grammar: "place", required: true, meaning: "Where it starts." },
      { name: "to", type: "number", required: true, meaning: "The new tempo." },
      { name: "over", type: "number", meaning: "Quarter notes the change takes. None: at once." },
      { name: "shape", type: "string", meaning: "`linear`, `ritardando` or `accelerando` (the runner's curve)." },
    ],
  },
  {
    element: "phrase",
    within: ["section"],
    field: "phrases",
    meaning: "A span played as one gesture: it has the arch, the breath at its end, and its dynamics.",
    fields: [
      { name: "bars", type: "text", grammar: "bars", required: true, meaning: "`1-4`, bars of the section." },
      { name: "dynamics", type: "text", grammar: "dynamics", meaning: "`p < f > p`: marks spread over the phrase, hairpins between them." },
      { name: "players", type: "list", meaning: "The players it is for. Default: all." },
    ],
  },
  {
    element: "voice",
    within: ["section", "ending"],
    field: "voices",
    meaning: "One line of a section, played by a player.",
    fields: [
      { name: "player", type: "string", required: true, meaning: "Who plays it." },
      { name: "name", type: "string", meaning: "Default: the player's name." },
      { name: "octave", type: "number", meaning: "The octave of the tonic that degree 1 means." },
      { name: "range", type: "list", meaning: "The part of the player's range this voice keeps to." },
      { name: "role", type: "string", meaning: "`melody`, `bass`, `inner`, `comp` or `drums`." },
      transform,
    ],
  },
  {
    element: "notes",
    within: ["voice"],
    field: "content",
    type: "notes",
    meaning: "Notes written out.",
    fields: [at, { name: "line", type: "text", grammar: "notes", required: true, meaning: "The note line." }, transform],
  },
  {
    element: "use",
    within: ["voice"],
    field: "content",
    type: "use",
    meaning: "A motif, with the chain of transformations that develops it.",
    fields: [at, { name: "motif", type: "string", required: true, meaning: "The motif's name." }, transform, { name: "times", type: "number", meaning: "Played this many times in a row." }],
  },
  {
    element: "rest",
    within: ["voice"],
    field: "content",
    type: "rest",
    meaning: "Silence.",
    fields: [at, { name: "bars", type: "number", meaning: "Bars of silence." }, { name: "beats", type: "number", meaning: "Quarter notes of silence." }],
  },
  {
    element: "harmonize",
    within: ["voice"],
    field: "content",
    type: "harmonize",
    meaning: "One line of the harmony, found by the voice-leading search with the other voices of the same `of`.",
    fields: [at, { name: "part", type: "number", required: true, meaning: "Which line, 1 the lowest." }, { name: "of", type: "number", required: true, meaning: "How many lines the harmony is realized for." }, { name: "under", type: "string", meaning: "A written voice that lies over these lines (the melody): they are led under it." }, bars],
  },
  {
    element: "accompany",
    within: ["voice"],
    field: "content",
    type: "accompany",
    meaning: "The harmony played as a named pattern.",
    fields: [
      at,
      { name: "pattern", type: "string", required: true, meaning: "`block`, `alberti`, `arpeggio`, `walking`, `roots`, `swing-comp`, `bossa-comp`, `bossa-bass`, `stride`." },
      { name: "voices", type: "number", meaning: "Notes in each chord." },
      { name: "voicing", type: "string", meaning: "`close`, `open`, `drop2` or `rootless`." },
      bars,
    ],
  },
  {
    element: "counterpoint",
    within: ["voice"],
    field: "content",
    type: "counterpoint",
    meaning: "A line written against another voice under the rules of counterpoint.",
    fields: [
      at,
      { name: "against", type: "string", required: true, meaning: "The voice it is written against." },
      { name: "species", type: "string", required: true, meaning: "1 to 5, or `free`." },
      { name: "above", type: "boolean", meaning: "Above the other voice (the default) or below it." },
      bars,
    ],
  },
  {
    element: "drums",
    within: ["voice"],
    field: "content",
    type: "drums",
    meaning: "A drum pattern by voice of the kit, in steps: `x` hit, `X` accent, `g` ghost, `f` flam, `o` open hat, `.` nothing.",
    fields: [
      at,
      { name: "pattern", type: "string", meaning: "A pattern of the style by name." },
      { name: "kit", type: "object", meaning: "Steps for each voice (`kick`, `snare`, `hat`, `ride`, `crash`, `tom1`, `tom2`, `tom3`, `rim`, `clap`, `shaker`)." },
      { name: "per", type: "number", meaning: "Bars one pass of the pattern covers." },
      { name: "fill", type: "object", meaning: "`true` for the style's fill in the last bar, or the kit's steps for that bar." },
      bars,
    ],
  },
  {
    element: "room",
    within: ["song"],
    field: "room",
    meaning: "The one acoustic space the players share. Passed to the kernel.",
    fields: [
      { name: "size", type: "list", required: true, meaning: "Width, depth, height in metres." },
      { name: "rt60", type: "object", required: true, meaning: "Seconds for the reverberation to fall 60 dB: `{ low, mid, high }`." },
      { name: "level", type: "number", meaning: "0..1, how much of the room is heard." },
    ],
  },
  {
    element: "master",
    within: ["song"],
    field: "master",
    meaning: "The master chain: it holds its effects in order. Passed to the kernel.",
    fields: [
      { name: "targetLufs", type: "number", meaning: "The integrated loudness of the render." },
      { name: "ceilingDb", type: "number", meaning: "The true-peak ceiling." },
    ],
  },
];

/** The steps of a motif's development (`Transform` in score.ts). */
export const TRANSFORMS: readonly { op: string; fields: string; meaning: string }[] = [
  { op: "transpose", fields: "steps or semitones", meaning: "Move it by scale steps (it stays in the key) or by semitones (it keeps its exact intervals)." },
  { op: "invert", fields: "around?", meaning: "Turn each interval upside down, in the scale, around its first note or the degree `around`." },
  { op: "retrograde", fields: "", meaning: "Play it backward." },
  { op: "augment", fields: "factor?", meaning: "Make every note `factor` times longer (2)." },
  { op: "diminish", fields: "factor?", meaning: "Make every note `factor` times shorter (2)." },
  { op: "displace", fields: "beats", meaning: "Start it later by a rest, and cut its end by as much: the same notes on other parts of the bar." },
  { op: "fragment", fields: "from?, count", meaning: "Take `count` notes from note `from` (0)." },
  { op: "sequence", fields: "times, step", meaning: "Repeat it `times` times, each `step` scale steps from the one before." },
  { op: "ornament", fields: "figure, at?, lower?", meaning: "Decorate the notes `at` (all when not given): `neighbour`, `passing`, `turn`, `trill`, `mordent`." },
  { op: "fit", fields: "", meaning: "Move each note on a strong beat that is not a chord note to the nearest chord note that keeps the contour." },
  { op: "expand", fields: "factor", meaning: "Multiply each interval from the first note by `factor`." },
];

/** The catalogue as a Markdown table (docs/music.md § the song is written from it). */
export function catalogueMarkdown(): string {
  const rows = ELEMENTS.map((e) => {
    const fields = e.fields.map((f) => (f.required ? `**${f.name}**` : f.name)).join(", ") + (e.element === "instrument" ? ", the kind's own fields" : "");
    return `| \`<${e.element}>\` | ${e.within.map((w) => `\`<${w}>\``).join(", ") || "the file"} | ${fields} | ${e.meaning} |`;
  });
  return ["| element | in | fields (required in bold) | what it is |", "| --- | --- | --- | --- |", ...rows].join("\n");
}

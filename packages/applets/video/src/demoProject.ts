/**
 * **The public video demo** — a dense, finished-looking edit, for the marketing surface to show and
 * for a visitor to open and take a copy of.
 *
 * WHY IT IS AUTHORED AT ALL. Every other demo document is built by a product template
 * (`HUMAN_BODY_TEMPLATES`, `CHEMISTRY_TEMPLATES`, `seedGeoTemplate`) — the seeder never authors
 * content, so a schema change reaches the demo on the next run instead of leaving it quietly wrong.
 * Video has no template: a new `.vid.tsx` is an empty timeline, correctly. So this composes the
 * editor's OWN factories (`createProject`, `createTextClip`, `createShapeClip`, …) rather than
 * hand-writing clip literals, which keeps the same property — a field added to `Clip` arrives here
 * with a default, and a field removed breaks the build rather than the document.
 *
 * WHY IT LOOKS LIKE THIS. Its job is to say *this is a real editor doing real work* at a glance, in a
 * marketing tile and behind marketing copy where the reader will never study it. That means DENSITY
 * and MOTION: six tracks, fifty-odd clips at staggered starts, transitions on most leading edges,
 * an in/out animation on nearly everything, stacked effects, and chapter markers. At any given
 * playhead position something is moving, which is the whole argument.
 *
 * NO MEDIA. Every clip kind here — text, shape, adjustment, midi — is synthetic and carries its own
 * content, so the document is pure JSON with no `assets/` blobs and nothing to upload. An audio or
 * video clip would need a `MediaAsset`, which would mean shipping media bytes into the public bucket
 * and keeping them licensed; the midi tracks carry the score instead.
 *
 * DETERMINISTIC IDS. The factories mint random ids, which would make every re-seed rewrite every
 * byte of the package for no change. Ids are reassigned from the structure, so re-running the seeder
 * is a no-op unless the composition actually changed.
 */
import {
  createAdjustmentClip,
  createMidiClip,
  createProject,
  createShapeClip,
  createTextClip,
  createTrack,
  type Clip,
  type EffectType,
  type MidiNote,
  type Project,
  type Track,
  type TrackKind,
  type TransitionKind,
} from "./index";

/**
 * The words the demo cut puts on screen and on its timeline markers, in the viewer's language.
 *
 * `title` is TEXT BURNED INTO THE FRAME and `name` is the marker a person scrubs to, so both are read
 * rather than matched — unlike the beat's timing and plate count, which are the edit itself and stay
 * in {@link BEATS}. The last beat's title is the product name and is not in this type: `CommandAGI`
 * ships as itself in every locale (`INVARIANT_TERMS`).
 */
export interface DemoVideoLabels {
  projectName: string;
  beat: readonly [string, string, string, string, string];
  title: readonly [string, string, string, string, string];
}

/** The cut's shape. Each beat is a section of the timeline with its own material and its own marker. */
const BEATS = [
  { at: 0, plates: 3 },
  { at: 7.5, plates: 4 },
  { at: 17, plates: 4 },
  { at: 27.5, plates: 3 },
  { at: 35, plates: 2 },
] as const;

/** Cycled so no two adjacent cuts share an edge treatment — an edit where every cut is a dissolve
 *  reads as a slideshow, which is the failure mode this document exists to avoid. */
const EDGES: TransitionKind[] = [
  "crossDissolve",
  "pushLeft",
  "wipeLeft",
  "zoomBlur",
  "iris",
  "slideUp",
  "diagonalWipe",
  "clockWipe",
  "glitch",
  "barnDoors",
];

/**
 * Neutral, but SEPARATED. The house language is monochrome and a background clip is grayscaled on the
 * way to the page anyway — but these are the base layer of every frame, so consecutive plates have to
 * read as different shots.
 *
 * They were #2b2b28…#82827b, on a #0a0a09 sequence background: the darkest plates were within a few
 * values of the frame itself, so the preview opened BLACK and the first beat of the cut was invisible.
 * A demo whose whole argument is density cannot open on an empty frame. The spread now runs from a
 * mid grey to nearly white and each step is a visible cut.
 */
const PLATE_FILLS = ["#5c5c56", "#8e8e86", "#c3c3bb", "#6e6e67", "#a5a59d", "#dcdcd4"];

const GRADES: { type: EffectType; params: Record<string, number> }[] = [
  { type: "brightnessContrast", params: { brightness: 0.04, contrast: 0.12 } },
  { type: "vignette", params: { amount: 0.34, radius: 0.72 } },
  { type: "glow", params: { amount: 0.18, radius: 0.4 } },
  { type: "sharpen", params: { amount: 0.25 } },
  { type: "chromaticAberration", params: { amount: 0.12 } },
  { type: "grayscale", params: { amount: 0.3 } },
];

const OVERLAY_GLYPHS: {
  kind: "rect" | "ellipse" | "triangle" | "arrow" | "star";
  content: string;
}[] = [
  { kind: "rect", content: "" },
  { kind: "ellipse", content: "" },
  { kind: "arrow", content: "" },
  { kind: "triangle", content: "" },
  { kind: "rect", content: "" },
  { kind: "ellipse", content: "" },
];

const ANIM_IN = ["rise", "slideL", "pop", "fade", "slideU", "spin"] as const;
const ANIM_OUT = ["fade", "slideR", "pop", "slideD"] as const;

/** A short arpeggiated figure, so the midi lanes carry visible note blocks rather than empty bars. */
function figure(root: number, count: number, spread: number): MidiNote[] {
  const steps = [0, 3, 7, 10, 12, 10, 7, 3];
  return Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    pitch: root + (steps[i % steps.length] ?? 0),
    start: Number((i * spread).toFixed(4)),
    duration: Number((spread * 0.82).toFixed(4)),
    velocity: Number((0.6 + ((i * 7) % 5) * 0.07).toFixed(3)),
  }));
}

function track(kind: TrackKind, name: string, id: string, height: number): Track {
  return { ...createTrack(kind, name), id, height };
}

/**
 * The demo edit. Deliberately not a template a user inherits — `/app/new/video` is still an empty
 * timeline. This is one specific published document.
 */
export function createDemoVideoProject(
  labels: DemoVideoLabels,
  name = labels.projectName,
): Project {
  const base = createProject(name);
  const project: Project = {
    ...base,
    id: "proj_demo_launch_cut",
    name,
    // A near-black frame behind mid-grey plates is what made the preview read as empty. Keeping the
    // background dark is right — it is what a letterboxed frame looks like — but the plates now carry
    // the tone, and `fitMode: "fill"` means they cover it rather than sit in it.
    settings: { ...base.settings, width: 1920, height: 1080, fps: 30, background: "#141412" },
    createdAt: Date.UTC(2026, 6, 29),
    updatedAt: Date.UTC(2026, 6, 29),
    tracks: [],
  };

  const titles = track("video", "V4 · Titles", "trk_titles", 68);
  const overlays = track("video", "V3 · Overlays", "trk_overlays", 64);
  const grade = track("video", "V2 · Grade", "trk_grade", 52);
  const plates = track("video", "V1 · Plates", "trk_plates", 84);
  const score = track("midi", "M1 · Score", "trk_score", 72);
  const pulse = track("midi", "M2 · Pulse", "trk_pulse", 60);

  let edge = 0;
  const nextEdge = (): TransitionKind => EDGES[edge++ % EDGES.length]!;

  let plateIndex = 0;
  let overlayIndex = 0;

  BEATS.forEach((beat, b) => {
    const beatName = labels.beat[b]!;
    const beatTitle = labels.title[b]!;
    // ── V1: the plates. The base layer of the cut, back to back with a transition on every edge.
    let cursor = beat.at;
    const span = (BEATS[b + 1]?.at ?? 42) - beat.at;
    const each = span / beat.plates;
    for (let i = 0; i < beat.plates; i++) {
      const clip = createShapeClip(
        plates.id,
        Number(cursor.toFixed(3)),
        {
          kind: "rect",
          content: "",
          fill: PLATE_FILLS[plateIndex % PLATE_FILLS.length]!,
          stroke: "#00000000",
          strokeWidth: 0,
        },
        Number((each * 1.04).toFixed(3)),
      );
      clip.id = `clip_plate_${plateIndex}`;
      clip.name = `${beatName} ${i + 1}`;
      clip.fitMode = "fill";
      clip.transitionIn = { kind: nextEdge(), duration: 0.42 };
      // A slow push on every plate: a still frame of a still plate is the one thing a background
      // cannot be, and the transform is what makes the layer read as camera movement.
      clip.transform = {
        ...clip.transform,
        scaleX: 1.06 + (plateIndex % 3) * 0.04,
        scaleY: 1.06 + (plateIndex % 3) * 0.04,
        x: ((plateIndex % 4) - 1.5) * 26,
        rotation: ((plateIndex % 5) - 2) * 0.4,
      };
      const g = GRADES[plateIndex % GRADES.length]!;
      clip.effects = [
        { id: `fx_plate_${plateIndex}`, type: g.type, enabled: true, params: g.params },
      ];
      plates.clips.push(clip);
      cursor += each;
      plateIndex++;
    }

    // ── V3: overlays. Two or three per beat, offset off the plate cuts so the layers never move
    //     together — synchronised layers read as one clip, which throws away the density.
    const overlayCount = 2 + (b % 2);
    for (let i = 0; i < overlayCount; i++) {
      const glyph = OVERLAY_GLYPHS[overlayIndex % OVERLAY_GLYPHS.length]!;
      const start = beat.at + 0.9 + i * (span / (overlayCount + 0.6));
      const clip = createShapeClip(
        overlays.id,
        Number(start.toFixed(3)),
        {
          kind: glyph.kind,
          content: glyph.content,
          fill: "#d8d8d2",
          stroke: "#00000000",
          strokeWidth: 0,
        },
        Number((span / (overlayCount + 1.4)).toFixed(3)),
      );
      clip.id = `clip_overlay_${overlayIndex}`;
      clip.name = `Overlay ${overlayIndex + 1}`;
      clip.opacity = 0.62;
      clip.blendMode =
        overlayIndex % 3 === 0 ? "screen" : overlayIndex % 3 === 1 ? "overlay" : "soft-light";
      clip.animIn = { preset: ANIM_IN[overlayIndex % ANIM_IN.length]!, duration: 0.34 };
      clip.animOut = { preset: ANIM_OUT[overlayIndex % ANIM_OUT.length]!, duration: 0.3 };
      clip.transform = {
        ...clip.transform,
        x: ((overlayIndex % 5) - 2) * 190,
        y: ((overlayIndex % 3) - 1) * 150,
        scaleX: 0.3 + (overlayIndex % 4) * 0.11,
        scaleY: 0.3 + (overlayIndex % 4) * 0.11,
        rotation: ((overlayIndex % 7) - 3) * 6,
      };
      overlays.clips.push(clip);
      overlayIndex++;
    }

    // ── V4: the title for the beat, typed on.
    const title = createTextClip(
      titles.id,
      Number((beat.at + 0.5).toFixed(3)),
      Number(Math.min(span - 0.8, 4.2).toFixed(3)),
    );
    title.id = `clip_title_${b}`;
    title.name = beatTitle;
    title.text = {
      ...title.text!,
      text: beatTitle,
      fontSize: b === BEATS.length - 1 ? 132 : 84,
      align: b % 2 === 0 ? "left" : "center",
      // Alternating, because the plates now alternate light and mid — a single title colour would
      // vanish on half of them.
      color: b % 2 === 0 ? "#0f0f0d" : "#f6f6f1",
      strokeWidth: 0,
      typewriter: 0.9,
    };
    title.transform = { ...title.transform, y: b % 2 === 0 ? 210 : -40 };
    title.animIn = { preset: "rise", duration: 0.46 };
    title.animOut = { preset: "fade", duration: 0.4 };
    titles.clips.push(title);

    // ── V2: one grade pass per beat, spanning the whole beat under the overlays.
    const adj = createAdjustmentClip(grade.id, Number(beat.at.toFixed(3)), Number(span.toFixed(3)));
    adj.id = `clip_grade_${b}`;
    adj.name = `${beatName} grade`;
    adj.effects = [
      {
        id: `fx_grade_a_${b}`,
        type: "brightnessContrast",
        enabled: true,
        params: { brightness: -0.03 + b * 0.015, contrast: 0.08 + b * 0.02 },
      },
      {
        id: `fx_grade_b_${b}`,
        type: "vignette",
        enabled: true,
        params: { amount: 0.2 + b * 0.05, radius: 0.8 },
      },
    ];
    grade.clips.push(adj);

    // ── M1/M2: the score, one figure per beat plus a faster pulse lane.
    const bar = createMidiClip(
      score.id,
      Number(beat.at.toFixed(3)),
      { notes: figure(48 + b * 2, 8, span / 9) },
      Number(span.toFixed(3)),
    );
    bar.id = `clip_score_${b}`;
    bar.name = `${beatName} figure`;
    score.clips.push(bar);

    const hits = createMidiClip(
      pulse.id,
      Number((beat.at + 0.25).toFixed(3)),
      { notes: figure(36, 12, span / 13) },
      Number((span - 0.3).toFixed(3)),
    );
    hits.id = `clip_pulse_${b}`;
    hits.name = `${beatName} pulse`;
    hits.volume = 0.7;
    pulse.clips.push(hits);
  });

  project.tracks = [titles, overlays, grade, plates, score, pulse];
  project.markers = BEATS.map((beat, i) => ({
    id: `mk_${i}`,
    time: beat.at,
    name: labels.beat[i]!,
    color: "#87867d",
  }));
  return project;
}

/** How many clips the demo carries. Exported so the seeder can say so, and so a change that quietly
 *  empties the timeline is visible in the seed log rather than only on a marketing page. */
export function demoVideoClipCount(project: Project): number {
  return project.tracks.reduce((n, t) => n + t.clips.length, 0);
}

export type { Clip };

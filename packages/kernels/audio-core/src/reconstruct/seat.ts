// Where each part sits. A recording is not its notes alone: each part was played somewhere, and is heard broad or
// narrow, near or far. `seat` reads that from each part's own sound (its stem, or the recording less the other
// parts) and writes it as the kernel's one room and each part's place in it (docs/music.md § the room): the angle
// from the part's side, and the distance and the width at which the part, played alone in the room, is nearest to
// its own sound. Three readings:
//
//   width    the side's level against the middle's ((L − R) against (L + R)) in four bands. A section, a stereo
//            piano and a room are broad; one close microphone is narrow.
//   traits   how the sound is made (traits.ts): a room slows a note's fall and raises the level between partials.
//   flux     how much of the spectrum is new from frame to frame (analysis/edges.ts): a room joins the notes, so
//            a part in a room is smooth where the same part dry is not.
//
// Five rooms are tried (a dead booth, a booth, a studio's live room, a small hall, a concert hall). In each, a
// part's distance is the one nearest by all three readings, and its width, at that distance, the one nearest by
// the width. Then the whole song is played with no room and in each room, and the caller's judge (the ear's
// distance, build.ts `withSeats`) says whether the recording has a room, and which; a longer room must gain more
// (`ROOM_MARGIN`), and a hall is kept only where its decay time was measured in the recording (`HALL_FROM`). A recording that is
// nearest with no room has none, and its parts are panned as before. The fall of a level inside a mix (space.ts
// `roomOf`) says how fast the direct sound stops, not how long a quiet tail under the next notes is, so it does
// not choose the room.
import type { Part, Pcm, Performance, Placement, Room } from "../performance";
import { sizeFor } from "../analysis/common";
import { edgesOf } from "../analysis/edges";
import { stft } from "../dsp/stft";
import { render } from "../render";
import { energyOf } from "./measure";
import { traitDistance, traitsOf, type Traits } from "./traits";

/** The bands a width is read in, Hz. */
export const WIDTH_BANDS: readonly (readonly [number, number])[] = [[60, 250], [250, 1000], [1000, 4000], [4000, 12000]];

export interface Width {
  /** The side's level over the middle's, all bands together. 0 for one channel. */
  ratio: number;
  /** The same in each of `WIDTH_BANDS`. */
  bands: number[];
  /** Each band's share of the sound's power. */
  shares: number[];
}

/** How broad a sound is between its two channels. */
export function widthOf(pcm: Pcm): Width {
  if (pcm.channels.length < 2) return { ratio: 0, bands: WIDTH_BANDS.map(() => 0), shares: WIDTH_BANDS.map(() => 0) };
  const [l, r] = [pcm.channels[0]!, pcm.channels[1]!];
  const mid = new Float32Array(l.length), side = new Float32Array(l.length);
  for (let i = 0; i < l.length; i++) {
    mid[i] = (l[i]! + r[i]!) / 2;
    side[i] = (l[i]! - r[i]!) / 2;
  }
  const size = sizeFor(pcm.sampleRate, 0.046);
  const both: Pcm = { sampleRate: pcm.sampleRate, channels: [mid, side] };
  const m = stft(both, { size, hop: size, channel: 0 }), s = stft(both, { size, hop: size, channel: 1 });
  const midPower = WIDTH_BANDS.map(() => 0), sidePower = WIDTH_BANDS.map(() => 0);
  WIDTH_BANDS.forEach(([lo, hi], b) => {
    const from = Math.max(1, Math.round((lo * size) / pcm.sampleRate)), to = Math.min(m.bins - 1, Math.round((hi * size) / pcm.sampleRate));
    for (let f = 0; f < m.mag.length; f++) {
      for (let k = from; k < to; k++) {
        midPower[b] = midPower[b]! + m.mag[f]![k]! ** 2;
        sidePower[b] = sidePower[b]! + s.mag[f]![k]! ** 2;
      }
    }
  });
  const all = midPower.reduce((x, v) => x + v, 0) + sidePower.reduce((x, v) => x + v, 0);
  const ratio = (a: number, b: number) => (b > 0 ? +Math.sqrt(a / b).toFixed(3) : 0);
  return {
    ratio: ratio(sidePower.reduce((x, v) => x + v, 0), midPower.reduce((x, v) => x + v, 0)),
    bands: WIDTH_BANDS.map((_, b) => ratio(sidePower[b]!, midPower[b]!)),
    shares: WIDTH_BANDS.map((_, b) => (all > 0 ? (midPower[b]! + sidePower[b]!) / all : 0)),
  };
}

/** How far two widths are, in octaves of the side-to-middle ratio (a doubling is 1), each band weighed by the
 *  first sound's power in it and held to 3. A side 26 dB under the middle is as narrow as none. */
export function widthDistance(a: Width, b: Width): number {
  const floor = 0.05;
  let sum = 0, weight = 0;
  a.bands.forEach((ratio, i) => {
    const w = a.shares[i]!;
    sum += w * Math.min(3, Math.abs(Math.log2(Math.max(ratio, floor) / Math.max(b.bands[i]!, floor))));
    weight += w;
  });
  return weight > 0 ? sum / weight : 0;
}

/** The rooms a recording is held to: the decay time in the mid band, and the size such a time is usual in (width,
 *  depth, height in metres). The low band rings a fifth longer and the high band a third shorter, as rooms with
 *  soft walls do. The first is a dead booth: the smallest room with its walls heard a fifth as much, for a
 *  recording that is dry and still has parts with a width. The kernel's room is a shoebox; a recording does not
 *  say its walls. */
export const ROOMS: readonly Room[] = ([[0.3, [4, 5, 2.8], 0.2], [0.3, [4, 5, 2.8], 1], [0.6, [7, 9, 3.5], 1], [1.1, [11, 16, 6], 1], [1.9, [18, 28, 11], 1]] as const).map(([mid, size, level]) => ({
  size,
  rt60: { low: +(mid * 1.2).toFixed(2), mid, high: +(mid * 0.65).toFixed(2) },
  ...(level < 1 ? { level } : {}),
}));

/** What a room must gain on the song with less room, by the caller's judge, for each octave of its decay time over
 *  the dead booth's 0.3 s: a studio's live room of 0.6 s must be nearer by 0.1 than the booth. And a hall (a decay
 *  time from `HALL_FROM` on) is kept by the judge only where the recording shows it: where its decay time was
 *  measured in the recording's own tail. A side taken, after what the owner heard on 2026-11-13: of four rebuilt
 *  songs the one that lost to its earlier rebuild was the one in a hall of 1.1 s, and the three in a dead booth or
 *  in no room won. The judge holds the song's notes to the whole recording, and the notes alone are cleaner than
 *  any mix: a room smears them toward it (its partials beat, the level between them rises, its hits blur), so the
 *  judge credits a room with all that the notes lack. With the strings of the earlier rebuild in place, the song
 *  that lost was nearer with no room than in its hall; and a dry song of plucked notes that die at 27 dB a second
 *  was put in a concert hall of 1.9 s, 0.3 nearer by the judge than with no room, where the same notes in the dead
 *  booth were nearer still once their levels were fitted. */
export const ROOM_MARGIN = 0.1;
export const HALL_FROM = 1;

export interface Seat {
  place: Placement;
  /** dB on the part's fader with the place: the part's loud moments are then as loud in the channels' mean as they
   *  were with no room (`loudOf`), which is where its level was fitted: its direct sound keeps its level, and
   *  the room is added to it. */
  gainDb: number;
  /** What was read: the width of the part's own sound and of the part in its place, and how far the two are in
   *  width (octaves), in traits and in flux (octaves). */
  read: { own: number; seated: number; width: number; traits: number; flux: number };
}

export interface Space {
  room: Room;
  /** Each room tried, by its mid decay time (and its level, where that is not 1), and no room (0): how far the
   *  parts were from their own sounds in it, each at its place (`parts`, lower is nearer), and what the judge said
   *  of the whole song in it (`song`), or that it refused the room. */
  tried: { rt60: number; level?: number; parts: number; song?: number; refused?: true }[];
  seats: Record<string, Seat>;
}

const WIDTHS = [0, 40, 90, 170];
const DISTANCES = [0.35, 1, 2.8, 5.6];
/** A part is seated no farther than 1.3 times the room's critical distance (0.057 √(V / RT60), effects/room.ts):
 *  past it the part's direct sound is more than 2 dB under its room, and its notes are no longer where they were
 *  heard. A recording's microphones are nearer than that. */
const distancesIn = (room: Room): number[] => {
  const critical = 0.057 * Math.sqrt((room.size[0] * room.size[1] * room.size[2]) / room.rt60.mid);
  return DISTANCES.filter((d, i) => i === 0 || d <= 1.3 * critical);
};
/** The pan law's side as an angle: a part panned hard to one side is 40° from the front. */
export const SIDE_DEGREES = 40;

export interface SeatInput {
  /** The part as the performance plays it now (its instrument, notes, effects and fader). */
  part: Part;
  /** The part's own sound: what it is held to. */
  own: Pcm;
}

interface Tried {
  place?: Placement;
  width: number;
  traits: number;
  flux: number;
  seated: number;
  loud: number;
  energy: number;
  score: number;
}

/** How loud a sound's loud moments are: the level of the channels' mean in 23 ms frames, at the frame that 19 in
 *  20 of the frames that sound are under (a frame sounds within 40 dB of the loudest: three beeps in five seconds
 *  are loud where they sound, not in the silence between). A note's start is its direct sound; a room's tail is
 *  under it. */
function loudOf(pcm: Pcm): number {
  const frame = Math.max(64, Math.round(pcm.sampleRate * 0.023));
  const levels: number[] = [];
  for (let i = 0; i + frame <= pcm.channels[0]!.length; i += frame) {
    let sum = 0;
    for (let j = i; j < i + frame; j++) {
      let v = 0;
      for (const c of pcm.channels) v += c[j]!;
      sum += (v / pcm.channels.length) ** 2;
    }
    levels.push(Math.sqrt(sum / frame));
  }
  const top = Math.max(0, ...levels);
  const sounding = levels.filter((level) => level > top * 0.01).sort((a, b) => a - b);
  return sounding[Math.floor(0.95 * (sounding.length - 1))] ?? 0;
}

/** The room and every part's place, and what was tried. `performance` gives the tuning, the seed and the length;
 *  `like` the shape of the recording (its rate, its channels, its length). No space: the song is nearest with no
 *  room. */
export function seat(performance: Performance, inputs: readonly SeatInput[], like: Pcm, media: Readonly<Record<string, Pcm>> | undefined, judge?: (space: Space | null) => number, measured?: Room["rt60"]): { space: Space | null; tried: Space["tried"] } {
  // A decay time that was measured in the recording's own tail (space.ts `roomOf`) is a room to try beside the
  // five: of the size of the nearest of them.
  const sized = measured && ROOMS.filter((r) => r.level === undefined).reduce((best, r) => (Math.abs(Math.log(r.rt60.mid / measured.mid)) < Math.abs(Math.log(best.rt60.mid / measured.mid)) ? r : best));
  const candidates: readonly Room[] = sized ? [...ROOMS, { size: sized.size, rt60: measured! }] : ROOMS;
  const mono = (pcm: Pcm): Pcm => ({ sampleRate: pcm.sampleRate, channels: [Float32Array.from(pcm.channels[0]!, (_, i) => pcm.channels.reduce((s, c) => s + c[i]!, 0) / pcm.channels.length)] });
  const duration = like.channels[0]!.length / like.sampleRate;
  const stereo = like.channels.length > 1;
  const alone = (part: Part, room: Room | undefined, place: Placement | undefined): Pcm => {
    const { pan, sends: _sends, out: _out, place: _place, ...rest } = part;
    const out = render({ ...performance, buses: undefined, master: undefined, room, parts: [{ ...rest, ...(place ? { place } : { pan }) }] }, { sampleRate: like.sampleRate, media, to: duration });
    const cut = (x: Float32Array) => x.subarray(0, like.channels[0]!.length);
    return stereo ? { sampleRate: out.sampleRate, channels: [cut(out.channels[0]!), cut(out.channels[1]!)] } : mono({ sampleRate: out.sampleRate, channels: [cut(out.channels[0]!), cut(out.channels[1]!)] });
  };
  const readers = inputs.flatMap(({ part, own }) => {
    const ownWidth = widthOf(own);
    const ownTraits: Traits = traitsOf(own);
    const ownFlux = edgesOf(own).flux;
    const azimuth = Math.round((part.pan ?? 0) * SIDE_DEGREES);
    const tried = new Map<string, Tried>();
    const read = (room: number, width: number, distance: number): Tried => {
      const key = `${room}/${width}/${distance}`; // `room` is the room's place among the candidates, or -1 for none
      let at = tried.get(key);
      if (!at) {
        const place: Placement | undefined = room < 0 ? undefined : { azimuth, distance, ...(width > 0 ? { width } : {}) };
        const sound = alone(part, candidates[room], place);
        const seated = widthOf(sound);
        const flux = edgesOf(sound).flux;
        at = {
          ...(place ? { place } : {}),
          width: stereo ? widthDistance(ownWidth, seated) : 0,
          traits: traitDistance(ownTraits, traitsOf(sound)).distance,
          flux: ownFlux > 0 && flux > 0 ? Math.min(3, Math.abs(Math.log2(flux / ownFlux))) : 0,
          seated: seated.ratio,
          loud: loudOf(sound),
          energy: energyOf(sound),
          score: 0,
        };
        at.score = at.width + at.traits + at.flux;
        tried.set(key, at);
      }
      return at;
    };
    const dry = read(-1, 0, 0);
    return dry.energy > 0 ? [{ part, read, dry, ownWidth: ownWidth.ratio }] : [];
  });
  if (readers.length === 0) return { space: null, tried: [] };
  const nearest = <T,>(values: readonly T[], of: (v: T) => number) => values.reduce((best, v) => (of(v) < of(best) - 1e-9 ? v : best));
  // In every room, each part's distance first (at a middle width), by all three readings; then its width at that
  // distance, by the width alone (a far source is broad by its room already, and the traits of one part alone do
  // not say how broad it is). A part counts by the root of its energy: a quiet part is heard too, and a loud one more.
  const weights = readers.map((r) => Math.sqrt(r.dry.energy));
  const total = weights.reduce((s, w) => s + w, 0);
  const rooms = candidates.map((room, i) => {
    const distances = readers.map((r) => nearest(distancesIn(room), (d) => r.read(i, stereo ? 40 : 0, d).score));
    const widths = readers.map((r, p) => (stereo ? nearest(WIDTHS, (w) => r.read(i, w, distances[p]!).width) : 0));
    const seats: Record<string, Seat> = Object.fromEntries(readers.map((r, p) => {
      const kept = r.read(i, widths[p]!, distances[p]!);
      return [r.part.id, { place: kept.place!, gainDb: +(20 * Math.log10(r.dry.loud / Math.max(kept.loud, 1e-9))).toFixed(2), read: { own: r.ownWidth, seated: kept.seated, width: +kept.width.toFixed(3), traits: +kept.traits.toFixed(3), flux: +kept.flux.toFixed(3) } }];
    }));
    return { room, seats, score: readers.reduce((s, r, p) => s + (weights[p]! / total) * r.read(i, widths[p]!, distances[p]!).score, 0) };
  });
  // The parts say where each sits in a room. Whether the recording has a room, and which, is the whole song's to
  // say (`judge`, lower is nearer: the caller's distance of the whole mix to the recording, with no room and in
  // each room with its parts at their places): a part alone is smoother in any room, also where the recording is
  // dry (a cello in an anechoic chamber was seated in a hall by its own readings, and its notes were then at 0.50
  // from the recording for 0.32). With no judge, the parts' own readings choose.
  const partsDry = readers.reduce((s, r, p) => s + (weights[p]! / total) * r.dry.score, 0);
  const dry = judge ? judge(null) : partsDry;
  const margin = (room: Room) => (ROOMS.includes(room) ? ROOM_MARGIN * Math.max(0, Math.log2(room.rt60.mid / ROOMS[0]!.rt60.mid)) : 0);
  // A hall with no decay time measured in the recording is not the judge's to keep.
  const shown = (room: Room) => !ROOMS.includes(room) || room.rt60.mid < HALL_FROM;
  const scores = rooms.map((r) => (judge ? (shown(r.room) ? judge({ room: r.room, tried: [], seats: r.seats }) + margin(r.room) : Infinity) : r.score));
  const tried: Space["tried"] = [
    { rt60: 0, parts: +partsDry.toFixed(3), ...(judge ? { song: +dry.toFixed(3) } : {}) },
    ...rooms.map((r, i) => ({ rt60: r.room.rt60.mid, ...(r.room.level !== undefined ? { level: r.room.level } : {}), parts: +r.score.toFixed(3), ...(!judge ? {} : Number.isFinite(scores[i]!) ? { song: +(scores[i]! - margin(r.room)).toFixed(3) } : { refused: true as const }) })),
  ];
  const best = nearest(rooms.map((_, i) => i), (i) => scores[i]!);
  if (dry <= scores[best]!) return { space: null, tried };
  return { space: { room: rooms[best]!.room, tried, seats: rooms[best]!.seats }, tried };
}

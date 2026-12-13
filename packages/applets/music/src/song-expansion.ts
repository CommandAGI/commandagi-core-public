// WHAT A SONG'S STRUCTURE EXPANDS TO, AS TRACKS THE STUDIO SHOWS. A song's players, sections and voices are declared
// (`score.<tag>` nodes); the notes they give are computed (the compose layer's `expand`). `expandSong` adds them to
// the graph as one track for each player, with a clip of notes for each section as played, so the arrangement, the
// piano roll and the mixer show them. Every node it adds says `meta.computed` (the player's name): `songMeaning`
// leaves such nodes out, `performanceOf` does not play them a second time, and `writeBackSong` refuses an edit to
// one by name (the code computes them; the voice is edited in the code).
//
// Pure: a graph in, a graph out. The same song gives the same tracks.
import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import { beatsPerBar } from "./audio";
import { expand } from "./compose";
import { listTracks, masterNode, masterParams } from "./project";
import { scoreOf } from "./song-score";
import { MUSIC_NODE, type Note } from "./types";

/** The player a computed node belongs to, or undefined for a node the code declares itself. */
export const computedBy = (n: GraphNode | undefined): string | undefined => (typeof n?.meta?.computed === "string" ? n.meta.computed : undefined);

/** The graph without the tracks `expandSong` added. */
export function withoutExpansion(g: OpGraph): OpGraph {
  const computed = Object.values(g.nodes).filter((n) => computedBy(n) !== undefined);
  if (!computed.length) return g;
  const gone = new Set(computed.map((n) => n.id));
  const nodes: OpGraph["nodes"] = {};
  for (const n of Object.values(g.nodes)) {
    if (gone.has(n.id)) continue;
    const inputs = Object.fromEntries(Object.entries(n.inputs).filter(([, v]) => !gone.has((v as { wire?: { node?: string } } | null)?.wire?.node ?? "")));
    nodes[n.id] = { ...n, inputs };
  }
  const master = masterNode({ ...g, nodes });
  const declared = (master?.meta as { declaredBars?: number } | undefined)?.declaredBars;
  if (master && declared !== undefined) {
    const { declaredBars: _d, ...meta } = master.meta as Record<string, unknown>;
    nodes[master.id] = { ...master, inputs: { ...master.inputs, bars: declared }, meta };
  }
  return { ...g, nodes };
}

/**
 * The song with its structure's notes as tracks: one for each player that plays, in the players' order, after the
 * tracks the code declares. A song with no sections is returned as it is. The song's `bars` becomes the length the
 * structure plays, when that is longer than what the code says.
 */
export function expandSong(graph: OpGraph): OpGraph {
  const g = withoutExpansion(graph);
  const score = scoreOf(g);
  const master = masterNode(g);
  if (!score || !master) return g;
  const x = expand(score);
  const nodes: OpGraph["nodes"] = { ...g.nodes };
  const taken = new Set(Object.keys(nodes));
  const id = (base: string) => {
    const b = base.replace(/[^A-Za-z0-9_.-]+/g, "_");
    let out = b;
    for (let n = 2; taken.has(out); n++) out = `${b}_${n}`;
    taken.add(out);
    return out;
  };
  const tracks = listTracks(g);
  let order = tracks.reduce((m, t) => Math.max(m, ((g.nodes[t.trackId]!.meta?.order as number | undefined) ?? 0) + 1), 0);
  let channel = Object.keys(master.inputs).reduce((m, k) => (k.startsWith("audio.") ? Math.max(m, Number(k.slice(6))) : m), 0);
  const masterInputs = { ...master.inputs };
  for (const player of score.players) {
    const notes = x.notes.filter((n) => n.player === player.name);
    if (!notes.length) continue;
    const meta = { computed: player.name };
    const inst = id(`inst_${player.name}`);
    const clips: string[] = [];
    for (const s of x.sections) {
      const own = notes.filter((n) => n.start >= s.start - 1e-9 && n.start < s.end - 1e-9);
      if (!own.length) continue;
      const cid = id(`clip_${player.name}_${s.name}`);
      const list: Note[] = own.map((n, i) => ({
        id: `${cid}_n${i + 1}`,
        pitch: Math.round(n.pitch),
        start: Math.round((n.start - s.start) * 1e6) / 1e6,
        dur: Math.round(n.dur * 1e6) / 1e6,
        vel: Math.max(0.05, Math.min(1, 0.8 * 10 ** ((n.accent ?? 0) / 20))),
      }));
      nodes[cid] = { id: cid, type: MUSIC_NODE.midiClip, inputs: { name: `${player.name} ${s.name}`, start: s.start, length: s.end - s.start, notes: list, loop: false }, meta };
      clips.push(cid);
    }
    nodes[inst] = {
      id: inst,
      type: MUSIC_NODE.instrument,
      inputs: { name: player.name, spec: player.instrument, ...Object.fromEntries(clips.map((c, i) => [`midi.${i + 1}`, { wire: { node: c, port: "midi" } }])) },
      meta,
    };
    const track = id(`track_${player.name}`);
    nodes[track] = {
      id: track,
      type: MUSIC_NODE.track,
      inputs: { name: player.name, volumeDb: player.gainDb ?? 0, pan: 0, mute: false, solo: false, colorIndex: order, audio: { wire: { node: inst, port: "audio" } } },
      meta: { ...meta, order },
    };
    masterInputs[`audio.${++channel}`] = { wire: { node: track, port: "audio" } };
    order++;
  }
  const declared = masterParams(g).bars;
  const bars = Math.max(declared, Math.ceil(x.length / beatsPerBar(masterParams(g).timeSig) - 1e-9));
  nodes[master.id] = { ...master, inputs: { ...masterInputs, bars }, ...(bars !== declared ? { meta: { ...master.meta, declaredBars: declared } } : {}) };
  return { ...g, nodes };
}

// WHAT THE STUDIO WRITES FOR AN OPERATION THAT ANSWERS DATA. `describe`, `perform`, `analyze` and `compare` answer
// data, not a file. An agent's tool call and the `commandagi music` command print it. The studio has no panel that
// shows data, so it writes the answer as a file beside the song, where its exports go (a MIDI file, a picture, a
// render): the description as text, the others as JSON. A file is a thing the workbench already opens.
//
// Pure: an operation in, the operation that also hands its answer over as a file out.
import type { MusicOperation } from "./operations";
import { listTracks, type MusicFile } from "./project";

const WRITTEN: Readonly<Record<string, { suffix: string; contentType: string; text: (result: unknown) => string }>> = {
  describe: { suffix: "description.txt", contentType: "text/plain", text: (r) => `${String((r as { text?: unknown }).text ?? "")}\n` },
  perform: { suffix: "performance.json", contentType: "application/json", text: (r) => `${JSON.stringify(r, null, 2)}\n` },
  analyze: { suffix: "analysis.json", contentType: "application/json", text: (r) => `${JSON.stringify(r, null, 2)}\n` },
  compare: { suffix: "comparison.json", contentType: "application/json", text: (r) => `${JSON.stringify(r, null, 2)}\n` },
};

/** The file that holds an operation's answer (`<song>.analysis.json`), or null for an operation that makes its own. */
export function resultFile(operation: string, song: string, result: unknown, tracks = 0): MusicFile | null {
  const written = WRITTEN[operation];
  if (!written) return null;
  return { name: `${song}.${written.suffix}`, contentType: written.contentType, bytes: new TextEncoder().encode(written.text(result)), tracks };
}

/**
 * The operation as the studio runs it: one that answers data also hands the answer over as a file (`deliver`: the
 * studio writes it beside the song). Its answer is the same. Any other operation is returned as it is.
 */
export function writesResult(op: MusicOperation): MusicOperation {
  if (!WRITTEN[op.id]) return op;
  return {
    ...op,
    run: async (params, ctx) => {
      const result = await op.run(params, ctx);
      const file = resultFile(op.id, ctx.name(), result, listTracks(ctx.graph()).length);
      if (file) await ctx.deliver(file);
      return result;
    },
  };
}

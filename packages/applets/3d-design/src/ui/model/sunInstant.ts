/**
 * The instant the sun is drawn for. The light follows the time being drawn: a recorded replay's instant, else the
 * instant the document names (`environment.solar.instantUtc`), else now. A replay at 2025-06-11 19:10 UTC is lit by
 * that moment's sun at that place; a live view, by the sun now. Pure.
 */
export type SunInstant = { at: Date; from: "replay" | "document" | "clock" };

export function sunInstant({ replayMs, documentInstantUtc, nowMs }: { replayMs: number | null; documentInstantUtc: string | null; nowMs: number }): SunInstant {
  if (replayMs !== null && Number.isFinite(replayMs)) return { at: new Date(replayMs), from: "replay" };
  const named = documentInstantUtc ? new Date(documentInstantUtc) : null;
  if (named && Number.isFinite(named.getTime())) return { at: named, from: "document" };
  return { at: new Date(nowMs), from: "clock" };
}

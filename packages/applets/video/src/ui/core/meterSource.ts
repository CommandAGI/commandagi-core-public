/**
 * Where the meters read the program's sound: the playback engine of each pane's store registers its master output
 * here (Preview mounts the engine; the meters sit in the timeline and the mixer).
 */
type Levels = () => [number, number] | null;
const sources = new WeakMap<object, Levels>();

export function setMeterSource(store: object, levels: Levels | null): void {
  if (levels) sources.set(store, levels);
  else sources.delete(store);
}

export function meterLevels(store: object): [number, number] | null {
  return sources.get(store)?.() ?? null;
}

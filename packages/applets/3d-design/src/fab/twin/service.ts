/**
 * The workbench's door to a unit that runs programs (packages/appkit/workbench/devices.js `twin`, handed to the
 * editor as the `twin` prop by react/host.jsx). Absent outside the workbench: the twin then simulates only.
 */
import type { TwinRecord } from "../../../../../domain/world/twin.js";

export interface TwinChannel {
  id: string;
  format: string;
  dialect: string | null;
  bound: boolean;
  busy: boolean;
  simulated: boolean;
  /**
   * Whether a program can be held to the unit's travel now: false until the session has homed and read the work
   * offset; null when the channel is not held to a place, or its gate (on the local host) says so only by refusing.
   */
  homed: boolean | null;
}

export interface TwinUnit {
  /** `<world>/<uid>` */
  key: string;
  world: string;
  worldName: string;
  physical: boolean;
  uid: string;
  name: string;
  channels: TwinChannel[];
}

export interface TwinService {
  /** A document names this unit: the shell reads the design that places it, and `units()` lists it then. */
  see?(key: string): Promise<void>;
  units(): TwinUnit[];
  records(key: string, channel: string): readonly TwinRecord[] | null;
  subscribe(key: string, channel: string, fn: () => void): () => void;
  onChange(fn: () => void): () => void;
  run(req: { key: string; channel: string; program: string; name: string }): Promise<{ run: string | null; stream: string | null; simulated: boolean }>;
  /** The unit's homing verb, recorded first with its principal; its answer reads the work offset. A physical unit takes a standing grant. */
  home(key: string, channel: string): Promise<{ place: unknown; homed: boolean | null }>;
  stop(key: string, channel: string): Promise<void>;
}

/** A unit and channel a program goes to (the documents' `runsOn` / `machine`). */
export interface TwinTarget {
  unit: string;
  channel: string;
  name: string;
}

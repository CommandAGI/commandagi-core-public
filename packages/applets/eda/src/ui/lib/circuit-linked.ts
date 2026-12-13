/**
 * THE CIRCUIT ON A TAB'S LINKED SELECTION (docs/regions.md § linked selection): the schematic's symbols, the board's
 * footprints and the BOM tab name a part by its keys (`id:<ref>`, `pn:`, `mpn:`; `model/logistics.ts`
 * `circuitPartKeys`). The sheet and the board say a part picked or under the pointer by its reference; this hook turns
 * it into keys on the channel, and the channel's state back into the references they draw: picked strongly, pointed at
 * lightly. Outside the workbench the editor keeps a channel of its own, so its BOM tab still lights its parts.
 */
import { useMemo, useSyncExternalStore } from "react";
import type { OpGraph } from "@commandagi/document/graph";
import type { LinkedChannel, LinkedState } from "@commandagi/appkit-ui/contract";
import { createLinkedSelection } from "../../../../../appkit/workbench/linked-selection.js";
import { circuitPartKeys, refsNamed } from "../../model/logistics";

export interface CircuitLinked {
  channel: LinkedChannel;
  /** This pane's name on the channel; its BOM tab is `<from>#bom`. */
  from: string;
  state: LinkedState;
  /** Say a part picked by its reference; `null` clears a pick this pane made (a line chosen in the BOM tab stands). */
  pick(ref: string | null): void;
  /** Say the part under the pointer by its reference; `null`: the pointer is over no part. */
  point(ref: string | null): void;
  /** The references the channel's pick names. */
  picked: ReadonlySet<string>;
  /** The references a pointer of another participant (the BOM tab) names. */
  pointed: ReadonlySet<string>;
}

export function useCircuitLinked(shared: LinkedChannel | undefined, from: string, graph: OpGraph | null): CircuitLinked {
  const own = useMemo(() => (shared ? null : (createLinkedSelection().channel(""))), [shared]);
  const channel = (shared ?? own)!;
  const state = useSyncExternalStore(channel.subscribe, channel.get, channel.get);
  const keys = useMemo(() => (graph ? circuitPartKeys(graph) : new Map<string, string[]>()), [graph]);
  return useMemo(() => {
    const pointedKeys = state.hovered && state.hovered.from !== from ? state.hovered.keys : [];
    return {
      channel,
      from,
      state,
      pick(ref) {
        const k = ref ? keys.get(ref) : undefined;
        if (k?.length) channel.select(from, k);
        else if (channel.get().selected.from === from) channel.select(from, []);
      },
      point(ref) {
        const k = ref ? keys.get(ref) : undefined;
        channel.hover(from, k?.length ? k : null);
      },
      picked: new Set(refsNamed(keys, state.selected.keys)),
      pointed: new Set(refsNamed(keys, pointedKeys)),
    };
  }, [channel, from, state, keys]);
}

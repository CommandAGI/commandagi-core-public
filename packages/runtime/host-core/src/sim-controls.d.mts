/** Types for sim-controls.mjs (the cloud simulation host's control vocabulary). */
export interface SimControlSpec {
  channelId: "ctrl";
  kind: "ctrl";
  label: string;
  actions: string[];
  payloadSchema: Record<string, Record<string, unknown>>;
}
export declare const SIM_CONTROL_SPECS: SimControlSpec[];
export declare const SIM_CHILD_ACTIONS: string[];
export declare const SIM_CHILD_CONTROL_SPECS: SimControlSpec[];

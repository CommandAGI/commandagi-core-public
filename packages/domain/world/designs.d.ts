/** A unit as a design writes it (`<unit id …>`); read, its `id` is its `uid`. */
export interface DesignUnit {
    id: string;
    name: string;
    device: string;
    position: [number, number, number];
    rotation: number;
    tilt_deg?: number;
    size_mm?: [number, number, number];
    channels?: Record<string, unknown>[];
}
export declare const DESIGN_UNIT_FIELDS: readonly string[];
/**
 * A design as read: its name, address, units (each with its definition's address), and its description, scene, view and
 * space when it declares them.
 */
export interface Design {
    name: string;
    address: string;
    units: (Omit<DesignUnit, 'id'> & { uid: string; deviceAddress: string })[];
    description?: string;
    scene?: Record<string, unknown>;
    view?: Record<string, unknown>;
    space?: { origin_mm: number[]; size_mm: number[] };
    /** Its states of motion (`<slot name="dynamics">`): each state's tracks, and the state it starts in. */
    motion?: { states: Record<string, { tracks?: DesignTrack[] }>; state?: string; timestep?: number };
}
/** A state's track: a robot's joint targets (radians) at times (s), or a body's. */
export interface DesignTrack { robot?: string; path: readonly { at: number; targets?: Record<string, number> }[]; loop?: boolean }
/** A scene robot a tracked `<unit>` places (metres, radians). */
export interface UnitRobot { id: string; device: string; at: [number, number, number]; yaw?: number; tilt?: number; joints?: Record<string, number> }
/** The `<unit>`s the scene drives (its states' robot tracks; with `scene`, its policies, agents and operations) that it does not declare, as scene robots; what is not placed is said in `unmapped`. */
export declare function unitRobots(units: readonly { id?: string; uid?: string; device: string; position?: number[]; rotation?: number; tilt_deg?: number }[] | undefined, states: Record<string, { tracks?: DesignTrack[] }> | undefined, start: string | undefined, robots: ReadonlySet<string>, taken: ReadonlySet<string>, unmapped: string[], scene?: Record<string, unknown> | null): UnitRobot[];
/** A state's robot track as the engine's `track` command. */
export declare function robotTrackCommand(state: string, track: DesignTrack): { verb: 'track'; id: string; robot: string; path: { at: number; targets: Record<string, number> }[]; loop?: true };
/** What the host's run of a design steps: its scene with its tracked units' robots, and the starting state's robot tracks. */
/** The units of a design's simulated run: its `<unit>`s, then each robot of the run's scene that is no `<unit>` (`scene: true`). */
export declare function runUnits(design: Design, scene: Record<string, unknown> | null | undefined): (Design["units"][number] | { uid: string; name: string; device: string; deviceAddress: string; inputs?: Record<string, unknown>; position: number[]; rotation: number; scene: true })[];
export declare function designRun(design: Design): { scene: Record<string, unknown> | null; tracks: ReturnType<typeof robotTrackCommand>[]; units: ReturnType<typeof runUnits>; unmapped: string[] };
/** Reads the 3D app's document or the SDK's declared graph; throws the first problem. */
export declare function readDesign(doc: unknown, addr: string): Design;
/** The scene a design's run steps, checked; throws when it declares none. */
export declare function sceneOfDesign(design: Design): Record<string, unknown>;
/** The world whose model is the document at `model`, with its units placed in the model's frame (definitions named from the model); null when none names it. */
export declare function modelWorld(model: string, worlds: readonly { address: string; model?: string; units?: { uid: string; name?: string; device: string; position?: number[]; rotation?: number; tilt_deg?: number }[] }[]): { address: string; ref: string; units: DesignUnit[] } | null;
export declare function twinScene(world: { name: string; address: string; units?: unknown[] }, model: Design | null): Record<string, unknown> | null;

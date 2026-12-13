/**
 * THE SIMULATOR'S CONTROL VOCABULARY — every `control` action a simulation on a thread
 * (runtime/adapters/sim-thread.js) accepts on its `ctrl` channel, with its JSON-Schema payload,
 * split only to keep each wire schema bounded.
 *
 * It is DATA, and it lives here because more than one consumer reads the same contract: the host declares it to the
 * thread (`{type:"controls"}`), the thread validates payloads against it before dispatch, and the SDK generator
 * (scripts/sdk/generate-sdks) turns it into typed sim methods in every language. The thread's validator knows only
 * type, properties, required, items, enum, const, boolean additionalProperties, minimum/maximum and the length and
 * item bounds; the engine checks the rest (ids, joint names, ranges, reach) and refuses what it cannot do.
 *
 * Plain JavaScript with ZERO imports, deliberately: the simulation worker bundles it as it is, and the SDK generator
 * reads it as data.
 */

const EMPTY_PAYLOAD = { type: "object", additionalProperties: false };
const boundedString = { type: "string", minLength: 1, maxLength: 1_024 };
const boundedNumber = { type: "number", minimum: -1_000_000_000, maximum: 1_000_000_000 };
const vec3 = { type: "array", minItems: 3, maxItems: 3, items: boundedNumber };
/** { <joint name>: radians } */
const jointMap = { type: "object", additionalProperties: true };

/** Every `control` action the host accepts, split only to keep each wire schema bounded. */
export const SIM_CONTROL_SPECS = [
  {
    channelId: "ctrl",
    kind: "ctrl",
    label: "Simulation lifecycle",
    // Each command is recorded in the run, with its principal, before the engine gets it. reset, params and load
    // start a new run from step 0.
    actions: ["run", "pause", "step", "speed", "reset", "params", "load", "describe"],
    payloadSchema: {
      run: EMPTY_PAYLOAD,
      pause: EMPTY_PAYLOAD,
      step: {
        type: "object",
        properties: { n: { type: "integer", minimum: 1, maximum: 100_000 } },
        additionalProperties: false,
      },
      speed: {
        type: "object",
        properties: { x: { type: "number", minimum: 0, maximum: 64 } },
        required: ["x"],
        additionalProperties: false,
      },
      reset: EMPTY_PAYLOAD,
      params: {
        type: "object",
        properties: { values: { type: "object", additionalProperties: true } },
        required: ["values"],
        additionalProperties: false,
      },
      load: {
        type: "object",
        // The simulation to run from step 0 (world/sim.js readSimulation): the address of the file its runs are of (a
        // design or a world) and the scene, in the scene format.
        properties: {
          of: boundedString,
          scene: { type: "object", additionalProperties: true },
        },
        required: ["of", "scene"],
        additionalProperties: false,
      },
      describe: EMPTY_PAYLOAD,
    },
  },
  {
    channelId: "ctrl",
    kind: "ctrl",
    label: "Simulation force drag",
    // A spring pulls the grabbed point toward the target (metres, world): a body's, or a robot's link's (`robot` and
    // `link`, the joint the link turns with; the spring acts through its joints, which resist it).
    actions: ["grab", "drag", "release"],
    payloadSchema: {
      grab: {
        type: "object",
        properties: {
          body: boundedString,
          robot: boundedString,
          link: boundedString,
          local: vec3,
          target: vec3,
          stiffness: { type: "number", minimum: 0, maximum: 1_000_000_000 },
          damping: { type: "number", minimum: 0, maximum: 1_000_000_000 },
          max_force: { type: "number", minimum: 0, maximum: 1_000_000_000 },
          max_speed: { type: "number", minimum: 0, maximum: 1_000_000 },
        },
        required: ["local", "target"],
        additionalProperties: false,
      },
      drag: {
        type: "object",
        properties: { target: vec3 },
        required: ["target"],
        additionalProperties: false,
      },
      release: EMPTY_PAYLOAD,
    },
  },
  {
    channelId: "ctrl",
    kind: "ctrl",
    label: "Simulation robots",
    // The one engine's robot verbs (runtime/adapters/sim-engine.js ROBOT_VERBS; docs/formats.md § simulations,
    // robots). Radians and metres. `robotId` may be left out when the scene holds one robot. A target out of a
    // joint's range or out of reach is refused, never clamped; stop is always allowed.
    actions: ["ctrl", "actuator", "pose", "ik", "trajectory", "grip", "stop", "add_robot", "remove_robot"],
    payloadSchema: {
      ctrl: {
        type: "object",
        properties: { robotId: boundedString, targets: jointMap },
        required: ["targets"],
        additionalProperties: false,
      },
      actuator: {
        type: "object",
        properties: { robotId: boundedString, name: boundedString, value: boundedNumber },
        required: ["name", "value"],
        additionalProperties: false,
      },
      pose: {
        type: "object",
        properties: { robotId: boundedString, joints: jointMap },
        required: ["joints"],
        additionalProperties: false,
      },
      ik: {
        type: "object",
        properties: {
          robotId: boundedString,
          target: vec3,
          axis: vec3,
          along: vec3,
          tolerance: { type: "number", minimum: 0, maximum: 1 },
        },
        required: ["target"],
        additionalProperties: false,
      },
      trajectory: {
        type: "object",
        properties: {
          robotId: boundedString,
          waypoints: {
            type: "array",
            minItems: 1,
            maxItems: 10_000,
            items: {
              type: "object",
              properties: { at: { type: "number", minimum: 0, maximum: 1_000_000 }, targets: jointMap },
              required: ["at", "targets"],
              additionalProperties: false,
            },
          },
        },
        required: ["waypoints"],
        additionalProperties: false,
      },
      grip: {
        type: "object",
        properties: { robotId: boundedString, close: { type: "boolean" } },
        required: ["close"],
        additionalProperties: false,
      },
      stop: {
        type: "object",
        properties: { robotId: boundedString },
        additionalProperties: false,
      },
      add_robot: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, maxLength: 48 },
          // The address (or a ref from the world) of a device definition with dynamics; `definition` may carry its
          // bytes, which the run never records.
          device: boundedString,
          definition: { type: "object", additionalProperties: true },
          at: vec3,
          yaw: boundedNumber,
          joints: jointMap,
        },
        required: ["id", "device", "at"],
        additionalProperties: false,
      },
      remove_robot: {
        type: "object",
        properties: { robotId: boundedString },
        additionalProperties: false,
      },
    },
  },
  {
    channelId: "ctrl",
    kind: "ctrl",
    label: "Simulation people",
    // A person of the scene (a robot of bodies: the human avatar, a walk file's walker), as the page's session gives it
    // (docs/formats.md § a person in the scene; docs/fpv-walker.md § how an agent walks). `goal` is what the person does
    // next: { unit, do: walk | step | steer | turn | sit | stand | idle | reach …, and the fields of that goal }, e.g.
    // { unit: "walker", do: "steer", forward: 0.7, heading: 0, seconds: 1 } or { unit: "walker", do: "walk", route:
    // [[x, y]] } (metres, radians). `ghost` hides a person from the others and lets it touch only fixed bodies. The
    // engine checks each goal's fields and refuses what it cannot do, naming why.
    actions: ["goal", "ghost"],
    payloadSchema: {
      goal: {
        type: "object",
        properties: { unit: boundedString, do: { type: "string", minLength: 1, maxLength: 32 } },
        required: ["unit", "do"],
        additionalProperties: true,
      },
      ghost: {
        type: "object",
        properties: { unit: boundedString, on: { type: "boolean" } },
        required: ["unit", "on"],
        additionalProperties: false,
      },
    },
  },
];

/** What a robot that joined declares as its own embodiment: its commands, without robotId (the embodiment names it). */
export const SIM_CHILD_ACTIONS = ["ctrl", "actuator", "pose", "ik", "trajectory", "grip", "stop"];
const ROBOT_SCHEMAS = /** @type {Record<string, { properties: Record<string, unknown> }>} */ (/** @type {unknown} */ (SIM_CONTROL_SPECS[2]?.payloadSchema));
/** @param {{ properties: Record<string, unknown> }} schema */
const withoutRobotId = (schema) => {
  const { robotId: _, ...properties } = schema.properties;
  return { ...schema, properties };
};
export const SIM_CHILD_CONTROL_SPECS = [
  {
    channelId: "ctrl",
    kind: "ctrl",
    label: "Simulation robot control",
    actions: SIM_CHILD_ACTIONS,
    payloadSchema: Object.fromEntries(SIM_CHILD_ACTIONS.map((action) => [action, withoutRobotId(/** @type {{ properties: Record<string, unknown> }} */ (ROBOT_SCHEMAS[action]))])),
  },
];

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type {
  PrinterControl,
  RobotDriver,
  RobotDriverDescription,
  RobotFrameReference,
  RobotJointObservation,
} from "./adapters.js";
import { HostClient } from "./client.js";
import type { ControlAction } from "./protocol.js";
import { activeTabs, type TabProvider, type TabSurface } from "./cdp.js";
import { activeTerminals, type TerminalSurface } from "./terminals.js";
import {
  FakeComputer,
  FakeWebSocket,
  delay,
  installFakeWebSocket,
  routedFetch,
} from "./testkit.js";

let restoreWs: (() => void) | null = null;
afterEach(() => {
  restoreWs?.();
  restoreWs = null;
});

function registerFetch() {
  return routedFetch({
    "/embodiment-threads": () => ({ threadId: "thr1", projectId: "proj1" }),
    "/connect-embodiment": () => ({
      embodimentId: "dev1",
      containerId: "world1",
      token: "wtoken",
      controlUrl: "https://api.x/rt/run/sess1?embodiment=dev1",
      model: "gpt",
    }),
  });
}

class FakeRobot implements RobotDriver {
  readonly robotType = "fake-arm";
  readonly controls = [
    { channelId: "ctrl", actions: ["joint", "pose", "gripper", "home", "stop"] },
  ];
  connected = 0;
  reads = 0;
  executed: ControlAction[] = [];
  failPose = false;

  available(): boolean {
    return true;
  }
  connect(): void {
    this.connected += 1;
  }
  async readJointState(): Promise<RobotJointObservation> {
    this.reads += 1;
    return {
      epoch: "usb-test",
      monotonicTime: this.reads / 10,
      frameSequence: this.reads,
      joints: { shoulder: 0.25, gripper: 0.6 },
    };
  }
  describeRobot(input: {
    robotId: string;
    reference: RobotFrameReference;
  }): RobotDriverDescription {
    const actuators = [
      {
        index: 0,
        name: "shoulder",
        jointId: "shoulder",
        role: "joint",
        mode: "position" as const,
        unit: "normalized" as const,
        range: [-1, 1] as [number, number],
      },
      {
        index: 1,
        name: "gripper",
        jointId: "gripper",
        role: "gripper",
        mode: "position" as const,
        unit: "normalized" as const,
        range: [0, 1] as [number, number],
      },
    ];
    return {
      id: input.robotId,
      morphology: this.robotType,
      actuators: actuators.map((actuator) => ({
        name: actuator.name,
        ctrlrange: [...actuator.range] as [number, number],
      })),
      actionSpace: {
        schema: "commandagi/robot-action@1",
        robotId: input.robotId,
        reference: input.reference,
        maxObservationLagSec: 0.5,
        maxObservationLagFrames: 5,
        actuators,
        ikPositionSites: [],
        tokenKinds: ["joint_pose", "joint_vector"],
      },
    };
  }
  async execute(action: ControlAction): Promise<void> {
    if (this.failPose && action.type === "pose") throw new Error("servo write failed");
    this.executed.push(action);
  }
}

test("registers a machine then connects and goes live", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    embodimentName: "My Mac",
    fetchImpl: registerFetch(),
  });
  await client.start();
  await delay(0); // let the socket "open"
  const ws = FakeWebSocket.last();
  assert.match(
    ws.url,
    /wss:\/\/api\.x\/rt\/run\/sess1\?embodiment=dev1&runtime=1&role=agent&token=wtoken/,
  );
  const msgs = ws.outbound<{
    type: string;
    status?: string;
    channels?: Array<{ channelId: string; capabilities?: string[] }>;
  }>();
  assert.ok(msgs.some((m) => m.type === "status" && m.status === "live"));
  assert.ok(msgs.some((m) => m.type === "channels"));
  assert.deepEqual(msgs.find((m) => m.type === "channels")?.channels?.[0]?.capabilities, [
    "visual",
  ]);
  assert.equal(client.getEmbodimentId(), "dev1");
  client.stop();
});

test("advertises adjustable cadence only for a pull-driven visual channel and applies it immediately", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    capture: new FakeComputer(),
    frameIntervalMs: 10_000,
  });
  await client.start();
  await delay(5);
  const ws = FakeWebSocket.last();
  const announced = ws
    .outbound<{
      type: string;
      channels?: Array<{ channelId: string; capabilities?: string[] }>;
    }>()
    .find((message) => message.type === "channels");
  assert.deepEqual(announced?.channels?.[0]?.capabilities, ["visual", "adjustable-cadence"]);
  const before = ws
    .outbound<{ type: string }>()
    .filter((message) => message.type === "frame").length;
  ws.pushMessage({ type: "config", frameIntervalMs: 16 });
  await delay(45);
  const after = ws
    .outbound<{ type: string }>()
    .filter((message) => message.type === "frame").length;
  assert.ok(after > before, "a cadence update must not wait for the old 10-second timer");
  client.stop();
});

test("a source nobody watches stops capturing, and captures again when something watches", async () => {
  restoreWs = installFakeWebSocket();
  let pulls = 0;
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    capture: new FakeComputer(),
    frameIntervalMs: 16,
    visuals: [
      {
        channel: { channelId: "camera-2", label: "Camera 2", kind: "camera" },
        source: {
          available: () => true,
          pull: async () => {
            pulls += 1;
            return { base64: "AAAA", mime: "image/jpeg", width: 8, height: 8 };
          },
        },
      },
    ],
  });
  await client.start();
  await delay(40);
  const ws = FakeWebSocket.last();
  const frames = () =>
    ws.outbound<{ type: string }>().filter((message) => message.type === "frame").length;
  assert.ok(frames() > 0, "a producer captures until a link says otherwise");
  assert.ok(pulls > 0, "and pulls its extra visual sources too");

  ws.pushMessage({ type: "watch", watched: false });
  await delay(40); // a capture already in flight finishes; the ticks after it start no capture
  const unwatched = { frames: frames(), pulls };
  await delay(80);
  assert.deepEqual(
    { frames: frames(), pulls },
    unwatched,
    "a screen nobody watches starts no capture and no visual pull",
  );

  ws.pushMessage({ type: "watch", watched: true });
  await delay(60);
  assert.ok(frames() > unwatched.frames, "the new watcher is looking now, so capture starts at once");
  assert.ok(pulls > unwatched.pulls, "and the extra visual sources resume with it");
  client.stop();

  // A fixed-rate source never advertises `adjustable-cadence`, so the platform speaks for the screen only: it keeps
  // its own rate while nobody watches.
  let fixedPulls = 0;
  const fixed = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    capture: new FakeComputer(),
    frameIntervalMs: 16,
    visualIntervalMs: 16,
    visuals: [
      {
        channel: { channelId: "camera-3", label: "Camera 3", kind: "camera" },
        source: {
          available: () => true,
          pull: async () => {
            fixedPulls += 1;
            return { base64: "AAAA", mime: "image/jpeg", width: 8, height: 8 };
          },
        },
      },
    ],
  });
  await fixed.start();
  await delay(40);
  const fixedWs = FakeWebSocket.last();
  const fixedFrames = () =>
    fixedWs.outbound<{ type: string; channelId?: string }>()
      .filter((message) => message.type === "frame" && message.channelId === "screen").length;
  fixedWs.pushMessage({ type: "watch", watched: false });
  await delay(40);
  const before = { frames: fixedFrames(), pulls: fixedPulls };
  await delay(80);
  assert.equal(fixedFrames(), before.frames, "the screen still stops");
  assert.ok(fixedPulls > before.pulls, "a fixed-rate source keeps its own rate");
  fixed.stop();
});

test("a cadence update during an extra visual pull leaves exactly one scheduler", async () => {
  restoreWs = installFakeWebSocket();
  let pulls = 0;
  let releaseFirst: (() => void) | undefined;
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    frameIntervalMs: 16,
    visuals: [
      {
        channel: { channelId: "camera-2", label: "Camera 2", kind: "camera" },
        source: {
          available: () => true,
          pull: async () => {
            pulls += 1;
            if (pulls === 1) await new Promise<void>((resolve) => (releaseFirst = resolve));
            return { base64: "AAAA", mime: "image/jpeg", width: 8, height: 8 };
          },
        },
      },
    ],
  });
  await client.start();
  for (let i = 0; i < 30 && !releaseFirst; i++) await delay(2);
  assert.ok(releaseFirst, "the first visual pull started");
  FakeWebSocket.last().pushMessage({ type: "config", frameIntervalMs: 50 });
  await delay(2);
  releaseFirst!();
  await delay(75);
  assert.equal(pulls, 2, "the config timer and pull-completion timer must not both survive");
  client.stop();
});

test("executes inbound control actions and echoes an actuator", async () => {
  restoreWs = installFakeWebSocket();
  const computer = new FakeComputer();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    input: computer,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  client.pushFrame("undeclared-camera", "data:image/jpeg;base64,DROP");
  assert.equal(
    ws
      .outbound<{ type: string; channelId?: string }>()
      .some((message) => message.type === "frame" && message.channelId === "undeclared-camera"),
    false,
    "manual frames without an exact declared source kind fail closed",
  );
  ws.pushMessage({
    type: "control",
    action: "click",
    requestId: "click-1",
    payload: { channelId: "pointer", x: 12, y: 34 },
  });
  await delay(0);
  assert.deepEqual(computer.executed, [{ type: "click", channelId: "pointer", x: 12, y: 34 }]);
  const echoed = ws
    .outbound<{ type: string; action?: string }>()
    .find((m) => m.type === "actuator");
  assert.equal(echoed?.action, "click");
  assert.deepEqual(
    ws
      .outbound<{ type: string; requestId?: string; action?: string; result?: unknown }>()
      .find((message) => message.type === "action_result" && message.requestId === "click-1"),
    {
      type: "action_result",
      requestId: "click-1",
      action: "click",
      result: { ok: true },
    },
  );
  client.stop();
});

test("a member's call is said back as the command starts; its action_result answers it", async () => {
  restoreWs = installFakeWebSocket();
  const computer = new FakeComputer();
  const client = new HostClient({ baseUrl: "https://api.x", apiKey: "cagi_test", fetchImpl: registerFetch(), input: computer });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  const call = { id: "call-1", turn: "turn-1", agentId: "ag_1" };
  ws.pushMessage({ type: "control", action: "click", requestId: "click-1", call, payload: { channelId: "pointer", x: 1, y: 2 } });
  await delay(0);
  const said = ws.outbound<{ type: string; call?: unknown; running?: boolean; requestId?: string }>().filter((m) => m.type === "actuator" || m.type === "action_result");
  assert.deepEqual(
    said.map((m) => [m.type, m.call ?? null, m.running ?? null]),
    [["actuator", call, true], ["actuator", null, null], ["action_result", null, null]],
    "the start first, before the action is done; the answer after",
  );
  // A person's command carries no call and says no start.
  ws.pushMessage({ type: "control", action: "click", requestId: "click-2", payload: { channelId: "pointer", x: 3, y: 4 } });
  await delay(0);
  assert.equal(ws.outbound<{ type: string; running?: boolean }>().filter((m) => m.running).length, 1);
  client.stop();
});

test("does not report actuator success when no control executor exists", async () => {
  restoreWs = installFakeWebSocket();
  const errors: unknown[] = [];
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    onError: (error) => errors.push(error),
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({
    type: "control",
    action: "click",
    payload: { channelId: "pointer", x: 12, y: 34 },
  });
  await delay(0);
  assert.equal(
    ws.outbound<{ type: string }>().some((message) => message.type === "actuator"),
    false,
  );
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /not declared|no control executor/);
  client.stop();
});

test("refuses an invalid declared payload before execution and correlates the failure", async () => {
  restoreWs = installFakeWebSocket();
  const computer = new FakeComputer();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    input: computer,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({
    type: "control",
    action: "click",
    requestId: "bad-click",
    payload: { channelId: "pointer", x: 12 },
  });
  await delay(0);
  assert.deepEqual(computer.executed, []);
  assert.equal(
    ws.outbound<{ type: string }>().some((message) => message.type === "actuator"),
    false,
  );
  assert.deepEqual(
    ws
      .outbound<{
        type: string;
        requestId?: string;
        action?: string;
        result?: { ok?: boolean; error?: string };
      }>()
      .find((message) => message.type === "action_result" && message.requestId === "bad-click"),
    {
      type: "action_result",
      requestId: "bad-click",
      action: "click",
      result: { ok: false, error: "invalid payload for control 'click' at 'pointer'" },
    },
  );
  client.stop();
});

test("announces only explicitly declared input controls", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    input: new FakeComputer(),
  });
  await client.start();
  await delay(0);
  const messages = FakeWebSocket.last().outbound<{
    type: string;
    controls?: Array<{ channelId: string; actions: string[] }>;
  }>();
  const announced = messages.filter((message) => message.type === "controls").at(-1);
  assert.deepEqual(
    announced?.controls?.map((control) => control.channelId),
    ["pointer", "keyboard", "ctrl"],
  );
  assert.ok(
    announced?.controls
      ?.find((control) => control.channelId === "pointer")
      ?.actions.includes("click"),
  );
  client.stop();
});

test("announces execution providers and callback-backed outputs as exact live affordances", async () => {
  restoreWs = installFakeWebSocket();
  const surface = (): TerminalSurface => ({
    info: { kind: "spawned", id: "term-1", title: "term" },
    closed: false,
    read: async () => "",
    sendText: async () => {},
    sendKey: async () => {},
    close() {},
  });
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    shell: { exec: async () => "ok" },
    processes: { spawn: async () => ({ output: "ok", exitCode: 0 }) },
    terminals: {
      list: async () => [],
      capabilities: async () => ["spawn"],
      attach: async () => surface(),
      spawn: async () => surface(),
    },
    onPresent() {},
    onSay() {},
  });
  await client.start();
  await delay(5);
  const messages = FakeWebSocket.last().outbound<{
    type: string;
    controls?: Array<{ channelId: string; actions: string[]; payloadSchema?: unknown }>;
    outputs?: Array<{ outputId: string; kind: string; primary?: boolean }>;
  }>();
  const controls = messages.filter((message) => message.type === "controls").at(-1)?.controls ?? [];
  assert.deepEqual(
    controls
      .filter((control) => ["shell", "process", "terminal"].includes(control.channelId))
      .map((control) => [control.channelId, control.actions]),
    [
      ["shell", ["exec"]],
      ["process", ["spawn"]],
      ["terminal", ["stream_terminal", "stream_terminal_attach"]],
    ],
  );
  assert.ok(controls.find((control) => control.channelId === "shell")?.payloadSchema);
  assert.ok(controls.find((control) => control.channelId === "process")?.payloadSchema);
  assert.ok(controls.find((control) => control.channelId === "terminal")?.payloadSchema);
  assert.deepEqual(messages.filter((message) => message.type === "outputs").at(-1)?.outputs, [
    { outputId: "display", kind: "display", label: "Display", primary: true },
    { outputId: "speaker", kind: "speaker", label: "Speaker", primary: true },
  ]);
  client.stop();
});

test("announces installed host brokers and structure only at exact schema-bound addresses", async () => {
  restoreWs = installFakeWebSocket();
  let captures = 0;
  const capturedChannels: Array<string | undefined> = [];
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    windows: {
      listWindows: async () => [],
      findWindow: async () => null,
      captureWindow: async () => null,
    },
    files: {
      fsRead: async () => "",
      fsWrite: async () => "ok",
      fsList: async () => "",
    },
    structure: {
      available: () => true,
      capture: async (channelId) => {
        captures++;
        capturedChannels.push(channelId);
        return { source: "test", elements: [] };
      },
    },
    ports: {
      available: () => true,
      list: async () => [],
      open: async () => ({ ok: true }),
      read: async () => ({ ok: true, base64: "" }),
      write: async () => ({ ok: true }),
    },
  });
  await client.start();
  await delay(5);
  const ws = FakeWebSocket.last();
  const controls =
    ws
      .outbound<{
        type: string;
        controls?: Array<{ channelId: string; actions: string[]; payloadSchema?: unknown }>;
      }>()
      .filter((message) => message.type === "controls")
      .at(-1)?.controls ?? [];
  for (const [channelId, action] of [
    ["windows", "stream_window"],
    ["files", "fs_read"],
    ["screen", "capture_structure"],
    ["ports", "dev_ports_list"],
  ] as const) {
    const spec = controls.find((control) => control.channelId === channelId);
    assert.ok(spec?.actions.includes(action), `${channelId}:${action}`);
    assert.ok((spec?.payloadSchema as Record<string, unknown> | undefined)?.[action]);
  }

  ws.pushMessage({
    type: "control",
    action: "capture_structure",
    requestId: "exact-structure",
    channelId: "screen",
    payload: { channelId: "screen" },
  });
  await delay(0);
  assert.deepEqual(capturedChannels, ["screen"]);
  assert.deepEqual(
    ws
      .outbound<{
        type: string;
        requestId?: string;
        result?: { ok?: boolean; channelId?: string };
      }>()
      .find((message) => message.requestId === "exact-structure")?.result,
    { ok: true, channelId: "screen", source: "test", elements: [] },
  );

  ws.pushMessage({
    type: "control",
    action: "capture_structure",
    requestId: "bad-structure",
    payload: { channelId: "screen", extra: true },
  });
  await delay(0);
  assert.equal(captures, 1);
  assert.equal(
    ws
      .outbound<{ type: string; requestId?: string; result?: { ok?: boolean } }>()
      .find((message) => message.requestId === "bad-structure")?.result?.ok,
    false,
  );

  ws.pushMessage({
    type: "control",
    action: "capture_structure",
    requestId: "missing-structure-address",
    payload: {},
  });
  await delay(0);
  assert.equal(captures, 1);
  assert.equal(
    ws
      .outbound<{ type: string; requestId?: string; result?: { ok?: boolean } }>()
      .find((message) => message.requestId === "missing-structure-address")?.result?.ok,
    false,
  );
  client.stop();
});

test("announces only implemented printer controls with action-keyed schemas", async () => {
  restoreWs = installFakeWebSocket();
  const ok = async () => ({ ok: true });
  const printer: PrinterControl = {
    printerType: "test-fdm",
    capabilities: ["temp", "laser"],
    available: () => true,
    start: ok,
    pause: ok,
    resume: ok,
    cancel: ok,
    home: ok,
    setTemp: ok,
    // Intentionally no setLaserPower: a declaration must not invent an executor from the capability.
    status: () => ({ phase: "idle", progressPct: 0 }),
  };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    printer,
    printerStatusIntervalMs: 60_000,
  });
  await client.start();
  await delay(5);
  const spec = FakeWebSocket.last()
    .outbound<{
      type: string;
      controls?: Array<{ channelId: string; actions: string[]; payloadSchema?: unknown }>;
    }>()
    .filter((message) => message.type === "controls")
    .at(-1)
    ?.controls?.find((control) => control.channelId === "printer");
  assert.ok(spec);
  assert.ok(spec.actions.includes("printer_set_temp"));
  assert.equal(spec.actions.includes("printer_set_laser"), false);
  assert.deepEqual(Object.keys(spec.payloadSchema as object), spec.actions);
  client.stop();
});

test("does not announce provider-enumerated outputs without a matching executor", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    outputs: {
      available: () => true,
      list: () => [
        { outputId: "monitor", kind: "display", label: "Monitor" },
        { outputId: "speaker", kind: "speaker", label: "Speaker" },
      ],
    },
  });
  await client.start();
  await delay(5);
  const outputs = FakeWebSocket.last()
    .outbound<{ type: string; outputs?: unknown[] }>()
    .filter((message) => message.type === "outputs")
    .at(-1)?.outputs;
  assert.deepEqual(outputs, []);
  client.stop();
});

test("callback-backed presence acknowledges success only after the renderer returns", async () => {
  restoreWs = installFakeWebSocket();
  const rendered: unknown[] = [];
  const whiteboard: unknown[] = [];
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    onPresent: async (scene) => void rendered.push(scene),
    onWhiteboard: (payload) => void whiteboard.push(payload),
  });
  await client.start();
  await delay(5);
  const ws = FakeWebSocket.last();
  ws.pushMessage({
    type: "control",
    action: "present",
    requestId: "present-1",
    payload: { channelId: "ctrl", scene: { kind: "face" } },
  });
  await delay(0);
  assert.deepEqual(rendered, [{ channelId: "ctrl", scene: { kind: "face" } }]);
  const replies = ws.outbound<{ type: string; requestId?: string; action?: string }>();
  assert.ok(replies.some((message) => message.type === "actuator" && message.action === "present"));
  assert.ok(
    replies.some(
      (message) => message.type === "action_result" && message.requestId === "present-1",
    ),
  );

  ws.pushMessage({
    type: "control",
    action: "whiteboard",
    requestId: "whiteboard-1",
    payload: {
      channelId: "ctrl",
      boardChannelId: "planning-board",
      op: { op: "clear" },
    },
  });
  await delay(0);
  assert.deepEqual(whiteboard, [
    {
      channelId: "ctrl",
      boardChannelId: "planning-board",
      op: { op: "clear" },
    },
  ]);
  assert.equal(
    ws
      .outbound<{ type: string; requestId?: string; result?: { ok?: boolean } }>()
      .find((message) => message.requestId === "whiteboard-1")?.result?.ok,
    true,
  );

  ws.pushMessage({
    type: "control",
    action: "whiteboard",
    requestId: "whiteboard-missing-board",
    payload: { channelId: "ctrl", op: { op: "clear" } },
  });
  await delay(0);
  assert.equal(whiteboard.length, 1);
  assert.equal(
    ws
      .outbound<{ type: string; requestId?: string; result?: { ok?: boolean } }>()
      .find((message) => message.requestId === "whiteboard-missing-board")?.result?.ok,
    false,
  );
  client.stop();
});

test("encoder-capable robot publishes state, describes its action space, and gates robot actions", async () => {
  restoreWs = installFakeWebSocket();
  const robot = new FakeRobot();
  const errors: unknown[] = [];
  const client = new HostClient({
    connect: {
      controlUrl: "https://api.x/rt/run/thr1",
      token: "tok",
      embodimentId: "robot-dev",
    },
    input: robot,
    robotStateIntervalMs: 60_000,
    fetchImpl: registerFetch(),
    onError: (error) => errors.push(error),
  });
  await client.start();
  await delay(5);
  const ws = FakeWebSocket.last();
  assert.equal(robot.connected, 1);
  const channels = ws
    .outbound<{ type: string; channels?: { channelId: string; kind: string }[] }>()
    .find((message) => message.type === "channels");
  assert.ok(
    channels?.channels?.some(
      (channel) => channel.channelId === "joints" && channel.kind === "joints",
    ),
  );
  const controls = ws
    .outbound<{ type: string; controls?: { channelId: string; actions: string[] }[] }>()
    .filter((message) => message.type === "controls")
    .at(-1)?.controls;
  assert.ok(
    controls?.some(
      (control) => control.channelId === "morphology" && control.actions.includes("describe"),
    ),
  );
  const data = ws
    .outbound<{ type: string; channelId?: string; format?: string; url?: string }>()
    .find(
      (message) =>
        message.type === "data" &&
        message.channelId === "joints" &&
        message.format === "commandagi/robot-state@1",
    );
  assert.ok(data?.url);
  const document = JSON.parse(
    Buffer.from(data!.url!.split(",")[1]!, "base64").toString("utf8"),
  ) as {
    schema: string;
    reference: RobotFrameReference;
    robots: {
      id: string;
      joints: Record<string, number>;
      actionSpace: { schema: string; reference: RobotFrameReference };
    }[];
  };
  assert.equal(document.schema, "commandagi/robot-state@1");
  assert.deepEqual(document.robots[0]?.joints, {
    shoulder: 0.25,
    gripper: 0.6,
  });
  assert.deepEqual(document.robots[0]?.actionSpace.reference, document.reference);

  ws.pushMessage({ type: "describe", requestId: "describe-1" });
  await delay(0);
  const described = ws
    .outbound<{
      type: string;
      requestId?: string;
      world?: {
        robots: { id: string; actionSpace: { schema: string; reference: RobotFrameReference } }[];
      };
    }>()
    .find((message) => message.type === "world_description" && message.requestId === "describe-1");
  assert.equal(described?.world?.robots[0]?.id, "robot-dev");
  assert.equal(described?.world?.robots[0]?.actionSpace.schema, "commandagi/robot-action@1");
  assert.deepEqual(described?.world?.robots[0]?.actionSpace.reference, document.reference);

  ws.pushMessage({
    type: "control",
    action: "describe",
    requestId: "describe-control-1",
    payload: { channelId: "morphology" },
  });
  await delay(0);
  const controlledDescription = ws
    .outbound<{
      type: string;
      requestId?: string;
      action?: string;
      result?: {
        ok?: boolean;
        robots?: { id: string; actionSpace: { schema: string } }[];
      };
    }>()
    .find(
      (message) => message.type === "action_result" && message.requestId === "describe-control-1",
    );
  assert.equal(controlledDescription?.action, "describe");
  assert.equal(controlledDescription?.result?.ok, true);
  assert.equal(controlledDescription?.result?.robots?.[0]?.id, "robot-dev");
  assert.equal(
    controlledDescription?.result?.robots?.[0]?.actionSpace.schema,
    "commandagi/robot-action@1",
  );

  const action = {
    channelId: "ctrl",
    schema: "commandagi/robot-action@1",
    robotId: "robot-dev",
    actionSequence: 1,
    basedOn: document.reference,
    kind: "joint_pose",
    valueSpace: "native",
    values: { shoulder: 0.4, gripper: 0.8 },
  };
  ws.pushMessage({
    type: "control",
    action: "robot_action",
    requestId: "act-1",
    payload: action,
  });
  await delay(0);
  assert.deepEqual(robot.executed, [{ type: "pose", pose: { shoulder: 0.4, gripper: 0.8 } }]);
  const firstResult = ws
    .outbound<{
      type: string;
      requestId?: string;
      result?: { ok?: boolean };
    }>()
    .find((message) => message.requestId === "act-1");
  assert.equal(firstResult?.result?.ok, true);

  ws.pushMessage({
    type: "control",
    action: "robot_action",
    requestId: "replay",
    payload: action,
  });
  await delay(0);
  assert.equal(robot.executed.length, 1);
  const replay = ws
    .outbound<{
      type: string;
      requestId?: string;
      result?: { ok?: boolean; error?: string };
    }>()
    .find((message) => message.requestId === "replay");
  assert.equal(replay?.result?.ok, false);
  assert.match(replay?.result?.error ?? "", /not newer/);

  robot.failPose = true;
  const second = { ...action, actionSequence: 2 };
  ws.pushMessage({
    type: "control",
    action: "robot_action",
    requestId: "write-fail",
    payload: second,
  });
  await delay(0);
  assert.equal(robot.executed.length, 1);
  assert.equal(
    ws
      .outbound<{ type: string; action?: string }>()
      .filter((message) => message.type === "actuator" && message.action === "robot_action").length,
    1,
    "a failed hardware write must not emit an actuator success",
  );
  robot.failPose = false;
  ws.pushMessage({
    type: "control",
    action: "robot_action",
    requestId: "write-retry",
    payload: second,
  });
  await delay(0);
  assert.equal(robot.executed.length, 2);
  assert.ok(errors.some((error) => String(error).includes("servo write failed")));

  // Emergency stop remains an exact live adapter declaration even without an optional schema.
  ws.pushMessage({ type: "control", action: "stop", payload: { channelId: "ctrl" } });
  await delay(0);
  assert.deepEqual(robot.executed.at(-1), { type: "stop", channelId: "ctrl" });
  client.stop();
});

test("describe on a host without an observable robot answers an empty world", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    connect: {
      controlUrl: "https://api.x/rt/run/thr1",
      token: "tok",
      embodimentId: "phone-dev",
    },
    fetchImpl: registerFetch(),
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({ type: "describe", requestId: "describe-empty" });
  await delay(0);
  const response = ws
    .outbound<{
      type: string;
      requestId?: string;
      world?: { robots?: unknown[]; objects?: unknown[] };
    }>()
    .find((message) => message.requestId === "describe-empty");
  assert.deepEqual(response?.world, { robots: [], objects: [] });
  client.stop();
});

test("control input addressed to a live terminal channel routes to its surface, not the desktop", async () => {
  restoreWs = installFakeWebSocket();
  const computer = new FakeComputer();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    input: computer,
  });
  const typed: string[] = [];
  const keys: string[] = [];
  const surface: TerminalSurface = {
    info: { kind: "tmux", id: "tmux:%1", title: "qc" },
    closed: false,
    read: async () => "",
    sendText: async (t) => void typed.push(t),
    sendKey: async (k) => void keys.push(k),
    close: () => {},
  };
  activeTerminals.set("term:tmux:%1", surface);
  try {
    await client.start();
    await delay(0);
    const ws = FakeWebSocket.last();
    ws.pushMessage({
      type: "control",
      action: "type",
      payload: { channelId: "term:tmux:%1", text: "echo hi" },
    });
    ws.pushMessage({
      type: "control",
      action: "key",
      payload: { channelId: "term:tmux:%1", key: "Return" },
    });
    ws.pushMessage({
      type: "control",
      action: "type",
      payload: { channelId: "keyboard", text: "desktop text" },
    });
    await delay(5);
    assert.deepEqual(typed, ["echo hi"]);
    assert.deepEqual(keys, ["Return"]);
    assert.deepEqual(computer.executed, [
      { type: "type", channelId: "keyboard", text: "desktop text" },
    ]);
    client.stop();
  } finally {
    activeTerminals.delete("term:tmux:%1");
  }
});

test("stream_tab attaches through the provider and REGISTERS the channel", async () => {
  // The bug this pins: `activeTabs` had no writer anywhere in the tree. `tabBridge` was accepted,
  // `tabStreams` was announced, three docstrings described `stream_tab` as live, and the verb had no
  // sink — so the whole tab plane was a capability that could be declared and never turned on. A test
  // that only checked `tabBridge` was stored would have passed throughout.
  restoreWs = installFakeWebSocket();
  const attached: string[] = [];
  let closed = 0;
  const bridge: TabProvider = {
    transport: "extension",
    available: async () => true,
    listTabs: async () => [
      { id: "t1", title: "Docs", url: "https://docs.example" },
      { id: "t2", title: "Mail", url: "https://mail.example" },
    ],
    attach: async (id) => {
      attached.push(id);
      return {
        async send() {
          return {};
        },
        close() {
          closed++;
        },
      } as unknown as TabSurface;
    },
  };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    tabBridge: bridge,
  });
  try {
    await client.start();
    await delay(0);
    const ws = FakeWebSocket.last();
    ws.pushMessage({
      type: "control",
      action: "stream_tab",
      requestId: "tab-1",
      payload: { channelId: "tabs", match: "mail" },
    });
    await delay(5);

    const reply = ws
      .outbound<{
        requestId?: string;
        result?: { ok?: boolean; channelId?: string; transport?: string };
      }>()
      .find((m) => m.requestId === "tab-1");
    assert.equal(reply?.result?.ok, true);
    assert.equal(reply?.result?.channelId, "tab:t2", "matched on title, not the first tab");
    assert.equal(reply?.result?.transport, "extension");
    assert.deepEqual(attached, ["t2"]);

    // THE POINT: the channel is registered, which is what routes control input to the tab rather than
    // to the desktop, and what lets capture_structure read a DOM.
    assert.ok(activeTabs.has("tab:t2"));

    // …and stream_remove closes the transport rather than merely forgetting it — a debugger attachment
    // left open is a banner the user cannot dismiss.
    ws.pushMessage({
      type: "control",
      action: "stream_remove",
      payload: { channelId: "tab:t2" },
    });
    await delay(5);
    assert.equal(activeTabs.has("tab:t2"), false);
    assert.equal(closed, 1);
    client.stop();
  } finally {
    activeTabs.delete("tab:t2");
  }
});

test("a tab remains a live adjustable visual/data stream without a desktop capture source", async () => {
  restoreWs = installFakeWebSocket();
  let captures = 0;
  const surface: TabSurface = {
    closed: false,
    screenshot: async () => {
      captures += 1;
      return "AAAA";
    },
    domText: async () => '{"title":"Docs","text":"live"}',
    viewport: async () => ({ w: 800, h: 600 }),
    click: async () => undefined,
    type: async () => undefined,
    key: async () => undefined,
    scroll: async () => undefined,
    close() {
      this.closed = true;
    },
  };
  const bridge: TabProvider = {
    transport: "extension",
    available: async () => true,
    listTabs: async () => [{ id: "live", title: "Docs", url: "https://docs.example" }],
    attach: async () => surface,
  };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    tabBridge: bridge,
    frameIntervalMs: 16,
  });
  try {
    await client.start();
    await delay(0);
    const ws = FakeWebSocket.last();
    ws.pushMessage({
      type: "control",
      action: "stream_tab",
      payload: { channelId: "tabs", tabId: "live" },
    });
    await delay(40);
    const messages = ws.outbound<{
      type: string;
      channelId?: string;
      kind?: string;
      channels?: Array<{ channelId: string; capabilities?: string[] }>;
    }>();
    const tabAnnouncement = messages
      .filter((message) => message.type === "channels")
      .flatMap((message) => message.channels ?? [])
      .find((channel) => channel.channelId === "tab:live");
    assert.deepEqual(tabAnnouncement?.capabilities, ["visual", "adjustable-cadence"]);
    assert.ok(captures > 0);
    assert.ok(
      messages.some((message) => message.type === "frame" && message.channelId === "tab:live"),
    );
    assert.ok(
      messages.some(
        (message) =>
          message.type === "data" && message.channelId === "tab:live" && message.kind === "tab",
      ),
    );
    assert.equal(
      messages.filter(
        (message) =>
          message.type === "data" && message.channelId === "tab:live" && message.kind === "tab",
      ).length,
      1,
      "an unchanged full-page DOM snapshot is not republished at visual frame rate",
    );
    client.stop();
    assert.equal(activeTabs.has("tab:live"), false);
    assert.equal(surface.closed, true);
  } finally {
    activeTabs.delete("tab:live");
  }
});

test("stream_tab with no transport at all refuses, and says how to get one", async () => {
  // THE CONTROL for the test above: without this, that one passes for a host that attaches anything.
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({
    type: "control",
    action: "stream_tab",
    requestId: "tab-2",
    payload: { channelId: "tabs" },
  });
  await delay(5);
  const reply = ws
    .outbound<{ requestId?: string; result?: { ok?: boolean; error?: string } }>()
    .find((m) => m.requestId === "tab-2");
  assert.equal(reply?.result?.ok, false);
  assert.match(String(reply?.result?.error), /not declared/);
  client.stop();
});

test("prompt_response resolves an askHuman promise", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  const answerP = client.askHuman("ask", "Which file?", ["a", "b"]);
  await delay(0);
  const prompt = ws.outbound<{ type: string; id?: string }>().find((m) => m.type === "prompt");
  assert.ok(prompt?.id);
  ws.pushMessage({ type: "prompt_response", id: prompt!.id, value: "a" });
  assert.equal(await answerP, "a");
  client.stop();
});

test("periodic trigger config marks due data without draining later one-shot events", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({
    type: "config",
    triggers: [
      {
        id: "force-clock",
        enabled: true,
        plane: "control",
        condition: { kind: "periodic", everyMs: 10_000 },
        effect: {
          kind: "sample",
          source: { embodimentId: "dev1", channelId: "force" },
          into: { kind: "agent" },
        },
        lastFiredAt: 0,
      },
    ],
  });
  await delay(0);
  client.publishData("force", "force", { url: "data:application/json,%7B%7D" });
  client.publishData("force", "force", { url: "data:application/json,%7B%22n%22%3A1%7D" });
  const samples = ws
    .outbound<{ type: string; channelId?: string; firedTriggerIds?: string[] }>()
    .filter((message) => message.type === "data" && message.channelId === "force");
  assert.equal(samples.length, 2);
  assert.deepEqual(samples[0]?.firedTriggerIds, ["force-clock"]);
  assert.deepEqual(samples[1]?.firedTriggerIds, undefined);
  client.stop();
});

test("one HostClient gate covers pushed camera frames and arbitrary structured phone/robot data", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    channel: { channelId: "cam-head", label: "Head camera", kind: "camera" },
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({
    type: "config",
    triggers: [
      {
        id: "camera-clock",
        enabled: true,
        plane: "control",
        condition: { kind: "periodic", everyMs: 10_000 },
        effect: {
          kind: "sample",
          source: { embodimentId: "dev1", channelId: "cam-head" },
          into: { kind: "agent" },
        },
      },
      {
        id: "force-alert",
        enabled: true,
        plane: "control",
        condition: {
          kind: "on_match",
          source: { embodimentId: "dev1", channelId: "force" },
          where: { op: "gt", path: "/newtons", value: 80 },
        },
        effect: { kind: "wake_agent" },
      },
    ],
  });
  await delay(0);
  client.pushFrame("cam-head", "data:image/jpeg;base64,FRAME", 8, 8);
  client.publishData("force", "force", {
    url: "data:application/json,%7B%22newtons%22%3A81%7D",
  });
  const messages = ws.outbound<{
    type: string;
    channelId?: string;
    kind?: string;
    firedTriggerIds?: string[];
    evaluatedTriggerIds?: string[];
  }>();
  assert.deepEqual(
    messages.find((message) => message.type === "frame" && message.channelId === "cam-head")
      ?.firedTriggerIds,
    ["camera-clock"],
  );
  assert.equal(
    messages.find((message) => message.type === "frame" && message.channelId === "cam-head")?.kind,
    "camera",
  );
  const force = messages.find(
    (message) => message.type === "data" && message.channelId === "force",
  );
  assert.deepEqual(force?.firedTriggerIds, ["force-alert"]);
  assert.deepEqual(force?.evaluatedTriggerIds, ["force-alert"]);
  client.stop();
});

test("malformed trigger replacement clears stale host authority and foreign sources never install", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  const trigger = (embodimentId: string, id: string) => ({
    id,
    enabled: true,
    plane: "control" as const,
    condition: { kind: "periodic", everyMs: 10_000 },
    effect: {
      kind: "sample",
      source: { embodimentId, channelId: "force" },
      into: { kind: "agent" },
    },
  });
  ws.pushMessage({ type: "config", triggers: [trigger("other", "foreign")] });
  client.publishData("force", "force", { url: "data:application/json,1" });
  ws.pushMessage({ type: "config", triggers: [trigger("dev1", "local")] });
  client.publishData("force", "force", { url: "data:application/json,2" });
  ws.pushMessage({ type: "config", triggers: null as never });
  client.publishData("force", "force", { url: "data:application/json,3" });
  const samples = ws
    .outbound<{ type: string; channelId?: string; firedTriggerIds?: string[] }>()
    .filter((message) => message.type === "data" && message.channelId === "force");
  assert.deepEqual(
    samples.map((sample) => sample.firedTriggerIds),
    [undefined, ["local"], undefined],
  );
  client.stop();
});

test("producer-supplied trigger receipt ids are replaced by bounded local evaluation", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  client.send({
    type: "data",
    channelId: "force",
    kind: "force",
    format: "force-v1",
    url: "data:application/json,%7B%22newtons%22%3A81%7D",
    firedTriggerIds: Array.from({ length: 20_000 }, () => "spoofed"),
    evaluatedTriggerIds: ["spoofed"],
  });
  const published = ws
    .outbound<{
      type: string;
      channelId?: string;
      firedTriggerIds?: string[];
      evaluatedTriggerIds?: string[];
    }>()
    .find((message) => message.type === "data" && message.channelId === "force");
  assert.equal(published?.firedTriggerIds, undefined);
  assert.equal(published?.evaluatedTriggerIds, undefined);
  client.stop();
});

test("publishData preserves private exact origin artifacts for hub admission", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  const origin = {
    source: { embodimentId: "phone", channelId: "camera" },
    ref: ".commandagi/cameras/phone/camera.mjpeg",
    at: 42,
  };
  client.publishData("objects", "objects", {
    url: "data:application/json,%5B%5D",
    origins: [origin],
    originArtifacts: [
      {
        origin,
        url: "data:image/jpeg;base64,FRAME",
        kind: "visual",
        format: "image/jpeg",
      },
    ],
  });

  const published = ws
    .outbound<{
      type: string;
      channelId?: string;
      origins?: unknown[];
      originArtifacts?: unknown[];
    }>()
    .find((message) => message.type === "data" && message.channelId === "objects");
  assert.deepEqual(published?.origins, [origin]);
  assert.deepEqual(published?.originArtifacts, [
    {
      origin,
      url: "data:image/jpeg;base64,FRAME",
      kind: "visual",
      format: "image/jpeg",
    },
  ]);
  client.stop();
});

test("pause/resume toggles status and gates capture", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    capture: new FakeComputer(),
    frameIntervalMs: 5,
  });
  await client.start();
  await delay(20);
  const ws = FakeWebSocket.last();
  ws.pushMessage({ type: "pause" });
  await delay(0);
  const before = ws.sent.length;
  await delay(20); // paused: no new frames
  const after = ws.sent.length;
  assert.ok(after - before <= 1, "no frames should stream while paused");
  assert.ok(
    ws
      .outbound<{ type: string; status?: string }>()
      .some((m) => m.type === "status" && m.status === "paused"),
  );
  client.stop();
});

test("non-reconnecting client fires onClosed when the socket closes", async () => {
  restoreWs = installFakeWebSocket();
  let closed = false;
  const client = new HostClient({
    connect: { controlUrl: "https://api.x/rt/run/s", token: "t", embodimentId: "d" },
    reconnect: false,
    fetchImpl: registerFetch(),
    onClosed: () => (closed = true),
  });
  await client.start();
  await delay(0);
  FakeWebSocket.last().close();
  await delay(0);
  assert.equal(closed, true);
});

/**
 * THE `clockEpoch` OPTION IS LOAD-BEARING, and until 2026-09-11 no caller used it.
 *
 * `createHostStampSource`'s default argument mints a fresh epoch, reached from a FIELD INITIALIZER —
 * so the epoch's real scope is one `HostClient` INSTANCE, not one process, and a host rebuilt while
 * its machine kept running announced a restart that never happened. Three substrates did exactly
 * that (`deployments/clients/computer-host-daemon`, `deployments/clients/chrome-extension`, `StandbyLoop`). The fix is this option, and the
 * option is only a fix if it actually reaches the stamps every consumer reads.
 *
 * The second half matters as much as the first: WITHOUT it, two clients must NOT share an epoch.
 * A memoized-by-accident epoch would make `packages/runtime/host-core/src/clock.ts`'s per-process default
 * silently global, and two genuinely different machines in one Node process would then look like one.
 */
test("clockEpoch is adopted, and two clients without one are two clocks", () => {
  const a = new HostClient({ baseUrl: "https://api.x", apiKey: "k", clockEpoch: "machine-1" });
  const b = new HostClient({ baseUrl: "https://api.x", apiKey: "k", clockEpoch: "machine-1" });
  assert.equal(a.getStampSource().clock.epoch, "machine-1");
  assert.equal(b.getStampSource().clock.epoch, "machine-1", "a supplied epoch is shared verbatim");

  const c = new HostClient({ baseUrl: "https://api.x", apiKey: "k" });
  const d = new HostClient({ baseUrl: "https://api.x", apiKey: "k" });
  assert.notEqual(
    c.getStampSource().clock.epoch,
    d.getStampSource().clock.epoch,
    "an unsupplied epoch is minted PER INSTANCE — which is exactly why a rebuilt host must supply one",
  );
});

test("stop says the machine is offline before closing, so the platform need not wait for its last frame to age out", async () => {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({ baseUrl: "https://api.x", apiKey: "cagi_test", fetchImpl: registerFetch() });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  client.stop();
  const statuses = ws.outbound<{ type: string; status?: string }>().filter((m) => m.type === "status");
  assert.equal(statuses.at(-1)?.status, "offline");
  assert.equal(ws.closed, true);
});

test("a link bound to a retired machine registers again instead of reconnecting to it forever", async () => {
  restoreWs = installFakeWebSocket();
  let registrations = 0;
  const probes: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) }) as Response;
    if (url.includes("/embodiment-threads")) {
      registrations += 1;
      assert.match(String(init?.body), /"hostId":"host-1"/);
      return json({ threadId: `thr${registrations}` });
    }
    if (url.includes("/connect-embodiment"))
      return json({
        embodimentId: `dev${registrations}`,
        containerId: "world1",
        token: `tok${registrations}`,
        controlUrl: `https://api.x/rt/run/thr${registrations}?embodiment=dev${registrations}`,
      });
    if (url.includes("/rt/run/")) {
      probes.push(url);
      // The runtime door: the retired machine's token is refused (403), the new one is not (the DO's 404 to a GET).
      return json({ error: "unauthorized" }, url.includes("token=tok1") ? 403 : 404);
    }
    return json({ error: "no route" }, 404);
  }) as typeof fetch;
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    hostId: "host-1",
    fetchImpl,
    reconnectBackoffMs: 5,
  });
  await client.start();
  await delay(0);
  assert.equal(client.getEmbodimentId(), "dev1");
  // The platform retires dev1: the live socket drops and every new one to it is refused.
  FakeWebSocket.refuse = (url) => url.includes("token=tok1");
  FakeWebSocket.last().close();
  for (let i = 0; i < 100 && client.getEmbodimentId() !== "dev2"; i++) await delay(10);
  await delay(20);
  try {
    assert.equal(registrations, 2, "registered again once");
    assert.equal(client.getEmbodimentId(), "dev2");
    assert.ok(probes.length >= 1 && probes.every((p) => p.startsWith("https://")), "asked over plain HTTP");
    assert.match(FakeWebSocket.last().url, /token=tok2/);
    assert.equal(client.getStatus(), "live");
  } finally {
    client.stop();
  }
});

test("a socket that cannot connect for want of network keeps its machine (no re-registration)", async () => {
  restoreWs = installFakeWebSocket();
  let registrations = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) =>
      ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }) as Response;
    if (url.includes("/embodiment-threads")) {
      registrations += 1;
      return json({ threadId: "thr1" });
    }
    if (url.includes("/connect-embodiment"))
      return json({ embodimentId: "dev1", containerId: "w", token: "tok1", controlUrl: "https://api.x/rt/run/thr1" });
    throw new TypeError("fetch failed"); // no network
  }) as typeof fetch;
  const client = new HostClient({ baseUrl: "https://api.x", apiKey: "k", fetchImpl, reconnectBackoffMs: 5 });
  await client.start();
  await delay(0);
  FakeWebSocket.refuse = () => true;
  FakeWebSocket.last().close();
  await delay(150);
  try {
    assert.equal(registrations, 1);
    assert.equal(client.getEmbodimentId(), "dev1");
    assert.ok(FakeWebSocket.instances.length > 3, "kept trying the same machine");
  } finally {
    client.stop();
  }
});

test("a socket the platform drops as soon as it opens backs off and says how it ended (not [object ErrorEvent])", async () => {
  // 2026-11-03: the platform's object for this machine refused every socket it had just accepted (its storage was
  // full), so each one opened and dropped with no close frame. An open reset the backoff, so the host dialled again
  // every second for the whole session, and logged the ErrorEvent as `[object ErrorEvent]`.
  restoreWs = installFakeWebSocket();
  const errors: string[] = [];
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "k",
    fetchImpl: registerFetch(),
    reconnectBackoffMs: 10,
    onError: (e) => errors.push(e instanceof Error ? e.message : String(e)),
  });
  await client.start();
  await delay(0);
  const before = FakeWebSocket.instances.length;
  FakeWebSocket.dropAfterOpen = () => true;
  FakeWebSocket.last().drop();
  await delay(400);
  try {
    // A socket that opens and drops at once is not a working link: the waits double (10, 20, 40, 80, 160 ms …), so
    // 400 ms holds about five dials, where a backoff reset by every open holds about forty.
    const dials = FakeWebSocket.instances.length - before;
    assert.ok(dials >= 2 && dials <= 7, `dials in 400 ms: ${dials}`);
    assert.ok(errors.length > 0, "the drop is reported");
    assert.ok(errors.every((m) => !m.includes("[object")), errors.join(" | "));
    assert.match(errors.at(-1)!, /1006/);
  } finally {
    FakeWebSocket.dropAfterOpen = null;
    client.stop();
  }
});

test("a dial the network refuses as Node 22 reports it (error, never close) is dialled again", async () => {
  restoreWs = installFakeWebSocket();
  let registrations = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) =>
      ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }) as Response;
    if (url.includes("/embodiment-threads")) {
      registrations += 1;
      return json({ threadId: "thr1" });
    }
    if (url.includes("/connect-embodiment"))
      return json({ embodimentId: "dev1", containerId: "w", token: "tok1", controlUrl: "https://api.x/rt/run/thr1" });
    throw new TypeError("fetch failed"); // the probe finds no network either
  }) as typeof fetch;
  const client = new HostClient({ baseUrl: "https://api.x", apiKey: "k", fetchImpl, reconnectBackoffMs: 5 });
  await client.start();
  await delay(0);
  const before = FakeWebSocket.instances.length;
  FakeWebSocket.refuseWithErrorOnly = () => true;
  FakeWebSocket.last().close(); // the network loss: the live socket dies
  for (let i = 0; i < 100 && FakeWebSocket.instances.length < before + 3; i++) await delay(10);
  try {
    // Without the end an `error` alone brings, the first refused dial is the last: one socket, never another.
    assert.ok(
      FakeWebSocket.instances.length >= before + 3,
      `dialled again after an error with no close: ${FakeWebSocket.instances.length - before}`,
    );
    assert.equal(registrations, 1, "kept its machine");
    assert.equal(client.getEmbodimentId(), "dev1");
  } finally {
    FakeWebSocket.refuseWithErrorOnly = null;
    client.stop();
  }
});

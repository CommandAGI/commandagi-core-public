/**
 * Host configuration — persisted to the OS config dir so the daemon survives restarts, and
 * overridable by env vars (what the Electron app and CI use). Nothing secret is logged.
 */
import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
// The machine-declaration validator lives in host-core, not here and not inlined: it has to consult
// `MACHINE_DRIVERS`, and background-service deliberately takes NO dependency on `@commandagi/core` (see
// present-helpers.ts — the same boundary). host-core already depends on core and is
// already this daemon's runtime, so it is the one place the rule can live once.
import { parseMachineDeclaration } from "@commandagi/host-core";

export interface HostConfig {
  /** API base. */
  baseUrl: string;
  /** A `cagi_…` API key or OAuth access token. */
  apiKey?: string;
  /** Friendly name shown for this embodiment. */
  embodimentName: string;
  /** Stream this computer to your own account when running. */
  available: boolean;
  /** Also list it on the rental marketplace (monetize). Requires a rental embodiment + poll URL. */
  monetize: boolean;
  /** Rental poll endpoint + token (set when monetize is enabled). */
  pollUrl?: string;
  pollToken?: string;
  /** Capture tuning. */
  frameIntervalMs: number;
  scale: number;
  jpegQuality: number;
  /**
   * Stream this computer's microphone (ffmpeg/sox/arecord clips) to the platform. Off unless the owner turns it on
   * (`"audio": true` in host.json, or COMMANDAGI_AUDIO=1): a share of the screen is not a request for the microphone.
   */
  audio?: boolean;
  /** Clip length per audio pull, ms. */
  audioIntervalMs?: number;
  /** Depth-camera (RealSense/Kinect) point-cloud source: file/FIFO or command emitting `cagipcd1`. */
  depthFile?: string;
  depthCommand?: string;
  /** Force/tactile source: a file/FIFO or command (argv string) emitting a `force-v1` JSON frame. */
  forceFile?: string;
  forceCommand?: string;
  /**
   * Optional native sensor helper (executable or `interpreter script…`) speaking the JSON-over-stdio
   * protocol — wraps librealsense/k4a (depth) and serial/HID (force). See src/native/bridge.ts.
   */
  nativeSensorHelper?: string;
  /**
   * Companion browser-extension ids allowed to reach the native-messaging bridge (the
   * load-unpacked id during development; the Web Store id once published). Empty ⇒ the bridge
   * still listens but no host manifest is registered (capability absent, honest report).
   */
  extensionIds?: string[];
  /** Disable the extension bridge + native-host registration entirely. Default on. */
  browserBridge?: boolean;
  /** Disable native a11y structure capture (DOM-eyes for non-tab channels). Default on. */
  structure?: boolean;
  /**
   * Electron desktop clipboard access. Both capabilities default off and can be enabled only from
   * the installed app's local UI; there is intentionally no environment-variable override.
   */
  desktopClipboard?: {
    readEnabled?: boolean;
    writeEnabled?: boolean;
  };
  /**
   * CommandAGI-owned desktop notifications. This is a local consent surface: it defaults off,
   * has no environment-variable override, and is never shared with rental sessions.
   */
  userNotifications?: {
    enabled?: boolean;
    soundEnabled?: boolean;
    previewMode?: "generic" | "title-only" | "full";
  };
  /** Local ports this host exposes under the embodiment's `dev/` tree (docs/architecture/platform/SERVERLESS_OS.md §2c). Each is
   *  an EXPLICIT opt-in — a port not listed here is unreachable (the host is the consent boundary).
   *  `tcp` forwards to a localhost port with no extra dep; `serial` needs `serialport` installed. */
  ports?: HostPortDecl[];
  /** Filesystem roots this host EXPORTS to the `remote-host` file broker (docs/architecture/platform/NETWORK_FS.md §4b).
   *  Each is an EXPLICIT opt-in — a path outside every exported root is unreachable (`not_exported`), the
   *  file analogue of `ports`. A `remote-host` Drive mount reads/lists/tails files under these on demand;
   *  the servo case exports the controller's log dir read-only. Absent ⇒ the host offers no file broker. */
  exports?: HostExportDecl[];
  /**
   * NAMED MOUNTS: this embodiment's list of "<user>'s <computer>" DRIVEs (docs/architecture/platform/SERVERLESS_OS.md §2j,
   * the multi-drive model) — a LOCAL CONSENT SURFACE like `desktopClipboard`/`userNotifications`: no
   * environment-variable override, edited only from the desktop app's Drives settings tab. Always contains
   * at least one entry, {@link DEFAULT_MOUNT_ID}, pre-seeded on a fresh install and rooted at the OS home
   * directory — the plain "share folders from my home directory" case is not a structurally different
   * mechanism, it's just the first, default instance of this same list. Additional entries are folders the
   * owner explicitly picked (any directory, not necessarily under the home directory), each independently
   * rooted, labeled, and visibility-gated.
   *
   * Each entry is default-deny — `visiblePaths` starts empty (or absent), so nothing under that mount's
   * root is reachable until the user checks a folder there. Every path in `visiblePaths`/`writablePaths`
   * is RELATIVE TO THAT ENTRY'S OWN `root` ("", "Documents", "Documents/Projects/foo") and grants read (or,
   * when in `writablePaths`, write) access to itself and everything below it; an ANCESTOR of an allowed
   * path stays listable (so the tree is navigable down to it) without exposing its other, unselected
   * contents.
   */
  namedMounts?: NamedMountDecl[];
  /**
   * FABRICATOR this host controls — a 3D printer, a laser cutter or a mill (docs/architecture/economy/ORG_ACTUATORS.md
   * §5). ABSENT by default. When set, the host attaches a {@link PrinterControl}: announces the machine's
   * `status` structured stream and dispatches the lifecycle verbs.
   *
   * The serial drivers (`fdm-serial`, `grbl`, `smoothie`) need `serialport` installed + the machine
   * plugged in; the network drivers (`octoprint`, `moonraker`, `prusalink`, `rrf`, `linuxcnc`) need
   * their endpoint to answer. Either way an unreachable machine reports `available() === false` rather
   * than pretending — the ⟨needs real host⟩ boundary. `mock` is an in-memory demo.
   *
   * **`driver` is required for anything but a plain Marlin serial printer**, and deliberately so: a URL
   * does not distinguish an OctoPrint farm from a Duet board from a Klipper printer from a Prusa, and a
   * serial path does not distinguish Marlin from GRBL from Smoothieware. The sharpest case is
   * `octoprint` versus `moonraker`: Moonraker's OctoPrint-compatibility shim covers the slicer upload
   * and not the lifecycle, so a Klipper machine declared as `octoprint` prints happily and then cannot
   * be paused or cancelled. `linuxcnc` additionally needs `programDir`, because its protocol has no way
   * to transfer a file, and `prusalink` takes `line` (which of the two PrusaLink servers it is).
   * See `HostPrinterDecl` in printer.ts for each driver's fields.
   *
   * Wired into the DIRECT (own-account) client only, never a rental standby, so a marketplace renter can
   * never drive your hardware.
   */
  printer?: HostPrinterDecl;
  /**
   * BIND TO AN ALREADY-REGISTERED EMBODIMENT instead of registering a new one — the far end of "Add a
   * machine". ABSENT by default.
   *
   * The platform registers the machine when somebody fills in the sheet (`POST
   * /threads/:id/connect-embodiment` mints the embodiment, its kind and its embodiment-scoped token);
   * what was missing was any way to hand those three values to a daemon, so the flow ended by printing
   * a config block and telling you where to paste it. With this set the daemon skips registration
   * entirely, which is why nothing here says what KIND of machine it is: the answer is already on the
   * server, decided when the row was created, and a second answer here could only disagree with it.
   *
   * Set from the environment ({@link loadConfig}) rather than saved to `host.json`, because the token
   * is a credential with an expiry and a config file is the wrong place for both.
   */
  connect?: HostConnectDecl;
}

/** An existing embodiment binding — the fields `POST /threads/:id/connect-embodiment` hands back. */
export interface HostConnectDecl {
  controlUrl: string;
  token: string;
  embodimentId?: string;
  containerId?: string;
}

/**
 * One fabricator a host opts into controlling (see {@link HostConfig.printer}).
 *
 * Declared once, in `printer.ts` beside `buildPrinter`, which is the only thing that reads it. It used
 * to be declared TWICE — a structurally identical copy here for the config schema and another there for
 * the builder — which is the exact shape that silently drifts: adding a driver in one place gives you a
 * builder that handles a value the config type refuses, or a config that accepts a value the builder
 * ignores. There is nothing to keep in sync now because there is only one.
 */
import type { HostPrinterDecl } from "./printer.js";
import { updateJsonFile } from "../../../../packages/runtime/local-host/versions.mjs";
export type { HostPrinterDecl };

/** The `namedMounts` entry id every config implicitly pre-seeds — the default whole-home-directory mount.
 *  Mirrors `DEFAULT_HOME_MOUNT_ID` in `@commandagi/core/remote-mounts` (background-service deliberately takes
 *  no dependency on that package), so the
 *  string is duplicated here rather than imported; keep the two in sync if either ever changes). */
export const DEFAULT_MOUNT_ID = "default";

/** One entry in a embodiment's `namedMounts` list (see {@link HostConfig.namedMounts}) — a "<user>'s
 *  <computer>" DRIVE rooted at one specific directory, with its own independent visibility. */
export interface NamedMountDecl {
  /** Stable id this mount is addressed by on the wire (`home_*` control payloads' `mountId` field, and
   *  the D1 `remote_mounts` row's `target.mountId`). Generated once when the mount is created; never
   *  reused after a mount is removed. */
  id: string;
  /** Absolute host directory this mount is rooted at. "" means the OS home directory (the default
   *  mount's convention — resolved to `homedir()` where the broker is actually constructed, not stored
   *  literally, since the config file must stay portable across a home-directory rename). */
  root: string;
  /** Display name for this mount ("Home directory", "Client Project X", …). */
  label: string;
  /** Paths RELATIVE TO THIS MOUNT'S OWN `root` that are visible (see {@link HostConfig.namedMounts}). */
  visiblePaths?: string[];
  /** Subset of `visiblePaths` that also permit writes. A path here that isn't in `visiblePaths` grants
   *  nothing — visibility is the prerequisite, writability narrows it further, never the reverse. */
  writablePaths?: string[];
}

/** One filesystem root a host opts into exporting to the file broker (see {@link HostConfig.exports}). */
export interface HostExportDecl {
  /** Stable id the mount's `target.root` addresses this export by ("logs", "scratch", …). */
  name: string;
  /** Absolute host path this export roots at (e.g. "/var/log/servo"). */
  path: string;
  /** When true, `fs_write_bytes` is permitted under this root; else it's read-only (the default). */
  writable?: boolean;
}

/** One local port a host opts into exposing (see {@link HostConfig.ports}). */
export interface HostPortDecl {
  portId: string;
  kind: "serial" | "hid" | "usb" | "tcp";
  /** serial: "/dev/ttyUSB0" | "COM3"; tcp: "3000" | "host:port"; hid/usb: a embodiment path/id. */
  path: string;
  label?: string;
  /** serial baud (default 9600). */
  baud?: number;
}

const DEFAULTS: HostConfig = {
  baseUrl: "https://api.commandagi.com",
  embodimentName: hostname() || "My computer",
  available: false,
  monetize: false,
  frameIntervalMs: 1000,
  scale: 0.75,
  jpegQuality: 60,
  audio: false,
};

/**
 * `~/.commandagi/host.json` — the machine's host config lives in the commandagi user folder beside `daemon.json`, the
 * one-host-per-machine record that the unified local host (packages/runtime/local-host/service.mjs) and this package
 * share, so `commandagi daemon`, the desktop app and `workbench:dev` all find the same host.
 */
export function configPath(): string {
  const base =
    process.env.COMMANDAGI_CONFIG_DIR ||
    process.env.COMMANDAGI_USER_DIR ||
    join(homedir(), ".commandagi");
  return join(base, "host.json");
}

export function loadConfig(): HostConfig {
  let fromFile: Partial<HostConfig> = {};
  try {
    fromFile = JSON.parse(readFileSync(configPath(), "utf8")) as Partial<HostConfig>;
  } catch {
    /* first run — use defaults */
  }
  const cfg: HostConfig = { ...DEFAULTS, ...fromFile };
  // Every host has the home-directory mount, empty (default-deny) until the owner lists folders in it.
  if (!cfg.namedMounts?.length) {
    cfg.namedMounts = [
      { id: DEFAULT_MOUNT_ID, root: "", label: "Home directory", visiblePaths: [], writablePaths: [] },
    ];
  }
  // Env overrides (used by Electron / CI).
  if (process.env.COMMANDAGI_BASE_URL) cfg.baseUrl = process.env.COMMANDAGI_BASE_URL;
  if (process.env.COMMANDAGI_API_KEY) cfg.apiKey = process.env.COMMANDAGI_API_KEY;
  if (process.env.COMMANDAGI_EMBODIMENT_NAME)
    cfg.embodimentName = process.env.COMMANDAGI_EMBODIMENT_NAME;
  if (process.env.COMMANDAGI_POLL_URL) cfg.pollUrl = process.env.COMMANDAGI_POLL_URL;
  if (process.env.COMMANDAGI_POLL_TOKEN) cfg.pollToken = process.env.COMMANDAGI_POLL_TOKEN;
  if (process.env.COMMANDAGI_AUDIO === "1" || process.env.COMMANDAGI_AUDIO === "true") cfg.audio = true;
  if (process.env.COMMANDAGI_AUDIO === "0" || process.env.COMMANDAGI_AUDIO === "false")
    cfg.audio = false;
  if (process.env.COMMANDAGI_DEPTH_FILE) cfg.depthFile = process.env.COMMANDAGI_DEPTH_FILE;
  if (process.env.COMMANDAGI_DEPTH_CMD) cfg.depthCommand = process.env.COMMANDAGI_DEPTH_CMD;
  if (process.env.COMMANDAGI_FORCE_FILE) cfg.forceFile = process.env.COMMANDAGI_FORCE_FILE;
  if (process.env.COMMANDAGI_FORCE_CMD) cfg.forceCommand = process.env.COMMANDAGI_FORCE_CMD;
  if (process.env.COMMANDAGI_NATIVE_SENSOR_HELPER)
    cfg.nativeSensorHelper = process.env.COMMANDAGI_NATIVE_SENSOR_HELPER;
  if (process.env.COMMANDAGI_EXTENSION_IDS)
    cfg.extensionIds = process.env.COMMANDAGI_EXTENSION_IDS.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  if (
    process.env.COMMANDAGI_BROWSER_BRIDGE === "0" ||
    process.env.COMMANDAGI_BROWSER_BRIDGE === "false"
  )
    cfg.browserBridge = false;
  // COMMANDAGI_PORTS: a JSON array of HostPortDecl to expose under the embodiment's dev/ tree.
  if (process.env.COMMANDAGI_PORTS) {
    try {
      const parsed = JSON.parse(process.env.COMMANDAGI_PORTS);
      if (Array.isArray(parsed)) cfg.ports = parsed as HostPortDecl[];
    } catch {
      /* ignore malformed COMMANDAGI_PORTS */
    }
  }
  // COMMANDAGI_EXPORTS: a JSON array of HostExportDecl to expose to the remote-host file broker.
  if (process.env.COMMANDAGI_EXPORTS) {
    try {
      const parsed = JSON.parse(process.env.COMMANDAGI_EXPORTS);
      if (Array.isArray(parsed)) cfg.exports = parsed as HostExportDecl[];
    } catch {
      /* ignore malformed COMMANDAGI_EXPORTS */
    }
  }
  // COMMANDAGI_PRINTER: the fabricator declaration (a JSON HostPrinterDecl), so a machine can be
  // configured by the process that starts the daemon rather than only by hand-editing host.json. This
  // is the half of "Add a machine" the platform could not reach: the sheet has the declaration —
  // correct by construction, built from the same catalog the driver is built from — and until now had
  // nowhere to send it, so it printed the JSON and named the file.
  //
  // **It THROWS on a value it cannot use, unlike the two branches above, and the difference is
  // deliberate — do not "make it consistent" by softening it.** A malformed COMMANDAGI_PORTS costs you
  // a dev port. A malformed COMMANDAGI_PRINTER costs you the entire reason the daemon was started: it
  // would come up as an ordinary computer, register on the wrong fleet, announce no machine status
  // channel, and answer every fabrication verb with "no printer" — with nothing anywhere saying why.
  // Silence is affordable for an optional capability and is not affordable for the machine itself.
  if (process.env.COMMANDAGI_PRINTER) {
    cfg.printer = parseMachineDeclaration(
      process.env.COMMANDAGI_PRINTER,
      "COMMANDAGI_PRINTER",
    ) as HostPrinterDecl;
  }
  // COMMANDAGI_CONTROL_URL + COMMANDAGI_TOKEN (+ COMMANDAGI_EMBODIMENT_ID / COMMANDAGI_CONTAINER_ID):
  // bind to the embodiment the platform already minted instead of registering a fresh one. The same
  // three names the connect sheet prints and the same three the container runtime reads, so one
  // vocabulary covers a docker computer and a bare-metal machine tool.
  //
  // Both halves are required together: a control URL with no token cannot open the socket, and a token
  // with no URL has nothing to open. Half a binding is a misconfiguration, so it is named as one rather
  // than quietly falling back to registering a second embodiment for a machine that already has one.
  if (process.env.COMMANDAGI_CONTROL_URL || process.env.COMMANDAGI_TOKEN) {
    const controlUrl = process.env.COMMANDAGI_CONTROL_URL;
    const token = process.env.COMMANDAGI_TOKEN;
    if (!controlUrl || !token)
      throw new Error(
        "COMMANDAGI_CONTROL_URL and COMMANDAGI_TOKEN must be set together (one without the other cannot bind)",
      );
    cfg.connect = {
      controlUrl,
      token,
      embodimentId: process.env.COMMANDAGI_EMBODIMENT_ID || undefined,
      containerId: process.env.COMMANDAGI_CONTAINER_ID || undefined,
    };
  }
  return cfg;
}

/**
 * Change some keys of host.json. host.json carries the account key (`apiKey`, the one place the key lives, a plain
 * file that moves with the folder to another machine: docs/devices.md § the account key) and is shared with the
 * account, the platform link and the device network, so this is a read-modify-write against the version read
 * (packages/runtime/local-host/versions.mjs `updateJsonFile`): only the keys in `patch` change, on the file as it is
 * now, never over another writer's change; a key set to `undefined` is removed. Written owner-only (0600) every time.
 * Environment overrides (`loadConfig`) are never written back.
 */
export async function saveConfig(patch: Partial<HostConfig>): Promise<HostConfig> {
  return (await updateJsonFile(configPath(), (current) => ({ ...current, ...patch }), { mode: 0o600 })) as HostConfig;
}

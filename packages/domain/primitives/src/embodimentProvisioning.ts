import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import { gcm } from "@noble/ciphers/aes";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";
import { randomBytes } from "@noble/ciphers/webcrypto";

/**
 * CommandAGI embodiment BLE provisioning contract — the single, **embodiment-agnostic** source of truth shared by:
 *   - the firmware (which mirrors these UUIDs as `#define`s — keep in sync),
 *   - the web/desktop BLE client (`deployments/platform/cloudflare/web-app-worker/src/lib/embodimentBle.ts`),
 *   - the mobile native BLE bridge (`deployments/clients/expo-mobile-app/src/bleBridge.ts`).
 *
 * Cameras and the robot arm (and any future hardware — rover, sensor, …) share ONE BLE provisioning
 * service: a factory-fresh embodiment advertises {@link CAGI_EMBODIMENT_SERVICE_UUID} so our apps can *recognize*
 * it in a scan ("a CommandAGI embodiment", not just some BLE peripheral). Only {@link EmbodimentInfo.kind}
 * distinguishes them, so the app can scan once and filter to the kind the user is adding. The app reads
 * INFO to learn what it is, writes PROVISION with the user's Wi-Fi creds **plus a per-embodiment `cagi_` API
 * key** (so the embodiment is "logged in under your account"), and subscribes to STATUS to watch it come
 * online. Once provisioned the embodiment self-registers a world thread and streams.
 *
 * UUIDs are fixed 128-bit values; the `c0a1` ("coai") prefix is our mnemonic so they're easy to spot in a
 * sniffer. The VALUES are unchanged from the original camera-only contract, so already-provisioned cameras
 * still match on re-pair. Do not change them without bumping the firmware in lockstep.
 */
export const CAGI_EMBODIMENT_SERVICE_UUID = "c0a1d61c-0001-4a17-9c0a-1d61cab00001";

/** INFO — read. JSON {@link EmbodimentInfo}: who this embodiment is, so the app can recognize/match it. */
export const CAGI_EMBODIMENT_CHAR_INFO_UUID = "c0a1d61c-0002-4a17-9c0a-1d61cab00001";
/** STATUS — read + notify. JSON {@link EmbodimentStatus}: live provisioning/streaming state. */
export const CAGI_EMBODIMENT_CHAR_STATUS_UUID = "c0a1d61c-0003-4a17-9c0a-1d61cab00001";
/** PROVISION — write. JSON {@link EmbodimentProvisioning}: Wi-Fi creds + account API key + name. */
export const CAGI_EMBODIMENT_CHAR_PROVISION_UUID = "c0a1d61c-0004-4a17-9c0a-1d61cab00001";
/** COMMAND — write. One of {@link EmbodimentCommand}: identify / reboot / factory-reset. */
export const CAGI_EMBODIMENT_CHAR_COMMAND_UUID = "c0a1d61c-0005-4a17-9c0a-1d61cab00001";
/**
 * HID — write (no response). A {@link HidControl} intent the **control relay** (`kind: "relay"`)
 * injects into the paired phone as a Bluetooth HID mouse/keyboard report — the cross-app pointer that
 * drives UX in apps with no accessibility tree (games, DRM'd views) and on iOS, where a third-party app
 * cannot synthesize touch into other apps but the OS *does* accept a paired BT pointer system-wide
 * (AssistiveTouch). The phone app writes normalized intents here; the relay firmware maps them to raw
 * HID reports. Present only on relays; other kinds don't expose it. See {@link encodeHidControl}. */
export const CAGI_EMBODIMENT_CHAR_HID_UUID = "c0a1d61c-0006-4a17-9c0a-1d61cab00001";

/** The negotiated MTU we ask for so the whole PROVISION payload fits in one logical write. */
export const CAGI_EMBODIMENT_MTU = 512;

/**
 * The kinds of CommandAGI embodiment that share this BLE provisioning service. Modeled as extensible: to add
 * a new kind (e.g. `"rover"`, `"sensor"`), add ONE entry here and one row to {@link CAGI_EMBODIMENT_KIND_META}.
 * New hardware reuses the SAME service + characteristic UUIDs — only {@link EmbodimentInfo.kind} distinguishes
 * them, so the app scans once and filters to the kind the user is adding.
 */
export const CAGI_EMBODIMENT_KINDS = ["camera", "arm", "relay"] as const;
/**
 * The first-class BLE embodiment-kind union. Named `CagiEmbodimentKind` (not `EmbodimentKind`) because
 * `ontology.ts` already exports a different `EmbodimentKind` (the computer-input embodiment preset). This is the
 * kind the pairing flow filters/labels by — extend it by adding to {@link CAGI_EMBODIMENT_KINDS} +
 * {@link CAGI_EMBODIMENT_KIND_META}.
 */
export type CagiEmbodimentKind = (typeof CAGI_EMBODIMENT_KINDS)[number];

/**
 * Per-kind metadata: the consumer-grade display label (no hardware jargon — this is what the user sees in
 * the pairing flow and rails, e.g. "Connect my robot arm") and the BYO embodiment/resource class the
 * provisioned embodiment registers as. Adding a kind = adding one row here.
 */
export const CAGI_EMBODIMENT_KIND_META: Record<
  CagiEmbodimentKind,
  { label: string; labelPlural: string; labelLower: string; embodimentClass: string }
> = {
  camera: {
    label: "Camera",
    labelPlural: "Cameras",
    labelLower: "camera",
    embodimentClass: "byo.camera",
  },
  arm: {
    label: "Robot arm",
    labelPlural: "Robot arms",
    labelLower: "robot arm",
    embodimentClass: "byo.robot",
  },
  // The control relay is an INPUT ACCESSORY, not a streaming embodiment: it pairs to a phone as a BT HID
  // pointer/keyboard so the phone becomes an agent-controllable embodiment across all apps. It self-registers
  // no world of its own — the paired phone is the embodiment that streams + takes input; the relay just makes
  // that phone's OS accept synthesized pointer/key events. `embodimentClass` is the accessory tag.
  relay: {
    label: "Control relay",
    labelPlural: "Control relays",
    labelLower: "control relay",
    embodimentClass: "byo.relay",
  },
};

/**
 * Consumer-grade display labels per embodiment kind (singular / plural / lowercase).
 * Derived from {@link CAGI_EMBODIMENT_KIND_META}; kept as its own export for the pairing UI.
 */
export const CAGI_EMBODIMENT_LABELS: Record<
  CagiEmbodimentKind,
  { one: string; many: string; lower: string }
> = {
  camera: { one: "Camera", many: "Cameras", lower: "camera" },
  arm: { one: "Robot arm", many: "Robot arms", lower: "robot arm" },
  relay: { one: "Control relay", many: "Control relays", lower: "control relay" },
};

/** What the firmware reports on the INFO characteristic — read once when the app connects. */
export const EmbodimentInfo = lazySchema(() => z.object({
  /** Which CommandAGI embodiment this is. The embodiment declares it — no default; cameras report `"camera"`,
   *  the robot arm reports `"arm"`, over the SAME service. */
  kind: z.enum(CAGI_EMBODIMENT_KINDS),
  /** Human board/model, e.g. "CommandAGI Camera". Shown in the picker. */
  model: z.string().default("CommandAGI embodiment"),
  /** Firmware version, e.g. "1.0.0". */
  fw: z.string().default("0.0.0"),
  /** Stable hardware id (the eFuse MAC) — used to dedupe and as a suggested embodiment name suffix. */
  hwid: z.string(),
  /** Default suggested name (editable by the user before provisioning). */
  name: z.string().default("CommandAGI embodiment"),
  /** Whether the embodiment is already provisioned (has stored creds) — app can offer "re-provision". */
  provisioned: z.boolean().default(false),
  /** Camera-only: whether an INMP441 I2S mic was detected — the camera can also stream audio. Drives the
   *  app's "audio-capable" badge and the mic start/stop toggle. Absent/false on non-cameras. */
  mic: z.boolean().default(false),
  /** When true, the PROVISION write must be PIN-sealed (see {@link sealProvisioning}); the firmware
   *  rejects plaintext. False/absent = plaintext mode. */
  secure: z.boolean().default(false),
  /** Per-boot random salt (hex) the firmware publishes so the app can derive the same PIN key. */
  salt: z.string().optional(),

  // ── Verified-camera SKU capabilities (docs/architecture/platform/CAMERAS.md, docs/architecture/trust/INTEGRITY.md §6) ──────
  // A plain embodiment leaves all four at their neutral defaults, so this block is transparent to the
  // stock AI-Thinker board and every existing EmbodimentInfo consumer. When a verified-SKU unit is
  // present, the firmware advertises what it physically carries here and the provisioning flow
  // persists it into the embodiment record (Phase 2a columns `sensors` / `has_tamper` / `has_secure_element`
  // / `attest_cert`). These are DECLARATIONS, never a channel by which a unit certifies itself: what a
  // recording proves comes from its seals and the seal key's certificate (docs/integrity.md).
  /**
   * The independent sensor modalities this unit can capture, e.g. `["rgb","lidar","ir","emi"]`. Each
   * extra modality that CORROBORATES a capture raises the source's anti-replay hardness (a screen
   * replay must fool LiDAR depth + IR thermal + display-EMI simultaneously, not just RGB pixels). The
   * platform reads the live modality set from actual frames; this is the embodiment's static claim of what
   * it has wired. `["rgb"]` (or `[]`) is a single-modality camera — no fusion benefit, no penalty.
   */
  sensors: z.array(z.string()).default([]),
  /**
   * Whether the chassis carries a tamper switch (a normally-closed loop broken when the enclosure is
   * opened). Its live reading belongs in a seal's signed `status.envelope` (docs/integrity.md). This is
   * tamper-EVIDENT, not tamper-PROOF (see the firmware `tamper.cpp` caveat).
   */
  tamper: z.boolean().default(false),
  /**
   * Whether the Ed25519 signing key lives in a discrete Ed25519-capable secure element (NXP SE050-class
   * — NOT the ECDSA-P-256-only ATECC608, which cannot sign what the platform verifies) rather than in
   * ESP32 NVS: the private key is generated inside the SE and never leaves it, so even full firmware
   * compromise cannot exfiltrate it. False = the key is a NVS-stored seed. What a verifier believes comes
   * from the key's certificate (`key: secure-element`), not from this flag.
   */
  secureElement: z.boolean().default(false),
  /**
   * The secure element's factory attestation certificate (PEM/base64), provisioned into the embodiment record
   * when present. It lets the platform verify — against the SE vendor's root — that the advertised signing
   * public key was genuinely generated inside a genuine secure element on THIS unit, closing the gap where
   * a cloned/emulated embodiment could simply claim `secureElement: true`. Absent on non-SE units.
   */
  attestCert: z.string().optional(),
  /**
   * The public half of the key the unit made to seal its streams (base64 DER SubjectPublicKeyInfo, Ed25519 or P-256).
   * The app sends it as `sealSpki` when it claims the unit, and the platform certifies it with the device CA
   * (docs/integrity.md § the factory). The private half never leaves the unit.
   */
  sealSpki: z.string().optional(),
}));
export type EmbodimentInfo = z.infer<typeof EmbodimentInfo>;

/** Lifecycle states the firmware publishes on STATUS (notify). Drives the app's progress UI. */
export const CAGI_EMBODIMENT_STATES = [
  "idle", // factory-fresh / cleared: advertising, awaiting provisioning
  "wifi_connecting", // got creds, joining the LAN
  "wifi_failed", // bad SSID/PSK or out of range — app should let the user retry
  "registering", // online; calling POST /worlds + connect-embodiment with the API key
  "register_failed", // API key invalid/revoked or API unreachable
  "streaming", // live: pushing frames/audio; visible in the dashboard
  "paused", // online + registered, but every sensor was turned off by the operator (remote stop)
  "error", // unexpected (init failed, etc.) — see `error`
] as const;
export type EmbodimentState = (typeof CAGI_EMBODIMENT_STATES)[number];

export const EmbodimentStatus = lazySchema(() => z.object({
  state: z.enum(CAGI_EMBODIMENT_STATES),
  /** LAN IP once connected (helps the user confirm the right embodiment). */
  ip: z.string().optional(),
  /** Thread id the embodiment registered, once streaming — the app can deep-link to it. */
  threadId: z.string().optional(),
  /** Embodiment id within that thread. */
  embodimentId: z.string().optional(),
  /** Free-text detail for the *_failed / error states. */
  error: z.string().optional(),
}));
export type EmbodimentStatus = z.infer<typeof EmbodimentStatus>;

/**
 * The provisioning blob the app writes (one logical write, ≤ {@link CAGI_EMBODIMENT_MTU} bytes). The
 * `apiKey` is a freshly-minted, per-embodiment, revocable `cagi_` user key — revoking it on the API-keys
 * page instantly logs the embodiment out. `apiBaseUrl` lets us point dev embodiments at api-dev.
 */
export const EmbodimentProvisioning = lazySchema(() => z.object({
  ssid: z.string().min(1).max(63),
  psk: z.string().max(63).default(""), // empty = open network
  apiBaseUrl: z.string().url().default("https://api.commandagi.com"),
  apiKey: z.string().min(8).max(200),
  embodimentName: z.string().max(60).optional(),
}));
export type EmbodimentProvisioning = z.infer<typeof EmbodimentProvisioning>;

/** Single-token commands written to the COMMAND characteristic. */
export const CAGI_EMBODIMENT_COMMANDS = ["identify", "reboot", "factory-reset"] as const;
export type EmbodimentCommand = (typeof CAGI_EMBODIMENT_COMMANDS)[number];

/** Encode a provisioning payload to the bytes written over BLE (compact JSON, UTF-8). Used only in
 *  the plaintext mode (INFO.secure === false). When INFO.secure is true, use
 *  {@link sealProvisioning} instead — the firmware rejects plaintext. */
export function encodeProvisioning(p: EmbodimentProvisioning): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(EmbodimentProvisioning.parse(p)));
}

// ── PIN-keyed sealing (defends the Wi-Fi password + account key against a BLE eavesdropper) ───────
// Scheme (must match the firmware's crypto.cpp exactly):
//   key   = HKDF-SHA256(ikm = utf8(PIN), salt = INFO.salt bytes, info = "cagi-cam-prov-v1", len = 32)
//   wire  = IV(12) || AES-256-GCM(key, IV, plaintext = utf8(JSON))  // GCM tag (16B) appended by noble
// The PIN is an out-of-band secret (printed on the embodiment / its label). A sniffer without it can't
// read or forge the payload.

/** HKDF `info` string — bump the version suffix if the wire format ever changes. (Value unchanged from
 *  the camera-only contract so already-provisioned cameras still derive the same key.) */
export const CAGI_PROV_HKDF_INFO = "cagi-cam-prov-v1";
export const CAGI_PROV_IV_LEN = 12;

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/[^0-9a-fA-F]/g, "");
  const out = new Uint8Array(clean.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

/** Derive the 32-byte AES key from the user's PIN and the embodiment's INFO.salt (hex). */
export function deriveProvisioningKey(pin: string, saltHex: string): Uint8Array {
  const ikm = new TextEncoder().encode(pin);
  const salt = hexToBytes(saltHex);
  const info = new TextEncoder().encode(CAGI_PROV_HKDF_INFO);
  return hkdf(sha256, ikm, salt, info, 32);
}

/**
 * Seal a provisioning payload for a secure embodiment: derive the PIN key, AES-256-GCM encrypt the JSON,
 * and prepend a random 12-byte IV. The returned bytes go straight to the PROVISION characteristic.
 *
 * `rng` supplies the IV entropy. It defaults to WebCrypto (`crypto.getRandomValues`, present in
 * browsers/Electron/Node). React Native/Hermes has no global WebCrypto, so the mobile caller passes
 * `expo-crypto`'s `getRandomBytes`.
 */
export function sealProvisioning(
  p: EmbodimentProvisioning,
  pin: string,
  saltHex: string,
  rng: (n: number) => Uint8Array = randomBytes,
): Uint8Array {
  const key = deriveProvisioningKey(pin, saltHex);
  const iv = rng(CAGI_PROV_IV_LEN);
  const plaintext = encodeProvisioning(p);
  const ct = gcm(key, iv).encrypt(plaintext); // ciphertext || 16-byte tag
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return out;
}

/** Inverse of {@link sealProvisioning} — used by tests (the firmware does this with mbedtls). */
export function openSealedProvisioning(
  wire: Uint8Array,
  pin: string,
  saltHex: string,
): EmbodimentProvisioning {
  const key = deriveProvisioningKey(pin, saltHex);
  const iv = wire.subarray(0, CAGI_PROV_IV_LEN);
  const ct = wire.subarray(CAGI_PROV_IV_LEN);
  const plaintext = gcm(key, iv).decrypt(ct);
  return EmbodimentProvisioning.parse(JSON.parse(new TextDecoder().decode(plaintext)));
}

// ── HID control intents (the control relay's wire format) ─────────────────────────────────────────
//
// The phone app writes these to {@link CAGI_EMBODIMENT_CHAR_HID_UUID}; the relay firmware maps each intent
// onto raw Bluetooth HID reports it emits to the paired phone (a mouse + keyboard + digitizer composite).
// This is deliberately the SAME canonical vocabulary as host-core's `ControlAction` (click/move/type/
// key/scroll/drag) so a single control wire drives desktops, VMs, and now phones — the relay is just
// another {@link InputAdapter} backend. Coordinates come in TWO forms because BT HID supports both:
//   • `moveTo`  — ABSOLUTE, normalized 0..1 of the screen (a HID *digitizer*/absolute-pointer report).
//                 Preferred: a tap at (x,y) needs no knowledge of the current cursor position.
//   • `move`    — RELATIVE dx/dy in HID mouse units (a standard relative mouse report). Fallback for
//                 relays whose firmware only implements a boot-protocol mouse.
// Buttons default to the primary (left) button. Keys use the same xdotool-style names host-core maps
// elsewhere (`key-map`), so "ctrl+shift+t" / "Return" / "a" are all valid; the firmware owns the
// name→HID-usage table (mirrored from the host key maps). Keep this union in sync with the firmware.

/** A pointer button a relay report can press. */
export const HID_BUTTONS = ["left", "right", "middle"] as const;
export type HidButton = (typeof HID_BUTTONS)[number];

export const HidControl = lazySchema(() => z.discriminatedUnion("t", [
  /** Absolute pointer position, normalized 0..1 of the screen (digitizer report). */
  z.object({ t: z.literal("moveTo"), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  /** Relative pointer motion in HID mouse units (boot-protocol mouse fallback). */
  z.object({ t: z.literal("move"), dx: z.number(), dy: z.number() }),
  /** Press a button down (held until `up`) — for drags. */
  z.object({ t: z.literal("down"), button: z.enum(HID_BUTTONS).default("left") }),
  /** Release a held button. */
  z.object({ t: z.literal("up"), button: z.enum(HID_BUTTONS).default("left") }),
  /** A full press+release at the current position (optionally after a `moveTo`). */
  z.object({
    t: z.literal("click"),
    button: z.enum(HID_BUTTONS).default("left"),
    count: z.number().int().min(1).max(3).default(1),
  }),
  /** Wheel scroll: +dy scrolls down, +dx scrolls right, in HID wheel detents. */
  z.object({ t: z.literal("scroll"), dx: z.number().default(0), dy: z.number().default(0) }),
  /** Type a UTF-8 string (the firmware emits the keypress sequence). */
  z.object({ t: z.literal("type"), text: z.string() }),
  /** A key chord by name, e.g. "Return", "ctrl+shift+t", "cmd+space". */
  z.object({ t: z.literal("key"), key: z.string() }),
]));
export type HidControl = z.infer<typeof HidControl>;

/** Encode a HID intent to the bytes written to the HID characteristic (compact JSON, UTF-8). Validated
 *  so a malformed intent never reaches the firmware. */
export function encodeHidControl(c: HidControl): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(HidControl.parse(c)));
}

/** Decode HID bytes back to a typed intent — the firmware does the equivalent in C; used by tests and
 *  any host-side simulation of the relay. Throws on malformed input. */
export function decodeHidControl(wire: Uint8Array): HidControl {
  return HidControl.parse(JSON.parse(new TextDecoder().decode(wire)));
}

/**
 * Lower a host-core-style `ControlAction` (`{ type, x?, y?, text?, key?, dx?, dy?, button? }` in the
 * canonical 1280×800 embodiment space) to a {@link HidControl} intent for the relay, given the screen size
 * so absolute taps normalize to 0..1. Returns null for actions the relay has no analogue for (they're
 * better dropped than mis-injected). This is the single mapping the mobile `HidRelayInput` adapter uses,
 * kept here next to the wire schema so firmware + client + adapter never drift.
 */
export function controlActionToHid(
  action: { type: string; [k: string]: unknown },
  screen: { width: number; height: number } = { width: 1280, height: 800 },
): HidControl | null {
  const num = (v: unknown): number => (typeof v === "number" && isFinite(v) ? v : 0);
  const nx = (v: unknown) => Math.max(0, Math.min(1, num(v) / (screen.width || 1280)));
  const ny = (v: unknown) => Math.max(0, Math.min(1, num(v) / (screen.height || 800)));
  const btn = (v: unknown): HidButton => (v === "right" || v === "middle" ? v : "left");
  switch (action.type) {
    case "move":
    case "mousemove":
      return { t: "moveTo", x: nx(action.x), y: ny(action.y) };
    case "click":
    case "left_click":
    case "double_click":
    case "right_click":
    case "middle_click": {
      const count = action.type === "double_click" ? 2 : 1;
      const button =
        action.type === "right_click"
          ? "right"
          : action.type === "middle_click"
            ? "middle"
            : btn(action.button);
      // A click carrying coordinates is a move-then-click; the firmware honors the preceding moveTo.
      return { t: "click", button, count };
    }
    case "scroll":
      return { t: "scroll", dx: num(action.dx), dy: num(action.dy) };
    case "type":
      return { t: "type", text: String(action.text ?? "") };
    case "key":
    case "keypress":
      return { t: "key", key: String(action.key ?? "") };
    default:
      return null; // drag/pinch/etc. — the adapter decomposes those into down/move/up before calling here
  }
}

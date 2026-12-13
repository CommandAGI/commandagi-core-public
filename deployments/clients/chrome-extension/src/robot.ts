/**
 * THE ROBOT PORT — conclusion 3 of the decision note, and the one place this extension beats a web
 * page outright.
 *
 * `navigator.serial` works the same in both. What does not is the GRANT. A web page's port
 * permission is scoped to the page's session: close the tab and it is gone, so `UsbRobotConnectSheet`
 * has to show the chooser again, and — worse — the host it started dies with the tab, which is the
 * standing weakness the note names. An extension's grant is held by the EXTENSION and survives the
 * page, the browser restart and the machine reboot. So the second time an operator opens this page
 * there is no chooser at all: `navigator.serial.getPorts()` already has the arm, and the host comes
 * straight back up.
 *
 * The drivers are `@commandagi/host-core/webserial`, unforked — `WebSerialArmDriver`,
 * `WebSerialBus` (Feetech STS) and `WebSerialDynamixelBus` (Protocol 2.0), the same code the web app
 * and the same calibration the firmware ships. They take a `SerialPortLike`, not a browser, which is
 * exactly why they port here without a line of change. This file only decides WHICH port and hands
 * it over.
 *
 * ## The honest limit
 *
 * `navigator.serial` has no service-worker binding, so the arm host needs a DOM context and this
 * page has to stay open. It is an extension window rather than a browsing tab — it survives
 * navigation, it is not something you close by accident while reading — but a window it remains.
 * Hosting the arm from a `chrome.offscreen` document would remove even that, and is NOT done here:
 * the offscreen reasons Chrome accepts are an enumerated list with no serial entry, and claiming a
 * reason that is not the real one to get a document Chrome may not grant serial access to anyway is
 * two unverifiable guesses stacked. ⟨needs real host⟩ — whether an offscreen document can hold a
 * serial port is the open question, and it is a browser experiment, not a code change.
 *
 * ⟨needs real host⟩ — everything below needs Chrome and a wired arm.
 */
import { COMMANDAGI_ARM, robotHardware, type RobotHardware } from "@commandagi/primitives";
import {
  serial,
  startUsbArm,
  type SerialPortLike,
  type UsbArmThread,
} from "@commandagi/host-core/webserial";

import { ambientChrome } from "./chrome-api.js";
import { localizePage, t } from "./i18n.js";
import {
  ROBOT_PAIRING_KEY,
  deviceId,
  parseHandoff,
  presentCode,
  readStoredPairing,
  type DeviceConnect,
  type StoredPairing,
} from "./pairing.js";

localizePage(document);
const chrome = ambientChrome();

const statusEl = document.getElementById("status") as HTMLElement;
const linkEl = document.getElementById("link") as HTMLInputElement;
const specEl = document.getElementById("spec") as HTMLSelectElement;
const startBtn = document.getElementById("start") as HTMLButtonElement;
const stopBtn = document.getElementById("stop") as HTMLButtonElement;
const logEl = document.getElementById("log") as HTMLElement;

let thread: UsbArmThread | null = null;

function say(text: string): void {
  statusEl.textContent = text;
}

function log(text: string): void {
  const line = document.createElement("div");
  line.textContent = text;
  logEl.prepend(line);
  while (logEl.childElementCount > 40) logEl.lastElementChild?.remove();
}

/** The arm this page is wired to. `robotHardware` is the platform's registry, so the list here is
 *  never a second catalogue of robots. */
function chosenSpec(): RobotHardware {
  return robotHardware(specEl.value) ?? COMMANDAGI_ARM;
}

/**
 * A port this extension already holds a grant to. Returns null when there is no grant yet — the
 * caller then shows the chooser, which is a genuinely different operation (it needs a user gesture
 * and it asks a human a question).
 *
 * The first granted port is taken rather than one matched against the spec's USB ids, because
 * `SerialPortLike` deliberately does not expose `getInfo()` — the driver seam describes what a bus
 * needs to WRITE, not how to shop for one. An operator with two arms granted re-grants through the
 * chooser; that is a real limit, and it is a smaller one than widening the seam for it.
 */
async function grantedPort(): Promise<SerialPortLike | null> {
  const s = serial();
  if (!s) throw new Error(t("robotNoWebSerial"));
  const ports = await s.getPorts();
  return ports[0] ?? null;
}

async function start(connect: DeviceConnect): Promise<void> {
  const spec = chosenSpec();
  const port = await grantedPort();
  say(
    port ? t("robotReconnecting") : t("robotPickPort"),
  );
  thread = await startUsbArm({
    connect,
    channelLabel: "Joints",
    spec,
    ...(port ? { port } : {}),
    onAction: (label) => log(label),
    onStatus: (s) => say(s),
  });
  startBtn.hidden = true;
  stopBtn.hidden = false;
}

/**
 * The arm's own pairing: a pasted link is presented at once for the arm's device credential (a machine of its own on
 * the account, kind `robot`), kept beside the browser's and never the code. With nothing pasted, the pairing kept from
 * last time starts the arm again, so a second visit asks for nothing.
 */
async function armPairing(): Promise<StoredPairing> {
  if (linkEl.value.trim()) {
    const spec = chosenSpec();
    const pairing = await presentCode({
      handoff: parseHandoff(linkEl.value),
      name: spec.label,
      kind: "robot",
      // The arm is its own machine: its id is the install's with the arm's hardware id after it.
      hwid: `${await deviceId(chrome.storage.local)}-${spec.id.replace(/[^A-Za-z0-9_-]/g, "-")}`.slice(0, 64),
    });
    await chrome.storage.local.set({ [ROBOT_PAIRING_KEY]: pairing });
    linkEl.value = "";
    return pairing;
  }
  const kept = readStoredPairing((await chrome.storage.local.get([ROBOT_PAIRING_KEY]))[ROBOT_PAIRING_KEY]);
  if (!kept) throw new Error(t("robotNotPaired"));
  return kept;
}

startBtn.addEventListener("click", () => {
  void (async () => {
    const pairing = await armPairing();
    say(t("robotPairedWith", pairing.hostName));
    await start(pairing.connect);
  })().catch((err: unknown) => {
    say(err instanceof Error ? err.message : String(err));
  });
});

stopBtn.addEventListener("click", () => {
  thread?.stop();
  thread = null;
  startBtn.hidden = false;
  stopBtn.hidden = true;
  say(t("robotStopped"));
});

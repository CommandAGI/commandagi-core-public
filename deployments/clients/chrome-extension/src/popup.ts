/**
 * The popup — signing in (or pairing through the desktop app) and the four things an operator does after it.
 *
 * ⟨needs real host⟩ — a DOM in an extension context. The decisions it renders are tested in
 * `panel.test.ts`; this file is the wiring.
 */
import { ambientChrome } from "./chrome-api.js";
import { localizePage, t } from "./i18n.js";
import { call, renderStatus } from "./panel.js";
import type { ExtensionState } from "./messages.js";

const chrome = ambientChrome();
localizePage(document);

const statusEl = document.getElementById("status") as HTMLElement;
const linkEl = document.getElementById("link") as HTMLInputElement;
const pairBtn = document.getElementById("pair") as HTMLButtonElement;
const signInBtn = document.getElementById("signin") as HTMLButtonElement;
const orEl = document.getElementById("or") as HTMLElement;
const unpairBtn = document.getElementById("unpair") as HTMLButtonElement;
const pinBtn = document.getElementById("pin") as HTMLButtonElement;
const robotBtn = document.getElementById("robot") as HTMLButtonElement;
const errorEl = document.getElementById("error") as HTMLElement;

function paint(state: ExtensionState): void {
  renderStatus(statusEl, state);
  errorEl.textContent = "";
  unpairBtn.hidden = !state.paired;
  // A browser that gives its tabs to the desktop app neither signs in nor pairs: it is part of that computer.
  const open = !state.paired && state.role !== "defer";
  signInBtn.hidden = !open;
  orEl.hidden = !open;
  linkEl.hidden = !open;
  pairBtn.hidden = !open;
  pinBtn.hidden = state.role === "defer" || state.targetTabId === null;
  pinBtn.textContent = t(state.targetReason === "pinned" ? "popupUnpin" : "popupPin");
  pinBtn.dataset.pinned = state.targetReason === "pinned" ? "1" : "";
  pinBtn.dataset.tabId = String(state.targetTabId ?? "");
}

async function run(fn: () => Promise<ExtensionState>): Promise<void> {
  try {
    paint(await fn());
  } catch (err) {
    errorEl.textContent = err instanceof Error ? err.message : String(err);
  }
}

// The sign-in window takes focus and Chrome closes this popup; the worker finishes the sign-in, and the popup shows it
// when opened again.
signInBtn.addEventListener("click", () => {
  void run(() => call(chrome.runtime, { type: "sign-in" }));
});
pairBtn.addEventListener("click", () => {
  void run(() => call(chrome.runtime, { type: "pair", link: linkEl.value }));
});
unpairBtn.addEventListener("click", () => {
  void run(() => call(chrome.runtime, { type: "unpair" }));
});
pinBtn.addEventListener("click", () => {
  const pinned = pinBtn.dataset.pinned === "1";
  const tabId = Number(pinBtn.dataset.tabId);
  void run(() =>
    call(chrome.runtime, { type: "pin", tabId: pinned || !Number.isFinite(tabId) ? null : tabId }),
  );
});
robotBtn.addEventListener("click", () => {
  void run(() => call(chrome.runtime, { type: "open-robot" }));
});

void run(() => call(chrome.runtime, { type: "state" }));

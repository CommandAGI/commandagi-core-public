/**
 * Electron main-process adapter for the ordinary desktop clipboard.
 *
 * The generic provider owns consent, normalization, grants, and cloud-facing policy. This file is
 * intentionally the only place that touches Electron's clipboard API. Passing the explicit
 * `clipboard` type keeps Linux PRIMARY selection out of scope.
 */
import type { DesktopClipboardBackend } from "@commandagi/computer-host-daemon";
import { clipboard } from "electron";

export const electronDesktopClipboardBackend: DesktopClipboardBackend = {
  readText: () => clipboard.readText("clipboard"),
  writeText: (text) => clipboard.writeText(text, "clipboard"),
};

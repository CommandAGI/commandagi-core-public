/**
 * Electron main-process adapter: pick a local folder for a NAMED MOUNT (docs/architecture/platform/SERVERLESS_OS.md
 * §2j). Deliberately simple compared to `electron-photo-picker.ts` — there's no bytes/consent-grant flow
 * to mediate here the way the photo picker has (a one-shot capability with a proposal/grant lifecycle).
 * Choosing to expose a folder as a Drive is the SAME act of consent as checking a folder visible in the
 * Drives settings tab, not a separate one: the folder path itself carries no sensitivity until the owner
 * also marks something under it visible (default-deny), so the picker just answers "which directory".
 */
import { BrowserWindow, dialog } from "electron";

import { t } from "./l10n.js";

/** Open the native folder picker; returns the chosen absolute path, or null on cancel. */
export async function pickFolder(): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title: t("picker.folderTitle"),
    buttonLabel: t("picker.folderButton"),
    properties: ["openDirectory"],
  };
  const owner = BrowserWindow.getFocusedWindow();
  const result = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length !== 1) return null;
  return result.filePaths[0]!;
}

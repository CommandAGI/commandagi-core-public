/**
 * Electron main-process adapter for the one-shot desktop photo picker.
 *
 * Electron's selected file path exists only inside this function. The adapter immediately reads,
 * decodes, orients, bounds, and rerasterizes the image, then returns a path-free JPEG pixel copy to
 * the generic provider.
 */
import { BrowserWindow, dialog } from "electron";
import { open } from "node:fs/promises";

import { t } from "./l10n.js";

import {
  MAX_DESKTOP_PHOTO_SOURCE_BYTES,
  rerasterizeDesktopPhoto,
  type DesktopPhotoPickerBackend,
} from "./desktop-photo-picker.js";

export const electronDesktopPhotoPickerBackend: DesktopPhotoPickerBackend = {
  available: () => true,
  selectPhoto: async () => {
    const options: Electron.OpenDialogOptions = {
      title: t("picker.photoTitle"),
      buttonLabel: t("picker.photoButton"),
      properties: ["openFile"],
      filters: [
        {
          name: t("picker.images"),
          extensions: ["jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "heif", "tif", "tiff"],
        },
      ],
    };
    const owner = BrowserWindow.getFocusedWindow();
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length !== 1) return null;

    const handle = await open(result.filePaths[0]!, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > MAX_DESKTOP_PHOTO_SOURCE_BYTES) {
        throw new Error("desktop_photo_source_size_invalid");
      }
      const source = await handle.readFile();
      if (source.byteLength > MAX_DESKTOP_PHOTO_SOURCE_BYTES) {
        source.fill(0);
        throw new Error("desktop_photo_source_size_invalid");
      }
      try {
        return await rerasterizeDesktopPhoto(source);
      } finally {
        source.fill(0);
      }
    } finally {
      await handle.close();
    }
  },
};

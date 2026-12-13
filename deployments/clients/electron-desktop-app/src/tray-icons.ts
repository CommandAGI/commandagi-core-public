/**
 * Tray icons — a clean monochrome rounded-square "TV" glyph matching the brand identity (no emoji).
 * Two 32px variants embedded as base64 PNGs (generated programmatically, white-on-transparent):
 *   - idle:   outline only — the host is signed-out or not currently available.
 *   - active: filled       — the computer is available / serving renters.
 *
 * White-on-transparent so macOS template mode (setTemplateImage) renders it correctly in both light
 * and dark menubars; on Windows/Linux the white glyph reads fine on the dark tray.
 */
import { nativeImage, type NativeImage } from "electron";

const IDLE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAABn0lEQVR4nO2WTU4CQRCFJ8EdwYQVO3HlBRRP4c9S4RD+LBCPQFgi4AHEJegZYMUVFNiBR5CEyGc61CQVbGS6IWrMvNXkTVfVm+6aeh0EMWL8ZQCHwD3QBZpAPkJMAXiUmAaQ8y1+DUz5iicgYVmfAJ4t602OK58vn0qCD2AITFTSkiXmVr2fSMxMiYi+E8y3DklwJFwWeBP+1RLTl3cjYEe4EyWi4SKgK0GDBb6uhKUUv60K1RdizE4YdFwENNVWZhVfUducUXxG8RXF76qje3ARkFcJx0ANKAM9xd8JV5bnED3haurIDM4iCzAA2mwOrcAVzH+rG9NwnkVNT7wARdtv6yomCaSBqiqwJ1xankNUhUuuVdQG1yb8PwL4jSMAtmS8DvBHXxrZvQmxG4sv2q7FCyp4tMYgMkMsxLnPKH4PjcVzFGfVKG76mNEwohmlNm1GDVXoWBlLFDsehwYGnC4TtkpATl1IZpYLSdESU1pxIdmPLMAAuFxyJWt9cyWzGZjJcRH4ADiQc+8YP49iqabbZW1H/gS3L48RI/hhfAKwPRCyYCxICQAAAABJRU5ErkJggg==";
const ACTIVE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAACRUlEQVR4nN2Xz04UQRDGZw0JPoLLDVGz8QE47SYSo+gJ4cj6APLvSHwEwYPilT96AjwqPAEBNaJ32RNw44QuuzdNfqZIjRZD9e7OwI6JXzKXr7q6vq6u7uqJIgfAQ+A1UAOaZEdT51gBHnixzgC4DXyke9gBSqHgd4E63ccPYMhbeT2H4FbE30wAH8gfn4BCXHAhfAaeAGWgCqx1MPEqMK4+E8Bui7HDIuBNwPgC6HFq5RHwyxkv3Igzvgd4GYixHOkx8VZ+Ghy4AvQDvWbSOcfnmbH3qk/BiPAysSfGhmOYUMcCsKncAXBN+RuOz4Da+oBD5d4bEbIdSTTE4KGsTtcT/KQRdmL4ugk0mfDpV77iBYoCAqomlbLyGLMmzUeGPzL8rOH3460DHqcRsGYmLAJTwFNg0PDTysk3bfhB5abiLVP+bRoBgtHokgCMEUAUMuixmpeCyxhU6uQm8DxwbNsKSHa1Y2DGBKgpJ1/N8DPKddRFI9IhbRH+PwKa/2ILfsr1KpdRliJUMQNayJmKcCRrYEfIaFoBq8a57wIXUdHw61mu4qumsWQpwgNzFVfTCCirk7TUTprRyUWaUaNNO94wjaWTdlw0DexdC2F/2nHNMeyaB0nBeZDI9ZrEXJsHydfQg2TFSw2wEHiSjbV4kp1rYBr8VSDGogwYJowvmrqK9nO3pSawrmMrehK8lce4F6vcJn9s2TSV9GchL3wHbiX3aignERL8TujKLOkPZLewdW7lASFSmMvAt0v4PZc5loD7XrDfRtxaWk3YQkIAAAAASUVORK5CYII=";

function load(b64: string): NativeImage {
  const img = nativeImage.createFromDataURL(`data:image/png;base64,${b64}`);
  // Template mode: macOS recolors the white glyph to match the menubar appearance.
  if (process.platform === "darwin") img.setTemplateImage(true);
  return img;
}

let idleCache: NativeImage | null = null;
let activeCache: NativeImage | null = null;

/** Pick the tray icon for the current host state. */
export function trayIcon(active: boolean): NativeImage {
  if (active) return (activeCache ??= load(ACTIVE_PNG));
  return (idleCache ??= load(IDLE_PNG));
}

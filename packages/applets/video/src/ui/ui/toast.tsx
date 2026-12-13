"use client";
// The editor's notices are the shell's: one toast stack for every pane (the host injects it), not a second one drawn
// over the editor. `ToastStack` stays as the place the editor used to draw its own and now draws nothing.
import type React from "react";
import { toast as hostToast } from "@commandagi/appkit-ui";

export const toast = {
  info: (m: string) => void hostToast(m, "info"),
  error: (m: string) => void hostToast(m, "error"),
  ok: (m: string) => void hostToast(m, "success"),
};

export function ToastStack(): React.ReactElement | null {
  return null;
}

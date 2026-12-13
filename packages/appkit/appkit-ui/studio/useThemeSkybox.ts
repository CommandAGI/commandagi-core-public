"use client";

import { useEffect, useState } from "react";

/** True when the app's resolved theme (stamped on `<html data-theme>`) is a dark variant. */
export function useIsDark(): boolean {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const read = () => setDark((root.getAttribute("data-theme") ?? "").startsWith("dark"));
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/**
 * The `ThreeDScene` background preset that follows the app's light/dark theme. The renderer has no
 * auto-theme skybox, so every live-simulation viewport picks the preset here — one source of truth so
 * chemistry, the human body, and any other live-sim app share the exact same backdrop behavior.
 */
export function useThemeSkybox(): "studio" | "space" {
  return useIsDark() ? "space" : "studio";
}

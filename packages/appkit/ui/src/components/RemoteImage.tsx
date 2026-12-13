"use client";
import * as React from "react";

/**
 * A picture from a URL (an avatar, an organisation's icon, an app's logo) that shows `fallback` when it has no URL or
 * the URL does not load. A person never sees the browser's broken-image icon (owner, 2026-11-22).
 */
export function RemoteImage({
  src,
  fallback,
  ...img
}: Omit<React.ImgHTMLAttributes<HTMLImageElement>, "src" | "onError"> & { src?: string | null; fallback: React.ReactNode }) {
  const [failed, setFailed] = React.useState<string | null>(null);
  if (!src || failed === src) return <>{fallback}</>;
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
  return <img {...img} src={src} onError={() => setFailed(src)} />;
}

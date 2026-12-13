// Archive ingress: select a filename suffix for newly embedded image bytes.
// This codec never receives filesystem node metadata.
export function extForMime(mime: string | undefined): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  return "png";
}


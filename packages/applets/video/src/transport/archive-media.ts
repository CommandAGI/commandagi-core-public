/** Derive a file extension for an embedded media blob from its name (preferred) or its MIME type. */
export function archiveMediaExtension(name: string, mime?: string): string {
  const dot = name.lastIndexOf(".");
  if (dot >= 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1).toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(ext)) return ext;
  }
  if (mime) {
    const slash = mime.indexOf("/");
    if (slash >= 0) {
      const sub = mime
        .slice(slash + 1)
        .split(";")[0]!
        .toLowerCase();
      if (/^[a-z0-9]{1,8}$/.test(sub)) return sub;
    }
  }
  return "bin";
}

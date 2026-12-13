/** Embedded data-URL image codec for the DOCX transport; these formats are not filesystem node types. */
// ── Embedded-image sizing (data URLs only; remote links can't be fetched headless) ──
interface ImgInfo {
  data: Buffer;
  type: "png" | "jpg" | "gif" | "bmp";
  width: number;
  height: number;
}

function pngSize(b: Buffer): { w: number; h: number } | null {
  if (b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50) return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
function gifSize(b: Buffer): { w: number; h: number } | null {
  if (b.length < 10 || b[0] !== 0x47 || b[1] !== 0x49) return null;
  return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
}
function jpegSize(b: Buffer): { w: number; h: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = b[i + 1]!;
    // SOF0..SOF15 (except non-frame markers) carry the dimensions.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

export function parseDataUrlImage(src: string | undefined): ImgInfo | null {
  if (!src || !src.startsWith("data:image/")) return null;
  const comma = src.indexOf(",");
  if (comma === -1) return null;
  const header = src.slice(5, comma);
  const mime = header.split(";")[0] ?? "";
  const data = header.includes(";base64")
    ? Buffer.from(src.slice(comma + 1), "base64")
    : Buffer.from(decodeURIComponent(src.slice(comma + 1)), "utf8");
  let type: ImgInfo["type"] = "png";
  let dims: { w: number; h: number } | null = null;
  if (mime === "image/png") ((type = "png"), (dims = pngSize(data)));
  else if (mime === "image/jpeg" || mime === "image/jpg") ((type = "jpg"), (dims = jpegSize(data)));
  else if (mime === "image/gif") ((type = "gif"), (dims = gifSize(data)));
  else if (mime === "image/bmp") type = "bmp";
  const w = dims?.w || 480;
  const h = dims?.h || 360;
  return { data, type, width: w, height: h };
}

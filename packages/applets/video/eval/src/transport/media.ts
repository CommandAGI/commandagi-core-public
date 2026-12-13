/** A temporary ffmpeg input suffix; unknown encodings are opaque and ffmpeg probes the bytes. */
export function temporaryMediaExtension(mime?: string): string {
  const mediaType = (mime ?? "").split(";", 1)[0]!.trim().toLowerCase();
  switch (mediaType) {
    case "video/mp4":
    case "audio/mp4":
      return "mp4";
    case "video/webm":
    case "audio/webm":
      return "webm";
    case "video/quicktime":
      return "mov";
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    case "audio/mpeg":
    case "audio/mp3":
      return "mp3";
    case "video/mpeg":
      return "mpeg";
    case "audio/wav":
    case "audio/x-wav":
      return "wav";
    case "audio/aac":
      return "aac";
    case "audio/ogg":
    case "video/ogg":
      return "ogg";
    default:
      return "bin";
  }
}

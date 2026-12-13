// The project's own files, as the mounted editor may read them: the folder the person opened IS the project, so a clip
// can be picked from a file that is already there (and referenced where it is, never copied). The editor hands them to
// the media panel through its document context (documentHost.ts).

export interface ProjectFile {
  /** The path from the project root (`media/take-3.mp4`). */
  path: string;
  name: string;
}

export interface ProjectFiles {
  list(): Promise<ProjectFile[]>;
  read(path: string): Promise<ArrayBuffer | null>;
}

/** A video, whose source of truth is code (`<name>.vid.tsx`, `.vid.py`, `.vid.rs`). */
export const CODE_VIDEO = /\.vid\.(tsx|jsx|py|rs)$/i;
/** A drawing, whose pages a video shows as artboards (`<name>.draw.tsx`, `.draw.py`, `.draw.rs`). */
export const CODE_DRAWING = /\.draw\.(tsx|jsx|py|rs)$/i;

/** Media a clip can be made of, by extension (the same set the importer accepts). */
export const MEDIA_EXTENSIONS: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  flac: "audio/flac",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
};

export const extensionOf = (name: string): string => {
  const at = name.lastIndexOf(".");
  return at < 0 ? "" : name.slice(at + 1).toLowerCase();
};

/**
 * The project files worth offering: media, other videos (`.vid.tsx`) and drawings (`.draw.tsx`), not the files another document owns
 * (`<stem>.assets/`), not what the sequence already uses, sorted by path. Every file of the folder is offered: the
 * panel's search narrows a large folder, and a cap would hide the recordings a person came to pick.
 */
export function offerable(files: ProjectFile[], used: Set<string>): ProjectFile[] {
  return files
    .filter((f) => {
      const ext = extensionOf(f.name);
      if (!(ext in MEDIA_EXTENSIONS) && !CODE_VIDEO.test(f.name) && !CODE_DRAWING.test(f.name)) return false;
      if (f.path.split("/").some((seg) => seg.endsWith(".assets"))) return false;
      return !used.has(f.path);
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

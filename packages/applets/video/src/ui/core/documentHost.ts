// What a mounted editor knows of the document it has open, for the panels under it (a React context, so two editors in
// two panes each have their own): the document's folder — what a reference this document writes is relative to (a
// nested composition, a media file) —, the project's files, from which a clip can be picked in place, and where media
// brought in from the computer is written so the video's code can name it.
import { createContext, useContext } from "react";
import type { ProjectFiles } from "./projectFiles";

export interface DocumentHost {
  dir: string;
  /** The document's own name: the media panel never offers it as a clip of itself. */
  self: string;
  files: ProjectFiles | null;
  /** Read a file relative to the video's folder (e.g. voice/l01.json). */
  readSibling?: ((relPath: string) => Promise<ArrayBuffer | Uint8Array | null>) | null;
  /** Write a file relative to the video's folder (e.g. regenerating voice/l01.wav + .json in place). */
  writeSibling?: ((relPath: string, data: Blob | Uint8Array | ArrayBuffer | string, contentType?: string) => Promise<void>) | null;
  /** Write a file from the computer beside the video; → its path relative to the video. Null where nothing can be written. */
  writeMedia: ((file: File) => Promise<string>) | null;
  /** Follow a rename of this video's artboard into the other videos that show it. Null where nothing can be written. */
  followArtboardRename: ((from: string, to: string) => Promise<void>) | null;
}

export const DocumentHostContext = createContext<DocumentHost>({
  dir: "",
  self: "",
  files: null,
  readSibling: null,
  writeSibling: null,
  writeMedia: null,
  followArtboardRename: null,
});

export const useDocumentHost = (): DocumentHost => useContext(DocumentHostContext);

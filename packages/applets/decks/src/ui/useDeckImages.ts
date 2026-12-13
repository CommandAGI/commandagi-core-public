"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { fileImages, imageMime, type ImageBytes } from "../export";
import type { DeckGraph } from "../types";

type Loaded = { bytes: Uint8Array; mime?: string } | null;

/**
 * The encoded bytes of the files the deck's images name (a path from the deck's folder), by element id: what the
 * stage draws and what an export embeds. A file is read once per path; a path that cannot be read has no entry, and
 * the stage and the export say so.
 */
export function useDeckImages(graph: DeckGraph, read: ((path: string) => Promise<ArrayBuffer | null>) | undefined): ImageBytes {
  const refs = useMemo(() => fileImages(graph), [graph]);
  const key = refs.map((r) => `${r.id}\u0000${r.src}`).join("\u0001");
  const cache = useRef(new Map<string, Promise<Loaded>>());
  const [images, setImages] = useState<ImageBytes>({});
  useEffect(() => {
    let live = true;
    if (!read || !refs.length) {
      setImages((was) => (Object.keys(was).length ? {} : was));
      return;
    }
    const load = (src: string) => {
      let p = cache.current.get(src);
      if (!p) {
        const mime = imageMime(src);
        p = read(src).then(
          (b) => (b ? { bytes: new Uint8Array(b), ...(mime ? { mime } : {}) } : null),
          () => null,
        );
        cache.current.set(src, p);
        // A file that is not there yet is asked for again the next time the deck names it.
        void p.then((v) => v === null && cache.current.delete(src));
      }
      return p;
    };
    void Promise.all(refs.map(async (r) => [r.id, await load(r.src)] as const)).then((all) => {
      if (!live) return;
      const next: ImageBytes = {};
      for (const [id, v] of all) if (v) next[id] = v;
      setImages(next);
    });
    return () => {
      live = false;
    };
    // `key` stands for `refs`: the same images by the same paths load nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, read]);
  return images;
}

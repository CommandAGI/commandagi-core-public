"use client";
import React, { useRef } from "react";
import { useDocumentHost } from "../core/documentHost";
import { importFiles } from "../core/media";
import { useEditor } from "../state/store";
import { toast } from "./toast";
import { useTranslations } from "../../messages";

/**
 * Replace media for a clip: a file from the computer (written beside the video so its code names it by path) or an
 * asset already in the library. Either way the clip keeps its place, look and in-point and the video's code gets the
 * new `src`.
 * → `pick` opens the file chooser, `input` is the hidden chooser to render, `withAsset` swaps in a library asset.
 */
export function useReplaceMedia(clipId: string): {
  pick: () => void;
  input: React.ReactElement;
  withAsset: (assetId: string) => boolean;
} {
  const t = useTranslations("editors.video.rightPanel");
  const tp = useTranslations("editors.video.project");
  const { writeMedia } = useDocumentHost();
  const ref = useRef<HTMLInputElement>(null);

  const withAsset = (assetId: string): boolean => {
    const s = useEditor.getState();
    const asset = s.assets[assetId];
    if (!asset) return false;
    if (!s.replaceClipMedia(clipId, assetId)) {
      toast.error(t("source.wrongKind", { name: asset.name }));
      return false;
    }
    toast.ok(tp("toast.replaced", { name: asset.name }));
    return true;
  };

  const onFile = async (file: File) => {
    try {
      const [asset] = await importFiles([file]);
      if (!asset) return toast.error(t("source.replaceFailed", { message: file.name }));
      if (writeMedia && asset.file && !asset.path) asset.path = await writeMedia(asset.file);
      useEditor.getState().addAssets([asset]);
      withAsset(asset.id);
    } catch (err) {
      toast.error(t("source.replaceFailed", { message: (err as Error).message }));
    }
  };

  const input = (
    <input
      ref={ref}
      type="file"
      accept="video/*,audio/*,image/*"
      style={{ display: "none" }}
      data-replace-media-input=""
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) void onFile(file);
      }}
    />
  );
  return { pick: () => ref.current?.click(), input, withAsset };
}

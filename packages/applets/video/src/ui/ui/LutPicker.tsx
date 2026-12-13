"use client";
/**
 * A LUT is a `.cube` file of the folder, named by its path from the video (Lumetri's Creative › Look). The picker
 * lists the folder's `.cube` files; picking one reads and parses it, and the clip's LUT effect names it by path.
 */
import React, { useEffect, useState } from "react";
import { relativeFrom } from "@commandagi/document/references";
import { SelectField, FieldRow } from "@commandagi/appkit-ui/studio/creative";
import { parseCube } from "../../cube";
import { useEditor } from "../state/store";
import { useDocumentHost } from "../core/documentHost";
import { extensionOf, type ProjectFile } from "../core/projectFiles";
import { createEffect } from "../engine/effects";
import type { Clip, EffectInstance } from "../../types";
import { toast } from "./toast";
import { useTranslations } from "../../messages";

/** The folder's `.cube` files, as paths from the video. */
function useCubeFiles(): { files: { path: string; file: ProjectFile }[]; read: (f: ProjectFile) => Promise<ArrayBuffer | null> } {
  const host = useDocumentHost();
  const [files, setFiles] = useState<{ path: string; file: ProjectFile }[]>([]);
  useEffect(() => {
    let alive = true;
    void host.files
      ?.list()
      .then((all) => {
        if (!alive) return;
        setFiles(all.filter((f) => extensionOf(f.name) === "cube").map((f) => ({ path: relativeFrom(host.dir, f.path), file: f })).sort((a, b) => a.path.localeCompare(b.path)));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [host]);
  return { files, read: async (f) => (host.files ? host.files.read(f.path) : null) };
}

/**
 * Read `path` and set it as the LUT of the clip's effect `fxId`, or of a new LUT effect when `fxId` is null. → whether
 * the file parsed.
 */
async function applyLut(clipId: string, fxId: string | null, path: string, bytes: ArrayBuffer | null, failed: (name: string) => string): Promise<boolean> {
  try {
    if (!bytes) throw new Error("unreadable");
    const lut = parseCube(new TextDecoder().decode(bytes), path);
    useEditor.getState().editClip(clipId, (c) => {
      let fx = fxId ? c.effects.find((e) => e.id === fxId) : undefined;
      if (!fx) {
        fx = createEffect("lut");
        c.effects.push(fx);
      }
      (fx as EffectInstance & { src?: string }).src = path;
      fx.lut = lut;
    });
    return true;
  } catch {
    toast.error(failed(path));
    return false;
  }
}

/** The LUT row of a LUT effect's section: which `.cube` file it reads. */
export function LutPicker({ clip, fx }: { clip: Clip; fx: EffectInstance }): React.ReactElement {
  const t = useTranslations("editors.video.color");
  const { files, read } = useCubeFiles();
  const src = (fx as EffectInstance & { src?: string }).src;
  const options = files.map((f) => ({ value: f.path, label: f.path }));
  if (src && !options.some((o) => o.value === src)) options.unshift({ value: src, label: src });
  if (!src) options.unshift({ value: "", label: t("lutChoose") });
  return (
    <FieldRow label={t("lutFile")}>
      <SelectField
        label={t("lutFile")}
        value={src ?? ""}
        options={options}
        onChange={(v) => {
          const f = files.find((x) => x.path === v);
          if (f) void read(f.file).then((bytes) => applyLut(clip.id, fx.id, v, bytes, (name) => t("lutUnreadable", { name })));
        }}
      />
    </FieldRow>
  );
}

/** Lumetri's Look: none, or one of the folder's `.cube` files; its intensity is the LUT effect's amount. */
export function LookPicker({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.color");
  const { files, read } = useCubeFiles();
  const fx = clip.effects.find((e) => e.type === "lut");
  const src = (fx as (EffectInstance & { src?: string }) | undefined)?.src;
  const options = [{ value: "", label: t("lookNone") }, ...files.map((f) => ({ value: f.path, label: f.path }))];
  if (src && !options.some((o) => o.value === src)) options.push({ value: src, label: src });
  return (
    <FieldRow label={t("look")}>
      <SelectField
        label={t("look")}
        value={src ?? ""}
        options={options}
        onChange={(v) => {
          if (!v) {
            useEditor.getState().editClip(clip.id, (c) => void (c.effects = c.effects.filter((e) => e.type !== "lut")));
            return;
          }
          const f = files.find((x) => x.path === v);
          if (f) void read(f.file).then((bytes) => applyLut(clip.id, fx?.id ?? null, v, bytes, (name) => t("lutUnreadable", { name })));
        }}
      />
    </FieldRow>
  );
}

"use client";
import { useCallback, useEffect, useState } from "react";
import { editorSetting, onEditorSettings, updateEditorSetting } from "../host";

/**
 * One of the person's settings as editor state: `[value, set]`. `set` shows the choice at once and writes it to the
 * person's level of settings.json. A value the setting does not accept (`accept` false) reads as `fallback`. With no
 * settings to keep it in (a standalone mount, a level that is not writable), the choice lasts while the editor is open.
 */
export function useEditorSetting<T>(
  key: string,
  fallback: T,
  accept: (value: unknown) => value is T,
): [T, (next: T) => void] {
  const read = useCallback(() => {
    const value = editorSetting<unknown>(key, fallback);
    return accept(value) ? value : fallback;
  }, [key, fallback, accept]);
  const [value, setValue] = useState<T>(read);
  useEffect(() => onEditorSettings(() => setValue(read())), [read]);
  const set = useCallback(
    (next: T) => {
      setValue(next);
      updateEditorSetting(key, next).catch(() => {});
    },
    [key],
  );
  return [value, set];
}

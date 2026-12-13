import { useEffect, useMemo, useState } from "react";
import { pageTheme, pageTokenRgb, sheetPalette, type SheetPalette } from "../../lib/render/sch-theme";

/** The sheet's colours in the shell's theme, read again when the theme changes (`<html data-theme>`). */
export function useSheetPalette(): SheetPalette {
  const [theme, setTheme] = useState(pageTheme);
  useEffect(() => {
    const root = globalThis.document?.documentElement;
    if (!root) return;
    const read = () => setTheme(pageTheme());
    const mo = new MutationObserver(read);
    mo.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    read();
    return () => mo.disconnect();
  }, []);
  return useMemo(() => sheetPalette(theme, pageTokenRgb), [theme]);
}

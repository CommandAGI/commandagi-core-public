// The styles by name. A new style is a file beside this one and a line here.

import { ballad } from "./ballad";
import { baroque } from "./baroque";
import { bossa } from "./bossa";
import { classical } from "./classical";
import { funk } from "./funk";
import { house } from "./house";
import { rock } from "./rock";
import { romantic } from "./romantic";
import type { Style } from "./style";
import { swing } from "./swing";

export type { Style } from "./style";

export const STYLES: Readonly<Record<string, Style>> = { baroque, classical, romantic, swing, bossa, funk, rock, ballad, house };

export function styleOf(name: string | undefined): Style | undefined {
  if (name === undefined) return undefined;
  const style = STYLES[name];
  if (!style) throw new Error(`compose: no style is named "${name}" (${Object.keys(STYLES).join(", ")})`);
  return style;
}

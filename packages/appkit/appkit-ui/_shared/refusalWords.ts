import { wordedValues, type SayRefusal } from "@commandagi/document/code/refusals";
import { createTranslator } from "../messages";

/**
 * The shared write-back's refusals in the viewer's language (`editors.kit.code.refusal`; its English is the engine's,
 * `@commandagi/document/code/refusals`). An editor's code session words every refusal with it (`useCodeSession`).
 */
export const refusalWords: SayRefusal = (said) => {
  const t = createTranslator("editors.kit.code");
  return t(`refusal.${said.key}`, wordedValues(said, refusalWords));
};

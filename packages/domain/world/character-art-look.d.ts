/** Types for character-art-look.js (a look in words → the renderer's options; docs/organization.md § Glyphloom). */
export type LookOptions = Record<string, string | number | boolean>;
export interface Look {
  prompt: string;
  words: string[];
  options: LookOptions;
}
export declare const LOOKS: { id: string; words: string[]; options: LookOptions }[];
export declare function lookFromPrompt(prompt: string): Look;

/** True when a keyboard event is aimed at an editable surface — a native <input>/<textarea>/<select>,
 *  OR a contentEditable / role="textbox" element such as the agent composer (PromptBar) in the RHS
 *  Agent tab. Global editor shortcuts (Delete/Backspace to delete a selection, Cmd+Z, single-key tool
 *  switches, …) MUST bail on these, or they hijack ordinary typing — e.g. Backspace deleting a selected
 *  schematic symbol / MIDI note instead of a character, which broke editing in the agent input. */
export function isEditableTarget(e: { target: EventTarget | null }): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable === true;
}

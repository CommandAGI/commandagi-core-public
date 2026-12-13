// A draft field the code computes (an expression, a spread) or of a part it runs more than once (a loop) cannot be
// edited in the form: an edit of it is refused, so the field is read-only and says why, and the person changes it in
// the code (docs/formats.md § RFCs and cases).

/** The attributes that lock a field at a draft path: a text field is read-only, a choice is disabled; each says why. */
export function codeLocks(locked?: (path: string) => string | null) {
  const why = (path: string) => locked?.(path) ?? null;
  return {
    /** For an input or a text area. */
    lock: (path: string) => {
      const w = why(path);
      return w ? { readOnly: true, title: w, "aria-description": w, "data-code-locked": path, className: "cursor-not-allowed opacity-70" } : {};
    },
    /** For a chip (a button). */
    choose: (path: string) => {
      const w = why(path);
      return w ? { disabled: true, title: w, "data-code-locked": path } : {};
    },
    /** For a select: whether it is disabled. */
    fixed: (path: string) => why(path) !== null,
  };
}

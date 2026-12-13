// glob.ts — shell glob patterns (`*`, `?`, `[a-z]`, `[!abc]`) compiled to anchored RegExps.
//
// WHY it is its own module: two different consumers need glob semantics and they disagree about `/`.
// Pathname expansion (`ls *.txt`, and every `ShellFs.glob` implementation) matches ONE path segment, so
// `*` must not cross a slash. Pattern matching in `case` and in `${VAR#pat}` matches an arbitrary
// string, where `/` is just a character. Ported verbatim from the deleted `shell/fs.ts` (segment form)
// and `shell/expand.ts` (whole-string form) so both stay in one place and can't drift.

/** Convert a shell glob to an anchored RegExp over a SINGLE path segment (`*`/`?` never cross `/`). */
export function globToRegExp(glob: string): RegExp {
  let re = "^";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") {
      let j = i + 1;
      let neg = "";
      if (glob[j] === "!" || glob[j] === "^") ((neg = "^"), j++);
      let cls = "";
      while (j < glob.length && glob[j] !== "]") {
        const ch = glob[j]!;
        cls += /[\\^\]]/.test(ch) ? "\\" + ch : ch;
        j++;
      }
      if (j >= glob.length) {
        re += "\\["; // unterminated class → literal [
      } else {
        re += `[${neg}${cls}]`;
        i = j;
      }
    } else re += /[.+^${}()|\\]/.test(c) ? "\\" + c : c;
  }
  return new RegExp(re + "$");
}

/** Convert a shell glob to an anchored RegExp matching the WHOLE string (for `case` + `${}` affixes). */
export function patternToRegExp(glob: string): RegExp {
  let re = "^";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") re += "[\\s\\S]*";
    else if (c === "?") re += "[\\s\\S]";
    else if (c === "[") {
      let j = i + 1;
      let neg = "";
      if (glob[j] === "!" || glob[j] === "^") ((neg = "^"), j++);
      let cls = "";
      while (j < glob.length && glob[j] !== "]")
        ((cls += /[\\\]^]/.test(glob[j]!) ? "\\" + glob[j] : glob[j]), j++);
      if (j >= glob.length) re += "\\[";
      else ((re += `[${neg}${cls}]`), (i = j));
    } else re += /[.+^${}()|\\]/.test(c) ? "\\" + c : c;
  }
  return new RegExp(re + "$");
}

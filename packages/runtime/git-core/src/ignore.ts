/**
 * `.gitignore` RULES for a working tree that is not a directory on a disk. A folder of this computer is read by the
 * `git` binary, which applies these rules itself; the cloud store (`api-worker data/repo-tree.ts`) walks the folder
 * through the files door, where nothing does. This module is that door's one implementation, so both places answer
 * alike (`docs/namespace.md` § git; the shared `tests/workbench/git-scenario.mjs` holds them to it).
 *
 * git's documented rules (gitignore(5)): a blank line or one starting with `#` is nothing; `!` re-includes; a
 * trailing `/` matches directories only; a pattern with no slash matches a file name at any level below its
 * `.gitignore`; the last matching pattern wins, and a deeper `.gitignore` overrides a shallower one; a file under an
 * excluded directory stays excluded (git never descends into one). `*`, `?`, `[...]` and `**` are git's.
 */
export interface IgnoreRule {
  re: RegExp;
  negate: boolean;
  /** A trailing slash: the rule matches a directory, and what is under it through the directory check. */
  dirOnly: boolean;
  /** The pattern has a slash, so it is matched against the whole path below its `.gitignore`, not a file name. */
  anchored: boolean;
}

/** One `.gitignore`: its folder (`''` at the top) and its rules, in the file's order. */
export interface IgnoreFile {
  base: string;
  rules: IgnoreRule[];
}

const SPECIAL = /[.+^${}()|\\]/;

/** One path segment as a regular expression (`*` and `?` stay inside it: no `/`). */
function segment(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === "\\" && i + 1 < text.length) {
      const quoted = text.charAt(++i);
      out += SPECIAL.test(quoted) ? `\\${quoted}` : quoted;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else if (c === "[") {
      let j = i + 1;
      let negated = false;
      const first = text.charAt(j);
      if (first === "!" || first === "^") (negated = true), j++;
      let body = "";
      if (text.charAt(j) === "]") (body += "\\]"), j++;
      for (; j < text.length && text.charAt(j) !== "]"; j++) body += text.charAt(j) === "\\" ? "\\\\" : text.charAt(j);
      if (j >= text.length) out += "\\["; // an unterminated class is a literal bracket, as git treats it
      else (out += `[${negated ? "^" : ""}${body}]`), (i = j);
    } else out += SPECIAL.test(c) ? `\\${c}` : c;
  }
  return out;
}

function patternRe(pattern: string): RegExp {
  const parts = pattern.split("/");
  let re = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    const last = i === parts.length - 1;
    // `**/` is zero or more directories; a trailing `/**` is everything inside (not the folder itself).
    if (part === "**") re += last ? ".*" : "(?:[^/]+/)*";
    else {
      re += segment(part);
      if (!last) re += "/";
    }
  }
  return new RegExp(`^${re}$`);
}

/** The rules of one `.gitignore`'s text, in its order (the last of them that matches decides). */
export function parseIgnore(text: string): IgnoreRule[] {
  const out: IgnoreRule[] = [];
  for (let line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    // Trailing spaces count only when a backslash quotes them; a `#` or `!` a backslash quotes is a plain character.
    let end = line.length;
    while (end > 0 && /\s/.test(line.charAt(end - 1))) {
      if (line.charAt(end - 2) === "\\") break;
      end--;
    }
    line = line.slice(0, end);
    let negate = false;
    if (line.startsWith("!")) (negate = true), (line = line.slice(1));
    else if (line.startsWith("\\!") || line.startsWith("\\#")) line = line.slice(1);
    if (!line) continue;
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes("/");
    if (anchored && line.startsWith("/")) line = line.slice(1);
    if (!line) continue;
    out.push({ re: patternRe(line), negate, dirOnly, anchored });
  }
  return out;
}

/** Whether `path` is `base` or under it (paths are repository paths, `/` between folders). */
const below = (path: string, base: string): boolean => path === base || path.startsWith(`${base}/`);

/** The decision of the rules for one path, or null when no rule names it (shallower files first, deeper overrides). */
function decide(path: string, files: IgnoreFile[], isDir: boolean): boolean | null {
  let answer: boolean | null = null;
  for (const file of files) {
    if (file.base && !below(path, file.base)) continue;
    const rel = file.base ? path.slice(file.base.length + 1) : path;
    const name = rel.includes("/") ? rel.slice(rel.lastIndexOf("/") + 1) : rel;
    for (const rule of file.rules) {
      if (rule.dirOnly && !isDir) continue;
      if (rule.re.test(rule.anchored ? rel : name)) answer = !rule.negate;
    }
  }
  return answer;
}

/**
 * Whether git ignores `path` (a repository path) under `files`. Pass the `.gitignore` files shallowest first: a
 * deeper file's rule wins over a shallower one. A path under an excluded folder is excluded whatever a rule below
 * says, because git never reads a `.gitignore` inside one.
 */
export function ignored(path: string, files: IgnoreFile[], isDir = false): boolean {
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) if (decide(parts.slice(0, i).join("/"), files, true) === true) return true;
  return decide(path, files, isDir) === true;
}

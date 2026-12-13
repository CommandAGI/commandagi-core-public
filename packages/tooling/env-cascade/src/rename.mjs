/**
 * Rename keys in the env cascade, in place.
 *
 *   rename <map file> [--root <dir>]            dry run: what would change, names only
 *   rename <map file> [--root <dir>] --apply    rewrite the files
 *   rename <map file> --names                   the map's names on the left, joined by "," (for `push … --withdraw`)
 *
 * The map file is one `NAME=NAME` per line: the name a line has, then the name it gets. `#` starts a comment.
 *
 * It rewrites every `.env*` file directly under the root (never a folder, never a file elsewhere). In a line that sets
 * a mapped name (`NAME=…`), only the name changes: the value, its quotes, the comment after it, the
 * spacing, the line ending and every other line stay byte for byte. A comment line is never changed; one that names a
 * mapped key is listed, for a person to read. Nothing is rewritten when any file would then set one name twice (the
 * name a line gets is already there): that is refused first, by name. A file keeps its mode.
 *
 * Values are never read into the output: this prints names, files and line numbers only.
 */
import { chmodSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A line that sets a key, as the cascade reads one (env-cascade.mjs `parseEnv`): its indent, the key, the spaces before `=`. */
const SETS = /^([ \t]*)([A-Za-z_][A-Za-z0-9_]*)([ \t]*=)/;

/** A map file's text → Map(name it has → name it gets). Throws why it is not a map. */
export function parseMap(text) {
  const map = new Map();
  const targets = new Set();
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const [from, to, ...more] = line.split("=").map((s) => s.trim());
    if (more.length || !NAME.test(from ?? "") || !NAME.test(to ?? "")) throw new Error(`line ${i + 1} is not NAME=NAME`);
    if (from === to) throw new Error(`line ${i + 1}: ${from} is given its own name`);
    if (map.has(from)) throw new Error(`line ${i + 1}: ${from} is mapped twice`);
    if (targets.has(to)) throw new Error(`line ${i + 1}: two names become ${to}`);
    map.set(from, to);
    targets.add(to);
  }
  for (const to of targets) if (map.has(to)) throw new Error(`${to} is both a name a line has and a name a line gets`);
  return map;
}

/**
 * One file's text with its mapped keys renamed.
 * → { text, renamed: [{ line, from, to }], mentioned: [{ line, name }], clash: [name] }
 *   `mentioned`: a comment line that names a mapped key (not changed). `clash`: a name a line gets that the file
 *   already sets.
 */
export function renameIn(text, map) {
  const renamed = [];
  const mentioned = [];
  const set = new Set();
  // Split after each line feed, so every line keeps its own ending (`\n`, `\r\n`, or none at the end of the file).
  const lines = text.split(/(?<=\n)/);
  const out = lines.map((line, i) => {
    const m = SETS.exec(line);
    if (!m) {
      if (/^[ \t]*#/.test(line)) for (const name of map.keys()) if (new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(line)) mentioned.push({ line: i + 1, name });
      return line;
    }
    const [head, indent, key] = m;
    set.add(key);
    if (!map.has(key)) return line;
    renamed.push({ line: i + 1, from: key, to: map.get(key) });
    return `${indent}${map.get(key)}${head.slice(indent.length + key.length)}${line.slice(head.length)}`;
  });
  const clash = [...new Set(renamed.map((r) => r.to).filter((to) => set.has(to)))];
  return { text: out.join(""), renamed, mentioned, clash };
}

/** The `.env*` files directly under `root`, by name; with `examples: false`, not an `.env*.example` (names only, edited as code). */
export function envFiles(root, { examples = true } = {}) {
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isFile() && /^\.env(\..+)?$/.test(d.name) && (examples || !d.name.endsWith(".example")))
    .map((d) => d.name)
    .sort();
}

/**
 * Rename over the cascade under `root`. → { files: [{ file, renamed, mentioned }], clashes: [{ file, names }] }.
 * With `apply` the files are rewritten, unless there is a clash (then nothing is).
 */
export function renameCascade(root, map, { apply = false, examples = true } = {}) {
  const work = envFiles(root, { examples }).map((file) => ({ file, before: readFileSync(join(root, file), "utf8") })).map((f) => ({ ...f, ...renameIn(f.before, map) }));
  const clashes = work.filter((f) => f.clash.length).map((f) => ({ file: f.file, names: f.clash }));
  if (apply && !clashes.length)
    for (const f of work) {
      if (f.text === f.before) continue;
      const path = join(root, f.file);
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, f.text, { mode: statSync(path).mode & 0o777 });
      chmodSync(tmp, statSync(path).mode & 0o777);
      renameSync(tmp, path);
    }
  return { files: work.map(({ file, renamed, mentioned }) => ({ file, renamed, mentioned })), clashes };
}

/**
 * The command: `argv` after the command's own name; `root` the folder when no `--root` is given; `usage` its first
 * line. → the exit code.
 */
export function renameMain(argv, { root: defaultRoot, examples = true, usage = "usage: rename <map file> [--root <dir>] [--apply | --names]", log = console.log, error = console.error } = {}) {
  const [mapFile] = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--root");
  if (!mapFile) {
    error(usage);
    return 1;
  }
  const map = parseMap(readFileSync(mapFile, "utf8"));
  if (argv.includes("--names")) {
    log([...map.keys()].join(","));
    return 0;
  }
  const at = argv.indexOf("--root");
  const root = at >= 0 ? argv[at + 1] : defaultRoot;
  const apply = argv.includes("--apply");
  const { files, clashes } = renameCascade(root, map, { apply, examples });
  for (const c of clashes) error(`refused: ${c.file} already sets ${c.names.join(", ")}`);
  let total = 0;
  for (const f of files) {
    if (!f.renamed.length && !f.mentioned.length) continue;
    log(f.file);
    for (const r of f.renamed) log(`  line ${r.line}: ${r.from} → ${r.to}`);
    for (const m of f.mentioned) log(`  line ${m.line}: a comment names ${m.name} (not changed)`);
    total += f.renamed.length;
  }
  if (clashes.length) {
    error("Nothing was rewritten.");
    return 1;
  }
  log(apply ? `renamed ${total} line(s)` : `(dry run: ${total} line(s) would be renamed; --apply rewrites the files)`);
  return 0;
}

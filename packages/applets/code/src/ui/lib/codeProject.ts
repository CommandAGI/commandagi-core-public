import diff3Merge from "diff3";

/** Small, testable project-model helpers shared by Code's workspace picker and command surfaces. */

export const CODE_RECENT_ROOTS_KEY = "cagi-code:recent-roots:v1";
export const MAX_RECENT_CODE_ROOTS = 8;

/** Default labels for code task discovery */
const DEFAULT_CODE_TASK_LABELS = {
  runKeyword: "run",
} as const;

export function normalizeCodeRoot(value: string): string {
  return value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

export function addRecentCodeRoot(previous: readonly string[], root: string): string[] {
  const normalized = normalizeCodeRoot(root);
  return [
    ...new Set([
      normalized,
      ...previous.map(normalizeCodeRoot).filter((item) => item !== normalized),
    ]),
  ].slice(0, MAX_RECENT_CODE_ROOTS);
}

export function loadRecentCodeRoots(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(CODE_RECENT_ROOTS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed.filter((item): item is string => typeof item === "string").map(normalizeCodeRoot),
      ),
    ].slice(0, MAX_RECENT_CODE_ROOTS);
  } catch {
    return [];
  }
}

export function rememberCodeRoot(root: string): string[] {
  const next = addRecentCodeRoot(loadRecentCodeRoots(), root);
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(CODE_RECENT_ROOTS_KEY, JSON.stringify(next));
    } catch {
      // Storage is optional; switching workspaces still works.
    }
  }
  return next;
}

/** Subsequence score used by quick-open: exact/basename-prefix matches win, gaps are penalized. */
export function fuzzyCodeScore(candidate: string, query: string): number | null {
  const value = candidate.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const base = value.split("/").pop() ?? value;
  if (base === needle) return 10_000;
  if (base.startsWith(needle)) return 8_000 - base.length;
  const direct = value.indexOf(needle);
  if (direct >= 0) return 6_000 - direct - value.length / 100;

  let at = -1;
  let score = 3_000;
  let streak = 0;
  for (const character of needle) {
    const next = value.indexOf(character, at + 1);
    if (next < 0) return null;
    if (next === at + 1) {
      streak++;
      score += 12 * streak;
    } else {
      streak = 0;
      score -= next - at;
    }
    if (next === 0 || "/._-".includes(value[next - 1] ?? "")) score += 30;
    at = next;
  }
  return score - value.length / 100;
}

export interface CodeSymbol {
  name: string;
  kind: "class" | "function" | "variable" | "heading";
  line: number;
}

export interface CodeTask {
  id: string;
  label: string;
  command: string;
  source: string;
}

function shellArgument(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function packageRunner(
  name: string,
  manifest: { packageManager?: unknown },
  files: Readonly<Record<string, string>>,
): string {
  const directory = name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "";
  const declared =
    typeof manifest.packageManager === "string"
      ? /^([a-z0-9-]+)@/i.exec(manifest.packageManager)?.[1]
      : undefined;
  if (declared && ["npm", "pnpm", "yarn", "bun"].includes(declared)) return declared;
  const has = (file: string) => Object.keys(files).some((path) => path === `${directory}${file}`);
  if (has("pnpm-lock.yaml")) return "pnpm";
  if (has("yarn.lock")) return "yarn";
  if (has("bun.lock") || has("bun.lockb")) return "bun";
  return "npm";
}

/**
 * A task whose LABEL is its command.
 *
 * Every other task in this file is labelled from the project itself — an npm script's name, a Make
 * target — so the label is always a token the project chose, never a word we did. Cargo and pytest are
 * the same: what the row says is `cargo check`, because that is what it runs. Writing the two out
 * separately made an identical pair of literals look like copy for translation, which would have
 * produced a task list naming commands that do not exist.
 */
function commandTask(source: string, id: string, command: string): CodeTask {
  return { id: `${source}:${id}`, label: command, command, source };
}

/** Discover only commands backed by real project manifests. Package scripts use the package manager
 * declared by the project or evidenced by its colocated lockfile; npm is the standards-based fallback.
 * @param runKeyword - The word used in package manager commands (e.g., "run" for "npm run script")
 */
export function discoverCodeTasks(
  files: Readonly<Record<string, string>>,
  runKeyword = DEFAULT_CODE_TASK_LABELS.runKeyword,
): CodeTask[] {
  const tasks: CodeTask[] = [];
  for (const [name, text] of Object.entries(files)) {
    const base = name.split("/").pop() ?? name;
    if (base === "package.json") {
      try {
        const manifest = JSON.parse(text) as {
          scripts?: Record<string, unknown>;
          packageManager?: unknown;
        };
        const scripts = manifest.scripts ?? {};
        const runner = packageRunner(name, manifest, files);
        for (const [script, body] of Object.entries(scripts).sort(([a], [b]) =>
          a.localeCompare(b),
        )) {
          if (typeof body !== "string") continue;
          tasks.push({
            id: `${name}:${script}`,
            label: script,
            command: `${runner} ${runKeyword} ${shellArgument(script)}`,
            source: name,
          });
        }
      } catch {
        // An invalid manifest should not hide tasks from other valid project files.
      }
    } else if (base === "Makefile") {
      for (const line of text.split("\n")) {
        const match = /^([A-Za-z0-9][\w.-]*):(?:\s|$)/.exec(line);
        if (match && !match[1]!.startsWith(".")) {
          tasks.push({
            id: `${name}:${match[1]}`,
            label: match[1]!,
            command: `make ${match[1]}`,
            source: name,
          });
        }
      }
    } else if (base === "Cargo.toml") {
      tasks.push(
        commandTask(name, "check", "cargo check"),
        commandTask(name, "test", "cargo test"),
      );
    } else if (
      base === "pytest.ini" ||
      (base === "setup.cfg" && /^\s*\[tool:pytest\]/m.test(text)) ||
      (base === "pyproject.toml" && /^\s*\[tool\.pytest\.ini_options\]/m.test(text))
    ) {
      tasks.push(commandTask(name, "pytest", "pytest"));
    }
  }
  return tasks.filter(
    (task, index) => tasks.findIndex((candidate) => candidate.command === task.command) === index,
  );
}

function mergeLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function markedChunk(label: string, lines: string[]): string {
  const text = lines.join("");
  return `${label}\n${text}${text.endsWith("\n") || !text ? "" : "\n"}`;
}

/** Line-level diff3 merge. Independent edits merge automatically; only genuinely overlapping hunks
 * receive conflict markers, with the original base included for an informed resolution. */
export function threeWayMergeText(base: string, local: string, remote: string): string {
  if (local === remote) return local;
  if (local === base) return remote;
  if (remote === base) return local;
  return diff3Merge(mergeLines(local), mergeLines(base), mergeLines(remote))
    .map((block) => {
      if ("ok" in block) return block.ok.join("");
      return [
        markedChunk("<<<<<<< Local", block.conflict.a),
        markedChunk("||||||| Base", block.conflict.o),
        markedChunk("=======", block.conflict.b),
        ">>>>>>> Remote\n",
      ].join("");
    })
    .join("");
}

/**
 * **Filesystem-backed environment variables / secrets** — the OS reframing (docs/architecture/platform/SERVERLESS_OS.md).
 * Env vars are not a bespoke key/value table anymore; they are **files in the Drive**, one pair per
 * drive root, resolved by a **directory cascade** where the more specific drive overrides the broader:
 *
 *     org-drive  ‹  user-drive  ‹  project-drive  ‹  repo/cwd `.env`
 *    (least specific)                                  (most specific)
 *
 * Each drive root holds two files:
 *   - **`.env`** — plaintext `dotenv` for non-secret config (visible/editable in the editor + WebDAV,
 *     exactly the convention a checked-out repo already uses).
 *   - **`.env.enc`** — an AES-GCM-encrypted blob of a `dotenv` document (an opaque file in the listing;
 *     values never appear in the editor, WebDAV body, chat transcript, or any log; decrypted ONLY
 *     server-side at the point of use).
 *
 * This generalizes uniformly to repo CI: a checked-out repo's own `.env` is just the most-specific
 * `local` layer — "env vars for the commandagi repo CI" is the same mechanism as "env vars for a drive".
 *
 * Agents reference a value by name with a `${env:KEY}` placeholder; the worker expands it at tool
 * dispatch (see the agent platform), so the secret is substituted into the outbound effect while the
 * model only ever saw the placeholder. This module is the shared vocabulary + the pure helpers
 * (dotenv parse/serialize, the cascade, ref expansion, redaction). All I/O lives in the data layer.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import { Id, Timestamp } from "./scalars.js";

// ─── Layers ─────────────────────────────────────────────────────────────────

/**
 * The drive layers a variable can live at, ordered LEAST → MOST specific. `org` = the org drive (an org
 * is a project), `user` = the user's personal drive, `project` = the org drive the run executes in,
 * `local` = the repo/cwd `.env` of a checked-out tree (CI). {@link ENV_LAYER_PRECEDENCE} is this order;
 * the cascade applies later layers on top of earlier ones.
 */
export const EnvLayer = lazySchema(() => z.enum(["org", "user", "project", "local"]));
export type EnvLayer = z.infer<typeof EnvLayer>;

/** Cascade order, least → most specific. A later layer's value overrides an earlier layer's. */
export const ENV_LAYER_PRECEDENCE: readonly EnvLayer[] = [
  "org",
  "user",
  "project",
  "local",
] as const;

// ─── File conventions ─────────────────────────────────────────────────────────

/** Plaintext `dotenv` config at a drive root — non-secret, visible/editable in the editor + WebDAV.
 *  Identical convention to a checked-out repo's own `.env` (the `local` layer). */
export const ENV_CONFIG_FILE = ".env";
/** AES-GCM-encrypted `dotenv` blob at a drive root — secret values, never shown in plaintext. */
export const ENV_SECRETS_FILE = ".env.enc";
/** The repo/cwd-local plaintext env file (the `local` layer, e.g. a checked-out repo's gitignored `.env`). */
export const ENV_LOCAL_FILE = ".env";

/**
 * A workspace **shell profile** at a drive root — a plaintext `dotenv`-superset shell script sourced
 * into any shell/CI step that runs in the drive (aliases, PATH, functions — anything `.env` can't
 * express). Resolved by the SAME cascade as env: org-drive → user-drive → project-drive → repo `.profile`,
 * each `source`d in order so a later layer overrides an earlier one. Profiles are plaintext (a shell
 * script is inherently visible); secrets stay in {@link ENV_SECRETS_FILE} and are injected as env BEFORE
 * the profile is sourced, so a profile may reference `$KEY` / `${env:KEY}`.
 */
export const ENV_PROFILE_FILE = ".profile";

// ─── Validation ─────────────────────────────────────────────────────────────

/** Valid env var name (POSIX-ish), matching the site-env rule. */
export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const ENV_KEY_MAX = 128;
export const ENV_VALUE_MAX = 16_384;

/** Whether a string is a valid env var key. */
export function isValidEnvKey(key: string): boolean {
  return key.length > 0 && key.length <= ENV_KEY_MAX && ENV_KEY_RE.test(key);
}

// ─── dotenv parse / serialize ──────────────────────────────────────────────────

/**
 * Parse a `dotenv` document into a `{key→value}` map. Supports `KEY=value`, `export KEY=value`, `#`
 * comments and blank lines, single/double-quoted values (with `\n`/`\t`/`\"` escapes inside double
 * quotes), and trailing inline comments after unquoted values. Invalid keys are skipped. This is the
 * canonical reader for both `.commandagi/env` (plaintext) and the decrypted `.commandagi/secrets` body.
 */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!text) return out;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimStart();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    let key = line.slice(0, eq).trim();
    if (key.startsWith("export ")) key = key.slice("export ".length).trim();
    if (!isValidEnvKey(key)) continue;
    let rest = line.slice(eq + 1).trim();
    let value: string;
    if (rest.startsWith('"')) {
      // double-quoted: consume to the closing unescaped quote, apply escapes
      let buf = "";
      for (let i = 1; i < rest.length; i++) {
        const ch = rest[i]!;
        if (ch === "\\" && i + 1 < rest.length) {
          const n = rest[++i]!;
          buf += n === "n" ? "\n" : n === "t" ? "\t" : n === "r" ? "\r" : n;
        } else if (ch === '"') {
          break;
        } else {
          buf += ch;
        }
      }
      value = buf;
    } else if (rest.startsWith("'")) {
      // single-quoted: literal, to the closing quote (no escapes)
      const end = rest.indexOf("'", 1);
      value = end === -1 ? rest.slice(1) : rest.slice(1, end);
    } else {
      // unquoted: strip a trailing inline ` # comment`, then trim
      const hash = rest.indexOf(" #");
      if (hash !== -1) rest = rest.slice(0, hash);
      value = rest.trim();
    }
    if (value.length <= ENV_VALUE_MAX) out[key] = value;
  }
  return out;
}

/** Whether a value needs quoting on serialize (empty, whitespace, quotes, `#`, or escapes). */
function needsQuoting(v: string): boolean {
  return v === "" || /[\s"'#\\]/.test(v);
}

/**
 * Serialize a `{key→value}` map to a stable, sorted `dotenv` document. Values that need it are
 * double-quoted with `\n`/`\t`/`\r`/`"`/`\` escaped, so a round-trip through {@link parseDotenv} is
 * lossless. Used to write back both the plaintext config and the (pre-encryption) secrets body.
 */
export function serializeDotenv(map: Record<string, string>): string {
  const keys = Object.keys(map).sort();
  const lines = keys.map((k) => {
    const v = map[k] ?? "";
    if (!needsQuoting(v)) return `${k}=${v}`;
    const esc = v
      .replace(/\\/g, "\\\\")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/\t/g, "\\t")
      .replace(/"/g, '\\"');
    return `${k}="${esc}"`;
  });
  return lines.length ? lines.join("\n") + "\n" : "";
}

// ─── Shapes ─────────────────────────────────────────────────────────────────

/** Metadata for a single declared var at a layer — NEVER carries the value. */
export const EnvVarMeta = lazySchema(() => z.object({
  layer: EnvLayer,
  /** The drive/repo the layer resolves to (owner id of the drive, or repo id). */
  scopeId: Id,
  key: z.string(),
  /** True when it lives in the encrypted `.commandagi/secrets` file rather than plaintext `.commandagi/env`. */
  secret: z.boolean(),
  updatedAt: Timestamp.optional(),
}));
export type EnvVarMeta = z.infer<typeof EnvVarMeta>;

/** A key in the RESOLVED (effective) set, plus which layer won the cascade. No value. */
export const ResolvedEnvKey = lazySchema(() => z.object({
  key: z.string(),
  /** The layer whose value is in effect after the cascade. */
  source: EnvLayer,
  /** Whether the winning value came from an encrypted secrets file. */
  secret: z.boolean().optional(),
}));
export type ResolvedEnvKey = z.infer<typeof ResolvedEnvKey>;

/** The identifiers that locate a resolution context (any subset; more specific layers are optional). */
export interface EnvContext {
  /** Org drive — the org is a project, so this is its project id. */
  orgId?: string | null;
  /** User (personal) drive owner. */
  userId: string;
  /** Project drive the run executes in (the thread's / agent's container project). */
  ownerScope?: string | null;
}

// ─── Cascade ──────────────────────────────────────────────────────────────────

/**
 * Merge per-layer maps in cascade order (least → most specific). Pass them keyed by layer; missing
 * layers are skipped. Returns the effective map (later layers override earlier).
 */
export function mergeEnv(
  layers: Partial<Record<EnvLayer, Record<string, string>>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const layer of ENV_LAYER_PRECEDENCE) {
    const m = layers[layer];
    if (m) for (const [k, v] of Object.entries(m)) out[k] = v;
  }
  return out;
}

/**
 * Resolve which layer provides the effective value for each key (for a keys-only "what's in effect"
 * view). Returns one entry per distinct key, with the winning (most specific) layer.
 */
export function resolveEnvSources(
  layers: Partial<Record<EnvLayer, Record<string, string>>>,
): ResolvedEnvKey[] {
  const winner = new Map<string, EnvLayer>();
  for (const layer of ENV_LAYER_PRECEDENCE) {
    const m = layers[layer];
    if (m) for (const k of Object.keys(m)) winner.set(k, layer);
  }
  return [...winner.entries()]
    .map(([key, source]) => ({ key, source }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

// ─── ${env:KEY} references ──────────────────────────────────────────────────────

/**
 * The placeholder agents use to reference a secret without seeing it: `${env:KEY}`. The worker expands
 * it at the dispatch boundary from the resolved env. An explicit `env:` prefix avoids clobbering other
 * `${…}` templating.
 */
export const ENV_REF_RE = /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Whether a string contains at least one `${env:KEY}` reference. */
export function hasEnvRef(s: string): boolean {
  ENV_REF_RE.lastIndex = 0;
  const found = ENV_REF_RE.test(s);
  // `test` on a /g/ regex ADVANCES lastIndex, and this one is module-level shared state — leaving it
  // dirty makes the next `matchAll`/`test` start mid-string and miss real references.
  ENV_REF_RE.lastIndex = 0;
  return found;
}

/** The distinct keys a string references as `${env:KEY}`, in order of first appearance. */
export function envRefKeys(s: string): string[] {
  return [...new Set([...s.matchAll(new RegExp(ENV_REF_RE.source, "g"))].map((m) => m[1]!))];
}

/** Expand `${env:KEY}` references in a string from the resolved env. Unknown keys are left untouched. */
export function expandEnvRefs(s: string, env: Record<string, string>): string {
  return s.replace(ENV_REF_RE, (whole, key: string) => (key in env ? env[key]! : whole));
}

/**
 * Deep-expand `${env:KEY}` references in any JSON-ish value (string / array / plain object). Returns a
 * new value; non-string leaves pass through unchanged. Used to substitute secrets into tool arguments.
 */
export function expandEnvDeep<T>(value: T, env: Record<string, string>): T {
  if (typeof value === "string") return expandEnvRefs(value, env) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => expandEnvDeep(v, env)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = expandEnvDeep(v, env);
    return out as unknown as T;
  }
  return value;
}

/**
 * Redact secret values out of a string for safe logging: any occurrence of a resolved value is replaced
 * by its `${env:KEY}` placeholder. Use before persisting/logging anything that may have been expanded.
 */
export function redactEnvValues(s: string, env: Record<string, string>): string {
  let out = s;
  for (const [k, v] of Object.entries(env)) {
    if (v && v.length >= 4) out = out.split(v).join(`\${env:${k}}`);
  }
  return out;
}

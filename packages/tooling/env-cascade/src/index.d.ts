/** Types of @commandagi/secrets (README.md). The service-account rules are `@commandagi/secrets/services`. */
import type { ServiceAccount } from "./services.js";

/** One deployed env of a worker: its script's name, wrangler's `--env` (none: the top level), and whose takes it reads. */
export interface WorkerEnv { script: string; env?: string | null; takeFrom?: string }
export interface Worker {
  /** Where wrangler runs, relative to the routing's repository. */
  dir: string;
  /** The wrangler config, relative to `dir` (none: the folder's own). */
  config?: string | null;
  /** What `push <worker> local` writes, relative to the repository (gitignored). */
  localFile?: string;
  /** Read the routing's `base` files under this worker's own. */
  sharedBase?: boolean;
  /** Read the routing's `keys` too. */
  keys?: boolean;
  /** The worker's `Env` interface, relative to `dir`: it receives only the names it declares. */
  declares?: string;
  /** Plaintext vars injected at deploy time (e.g. via `wrangler deploy --var`), counted against TEXT_BINDING_LIMIT. */
  deployVars?: string[];
  /** Families of lines the code reads as one JSON object: { BINDING: /member/ }. */
  groups?: Record<string, RegExp>;
  /** Keys taken from another worker's cascade for the same env: { worker: [KEY] }. */
  take?: Record<string, string[]>;
  /** The env files per env, lowest first (default: base, .env.<worker>, .env.<worker>.<env>). */
  files?: Record<string, string[]>;
  /** A checkout without this worker's files is refused by the push and SKIPPED (failing) by the drift check. */
  required?: boolean;
  /** `name`: address the script with `--name <script>` instead of `--env`. */
  target?: "name";
  envs: Record<string, WorkerEnv>;
}
export interface Routing {
  /** The calling repository's folder (the CLI: the routing file's folder). */
  repo?: string;
  /** Where the env files are, relative to `repo` (default `repo`). */
  root?: string;
  /** A variable that, when set, names the folder of the env files instead. */
  rootEnv?: string;
  /** The service accounts' registry (CSV), relative to `repo`. */
  registry?: string;
  /** The shared files of a worker with `sharedBase` (default [".env"]). */
  base?: string[];
  workers?: Record<string, Worker>;
  /** The store `push <env>` means when no store is named. */
  store?: string;
  github?: {
    /** env → GitHub environment, or null for the repository's own secrets. */
    envs: Record<string, string | null>;
    takes?: Record<string, { worker: string; keys: string[] }>;
    /** The env files per env (default `.env.gh.<env>`). */
    files?: Record<string, string[]>;
    /** A cascade file and key holding gh's token (none: gh's own sign-in). */
    token?: [string, string];
    /** Audit the repository's own secrets as holding nothing. */
    auditRepository?: boolean;
  };
  cloudflare?: { token?: [string, string]; account?: [string, string] | string };
  keys?: (root: string, env: string) => { entries: [string, string, string][]; label: string };
  /** `pnpm`: run wrangler by `pnpm --dir <dir> exec`; otherwise the folder's own binary, else npx. */
  wrangler?: "pnpm" | "bin";
  /** Refusals of a store before anything is sent (a live key on a test tier). */
  check?: (store: Store, at: { worker: string; env: string }) => string[];
  /** The command a person runs to push (shown in hints). */
  pushCommand?: (worker: string, env: string) => string;
  rename?: { examples?: boolean };
}
export interface Resolved { values: Record<string, string>; declared: Set<string>; seen: string[] }
export interface Store extends Resolved { unread: string[]; accounts: Record<string, ServiceAccount[]>; problems: string[] }
export interface Target { kind: "cf" | "gh" | "gh-repo"; worker?: string; env?: string; script: string; dir?: string; ghEnv?: string | null }
export interface Cascade {
  routing: Routing;
  repo: string;
  root(): string;
  readRegistry(): string;
  tiersFor(worker: string, env: string): string[];
  resolve(root: string, worker: string, env: string): Resolved;
  storeFor(root: string, worker: string, env: string, opts?: { declaration?: string; accounts?: string }): Store;
  wranglerArgs(worker: string, env: string, sub: string[]): string[];
  wranglerVars(worker: string, env: string): string[];
  targets(): Target[];
  serviceAccounts(values: Record<string, string>, registryText?: string): { services: Record<string, ServiceAccount[]>; problems: string[] };
  workers: Record<string, Worker>;
  github: Routing["github"] | null;
  ghEnvs: Record<string, string | null>;
}
export declare const TEXT_BINDING_LIMIT: number;
export declare const SECRET_BYTES: number;
export declare const ROUTING_FILE: string;
export declare function createCascade(routing: Routing, opts?: { repo?: string }): Cascade;
export declare function parseEnv(text: string): [string, string][];
export declare function cascadeFiles(root: string): string[];
export declare function resolveTiers(root: string, files: string[]): Resolved;
export declare function declaredBindings(source: string): { names: Set<string>; patterns: RegExp[] };
export declare function serviceAccounts(values: Record<string, string>, registryText?: string): { services: Record<string, ServiceAccount[]>; problems: string[] };
/** → the exit code. A dry run unless `apply`. */
export declare function push(cascade: Cascade, opts: { worker: string; env: string; apply?: boolean; prune?: boolean; withdraw?: string[]; log?: (s: string) => void; error?: (s: string) => void }): number;
export declare function drift(cascade: Cascade, opts?: { only?: string | null; allowUnpushed?: boolean; withdrawing?: string[]; json?: boolean; log?: (s: string) => void }): { code: number; report: object[] };
export declare function parseMap(text: string): Map<string, string>;
export declare function renameIn(text: string, map: Map<string, string>): { text: string; renamed: { line: number; from: string; to: string }[]; mentioned: { line: number; name: string }[]; clash: string[] };
export declare function envFiles(root: string, opts?: { examples?: boolean }): string[];
export declare function renameCascade(root: string, map: Map<string, string>, opts?: { apply?: boolean; examples?: boolean }): { files: { file: string; renamed: object[]; mentioned: object[] }[]; clashes: { file: string; names: string[] }[] };
export declare function renameMain(argv: string[], opts?: { root?: string; examples?: boolean; usage?: string }): number;
export declare function findRouting(from: string, file?: string | null): string | null;
export declare function loadCascade(file: string): Promise<Cascade>;
export declare function main(argv: string[], opts?: { cwd?: string }): Promise<number>;

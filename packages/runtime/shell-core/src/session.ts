// session.ts — create + seed a persistent ShellSession for one terminal.
//
// Ported from the deleted `deployments/platform/cloudflare/web-app-worker/src/editors/ide/terminal/shell/session.ts`. The one change is that
// the workspace-env seeding (reading a `.env` and sourcing `.profile`) moved to `index.ts`'s lazy init
// so this stays a pure, dependency-free constructor.

import { normPath } from "./path";
import type { ShellSession } from "./types";

/**
 * A fresh shell session pinned under `rootPath`, seeded with a few default variables.
 *
 * `env` is the caller's already-resolved DRIVE CASCADE (org ‹ user ‹ project — plaintext `.env` plus the
 * decrypted `.env.enc`, see `@commandagi/core` `env-vars.ts`). It is seeded here rather than read by the
 * interpreter because decryption is the caller's boundary, never this interpreter's. Every seeded key is
 * marked exported, so a subprocess/`run_code` hook inherits it exactly as it would on a real machine.
 * The workspace's OWN `.env` at cwd is still layered on top lazily (the `local` layer) — later and more
 * specific wins, matching `ENV_LAYER_PRECEDENCE`.
 */
export function createShellSession(rootPath = "", env?: Record<string, string>): ShellSession {
  const root = normPath(rootPath);
  const vars = new Map<string, string>([
    ["HOME", "/" + root],
    ["PWD", "/" + root],
    ["SHELL", "/usr/bin/cagi-sh"],
    ["USER", "you"],
    ["PS1", "$ "],
    ["IFS", " \t\n"],
    ["?", "0"],
  ]);
  const exported = new Set(["HOME", "PWD", "SHELL", "USER"]);
  for (const [k, v] of Object.entries(env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue; // a non-POSIX name can't be a shell variable
    vars.set(k, v);
    exported.add(k);
  }
  return {
    cwd: root,
    rootPath: root,
    vars,
    exported,
    aliases: new Map(),
    functions: new Map(),
    options: new Set(),
    status: 0,
    history: [],
    dirs: [root],
    positional: [],
    name: "cagi-sh",
    lastBg: 0,
    initialized: false,
  };
}

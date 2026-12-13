/**
 * Native-messaging host registration — the install step that lets Chrome find our relay
 * (`com.commandagi.host`). Mirrors what Claude Code does for
 * `com.anthropic.claude_code_browser_extension`: write a small JSON manifest into each installed
 * browser's NativeMessagingHosts directory; Chrome reads it on startup.
 *
 * Capability-gated + idempotent: we only write under browser config dirs that already exist (a
 * browser that isn't installed gets nothing), rewrite only on content change, and never throw —
 * the report says exactly what happened. On Windows the manifest location is a registry value
 * (HKCU\Software\Google\Chrome\NativeMessagingHosts\com.commandagi.host) which we set via
 * `reg.exe`; capability-reported, untested path — flagged in the report.
 *
 * The manifest `path` must be an executable, so we also emit a launcher script next to the config
 * that execs the current Node (or the desktop app's Electron binary with ELECTRON_RUN_AS_NODE=1)
 * on the bundled native-host entry.
 */
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const NATIVE_HOST_NAME = "com.commandagi.host";

export interface RegisterOptions {
  /** Allowed extension ids (load-unpacked id now, the Web Store id once published). */
  extensionIds: string[];
  /** Absolute path to the compiled native-host entry (dist/extension/native-host.js). */
  entryPath: string;
  /** Node executable to launch it with; defaults to the current one (Electron-safe). */
  execPath?: string;
  /** Directory for the launcher script (defaults to the commandagi config dir). */
  launcherDir?: string;
  /** Test hook: write manifests under this dir instead of the real browser config dirs. */
  baseDirOverride?: string;
}

export interface RegisterReport {
  written: string[];
  unchanged: string[];
  skipped: string[];
  launcher?: string;
}

/** Per-browser NativeMessagingHosts parents, relative to the platform's config root. */
function browserDirs(): Array<{ name: string; parent: string }> {
  const home = homedir();
  if (process.platform === "darwin") {
    const as = join(home, "Library", "Application Support");
    return [
      { name: "chrome", parent: join(as, "Google", "Chrome") },
      { name: "chrome-canary", parent: join(as, "Google", "Chrome Canary") },
      { name: "chromium", parent: join(as, "Chromium") },
      { name: "brave", parent: join(as, "BraveSoftware", "Brave-Browser") },
      { name: "edge", parent: join(as, "Microsoft Edge") },
    ];
  }
  // linux + everything else posix-ish
  const cfg = process.env.XDG_CONFIG_HOME || join(home, ".config");
  return [
    { name: "chrome", parent: join(cfg, "google-chrome") },
    { name: "chrome-beta", parent: join(cfg, "google-chrome-beta") },
    { name: "chromium", parent: join(cfg, "chromium") },
    { name: "brave", parent: join(cfg, "BraveSoftware", "Brave-Browser") },
    { name: "edge", parent: join(cfg, "microsoft-edge") },
  ];
}

function defaultLauncherDir(): string {
  return (
    process.env.COMMANDAGI_CONFIG_DIR ||
    (process.platform === "win32"
      ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "CommandAGI")
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support", "CommandAGI")
        : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "commandagi"))
  );
}

/** Write the launcher the manifest points at. ELECTRON_RUN_AS_NODE makes the desktop app's own
 *  binary act as node, so the bundled relay needs no separate node install. */
export function writeLauncher(opts: RegisterOptions): string {
  const dir = opts.launcherDir ?? defaultLauncherDir();
  mkdirSync(dir, { recursive: true });
  const exec = opts.execPath ?? process.execPath;
  if (process.platform === "win32") {
    const p = join(dir, "commandagi-native-host.bat");
    const body = `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${exec}" "${opts.entryPath}" %*\r\n`;
    writeIfChanged(p, body);
    return p;
  }
  const p = join(dir, "commandagi-native-host.sh");
  const body = `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec "${exec}" "${opts.entryPath}" "$@"\n`;
  writeIfChanged(p, body);
  chmodSync(p, 0o755);
  return p;
}

export function buildManifest(
  opts: RegisterOptions,
  launcherPath: string,
): Record<string, unknown> {
  return {
    name: NATIVE_HOST_NAME,
    description: "CommandAGI host daemon bridge (browser tab surfaces)",
    path: launcherPath,
    type: "stdio",
    allowed_origins: opts.extensionIds.map((id) => `chrome-extension://${id}/`),
  };
}

function writeIfChanged(path: string, content: string): boolean {
  try {
    if (readFileSync(path, "utf8") === content) return false;
  } catch {
    /* absent — write */
  }
  writeFileSync(path, content, "utf8");
  return true;
}

/**
 * Register the native host into every installed Chromium-family browser. Idempotent, never throws.
 */
export async function registerNativeHost(opts: RegisterOptions): Promise<RegisterReport> {
  const report: RegisterReport = { written: [], unchanged: [], skipped: [] };
  if (opts.extensionIds.length === 0) {
    report.skipped.push(
      "no extension ids configured — load the unpacked extension once, then set COMMANDAGI_EXTENSION_IDS (or config.extensionIds) to its id",
    );
    return report;
  }
  let launcher: string;
  try {
    launcher = writeLauncher(opts);
    report.launcher = launcher;
  } catch (err) {
    report.skipped.push(`launcher write failed: ${String(err)}`);
    return report;
  }
  const manifest = JSON.stringify(buildManifest(opts, launcher), null, 2) + "\n";

  if (process.platform === "win32" && !opts.baseDirOverride) {
    // Windows: manifest path lives in the registry, not a directory convention.
    const manifestPath = join(dirname(launcher), `${NATIVE_HOST_NAME}.json`);
    try {
      writeIfChanged(manifestPath, manifest);
      for (const hive of [
        `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
        `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
      ]) {
        await execFileAsync("reg.exe", [
          "add",
          hive,
          "/ve",
          "/t",
          "REG_SZ",
          "/d",
          manifestPath,
          "/f",
        ]);
        report.written.push(hive);
      }
    } catch (err) {
      report.skipped.push(`windows registry registration failed: ${String(err)}`);
    }
    return report;
  }

  for (const b of browserDirs()) {
    const parent = opts.baseDirOverride ? join(opts.baseDirOverride, b.name) : b.parent;
    if (!opts.baseDirOverride && !existsSync(parent)) {
      report.skipped.push(`${b.name}: not installed (${parent} absent)`);
      continue;
    }
    try {
      const dir = join(parent, "NativeMessagingHosts");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${NATIVE_HOST_NAME}.json`);
      if (writeIfChanged(file, manifest)) report.written.push(file);
      else report.unchanged.push(file);
    } catch (err) {
      report.skipped.push(`${b.name}: ${String(err)}`);
    }
  }
  return report;
}

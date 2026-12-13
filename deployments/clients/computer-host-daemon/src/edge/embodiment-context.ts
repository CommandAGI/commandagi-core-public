/**
 * Desktop `embodiment-context` edge binding.
 *
 * This deliberately exposes a bounded operational snapshot rather than Node's full `os` module:
 * no usernames, home directories, interface addresses, environment variables, process lists, or
 * machine identifiers cross the edge. The cloud agent gets enough context to choose sensible work
 * (power/architecture/capacity/timezone), while the user's desktop remains the consent/execution
 * authority.
 */
import type { EdgeIntegrationProvider } from "@commandagi/host-core";
import {
  arch,
  availableParallelism,
  cpus,
  endianness,
  freemem,
  loadavg,
  machine,
  platform,
  release,
  totalmem,
  type,
  uptime,
} from "node:os";

export interface DesktopEmbodimentContext {
  platform: "macos" | "windows" | "linux";
  os: {
    family: string;
    release: string;
    architecture: string;
    machine: string;
    endianness: string;
  };
  compute: {
    logicalProcessors: number;
    availableParallelism: number;
    loadAverage?: [number, number, number];
  };
  memory: {
    totalBytes: number;
    freeBytes: number;
  };
  uptimeSeconds: number;
  locale: string;
  timezone: string;
  observedAt: number;
}

export function desktopEdgePlatform(
  value: NodeJS.Platform = process.platform,
): DesktopEmbodimentContext["platform"] {
  if (value === "darwin") return "macos";
  if (value === "win32") return "windows";
  if (value === "linux") return "linux";
  throw new Error(`unsupported_desktop_platform:${value}`);
}

export function readDesktopEmbodimentContext(now = Date.now()): DesktopEmbodimentContext {
  const currentPlatform = desktopEdgePlatform();
  const locale = Intl.DateTimeFormat().resolvedOptions().locale || "und";
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const currentLoad = loadavg();
  return {
    platform: currentPlatform,
    os: {
      family: type(),
      release: release(),
      architecture: arch(),
      machine: machine(),
      endianness: endianness(),
    },
    compute: {
      logicalProcessors: cpus().length,
      availableParallelism: availableParallelism(),
      // Windows reports [0,0,0]; omit that misleading Unix-specific measurement there.
      ...(currentPlatform === "windows"
        ? {}
        : {
            loadAverage: [currentLoad[0], currentLoad[1], currentLoad[2]] as [
              number,
              number,
              number,
            ],
          }),
    },
    memory: {
      totalBytes: totalmem(),
      freeBytes: freemem(),
    },
    uptimeSeconds: Math.max(0, Math.floor(uptime())),
    locale,
    timezone,
    observedAt: now,
  };
}

export class DesktopEmbodimentContextProvider implements EdgeIntegrationProvider {
  readonly id = "embodiment-context";
  readonly shim = "embodiment-context/node";

  async available(): Promise<boolean> {
    try {
      desktopEdgePlatform();
      return true;
    } catch {
      return false;
    }
  }

  async call(operation: string): Promise<unknown> {
    if (operation === "status") {
      return {
        available: await this.available(),
        platform: desktopEdgePlatform(),
        shim: this.shim,
      };
    }
    if (operation === "snapshot") return readDesktopEmbodimentContext();
    throw new Error(`unsupported_embodiment_context_operation:${operation}`);
  }
}

export function makeDesktopEdgeIntegrations(): EdgeIntegrationProvider[] {
  return [new DesktopEmbodimentContextProvider()];
}

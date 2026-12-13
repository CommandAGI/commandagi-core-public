import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";

/**
 * Pure resource-class and capability primitives shared across open packages.
 */

export const Capability = lazySchema(() => z.enum(["viewer", "operator", "manager"]));
export type Capability = z.infer<typeof Capability>;

/**
 * Map a connect kind ("desktop", "phone", "camera", "printer", "laser", "cnc", "simulation", "robot")
 * to its embodiment kind and `byo.<class>` resource class name.
 */
export function byoEmbodimentMapping(connectKind: string): { kind: string; resourceClass: string } {
  switch (connectKind) {
    case "computer":
    case "desktop":
      return { kind: "desktop", resourceClass: "byo.desktop" };
    case "phone":
      return { kind: "phone", resourceClass: "byo.phone" };
    case "camera":
      return { kind: "camera", resourceClass: "byo.camera" };
    case "printer":
      return { kind: "printer", resourceClass: "byo.printer" };
    case "laser":
      return { kind: "laser", resourceClass: "byo.laser" };
    case "cnc":
      return { kind: "cnc", resourceClass: "byo.cnc" };
    case "simulation":
      return { kind: "sim", resourceClass: "byo.sim" };
    default:
      return { kind: "robot", resourceClass: "byo.robot" };
  }
}

export type CapacityClassKind =
  | "computer"
  | "robot"
  | "camera"
  | "printer"
  | "laser"
  | "cnc"
  | "simulation"
  | "phone"
  | "human"
  | "service";

const OS_SEATS: ReadonlySet<string> = new Set(["seat.windows", "seat.macos", "seat.linux"]);

const BYO_CONNECT_KINDS = [
  "desktop",
  "phone",
  "camera",
  "printer",
  "laser",
  "cnc",
  "simulation",
  "robot",
] as const;

const BYO_EMBODIMENT_KIND_TO_CLASS_KIND: Record<string, CapacityClassKind> = {
  desktop: "computer",
  phone: "phone",
  camera: "camera",
  printer: "printer",
  laser: "laser",
  cnc: "cnc",
  sim: "simulation",
  robot: "robot",
};

const BYO_CLASS_KIND: ReadonlyMap<string, CapacityClassKind> = new Map(
  BYO_CONNECT_KINDS.flatMap((connect) => {
    const { kind, resourceClass } = byoEmbodimentMapping(connect);
    const classKind = BYO_EMBODIMENT_KIND_TO_CLASS_KIND[kind];
    return classKind ? [[resourceClass, classKind] as const] : [];
  }),
);

/** Classify a resource class string (e.g. `vm.cpu-4`, `robot.arm`, `seat.human`, `byo.phone`) into its kind, or `null` if unrecognised. */
export function resourceClassKind(resourceClass: string): CapacityClassKind | null {
  const rc = resourceClass.trim().toLowerCase();
  if (!rc) return null;
  if (rc.startsWith("vm.")) return "computer";
  if (rc.startsWith("device.")) return "computer";
  if (rc.startsWith("seat.")) return OS_SEATS.has(rc) ? "computer" : "human";
  if (rc.startsWith("human.")) return "human";
  if (rc.startsWith("robot.")) return "robot";
  if (rc.startsWith("sim.")) return "simulation";
  if (rc.startsWith("svc.")) return "service";
  if (rc.startsWith("mobile.")) return "phone";
  const byo = BYO_CLASS_KIND.get(rc);
  if (byo) return byo;
  return null;
}

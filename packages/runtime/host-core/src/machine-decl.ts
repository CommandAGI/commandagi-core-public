/**
 * The machine-declaration validator, re-exported for hosts.
 *
 * The rule itself lives in `@commandagi/core` beside the driver catalog it consults. This file exists
 * for exactly one reason: `deployments/clients/computer-host-daemon` deliberately takes NO dependency on `@commandagi/core`
 * (see its overlay-helpers.ts / gateway.ts — the same boundary), and it is the process that actually
 * reads a declaration out of the environment. Routing that one question through host-core, which
 * already depends on core and is already the daemon's runtime, keeps the rule single-sourced rather
 * than growing a daemon-local copy free to drift from the catalog it is supposed to agree with.
 */
export {
  machineKindOf,
  parseMachineDeclaration,
  resolveMachineKind,
  validateMachineDeclaration,
  type FabricatorKind,
  type MachineDeclaration,
} from "@commandagi/primitives";

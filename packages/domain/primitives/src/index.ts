/**
 * `@commandagi/primitives` — pure, generic domain primitives shared by open CommandAGI packages.
 *
 * Heavy subpath-only modules (`./format`, `./edge-integrations`, `./contract`, `./contract-verify`)
 * are deliberately NOT re-exported from this root barrel to keep cold-start CPU low.
 */
export * from "@commandagi/node-kinds";
export * from "@commandagi/time";
export * from "./lazy-schema.js";
export * from "./scalars.js";
export * from "./resource-class.js";
export * from "./hidden.js";
export * from "./mnt-fs.js";
export * from "./home-fs.js";
export * from "./env-vars.js";
export * from "./remote-mounts.js";
export * from "./document-view.js";
export * from "./clock.js";
export * from "./interaction.js";
export * from "./studio.js";
export * from "./resource-ref.js";
export * from "./command-stream.js";
export * from "./robotHardware.js";
export * from "./robot-action-gateway.js";
export * from "./machine-drivers.js";
export * from "./embodimentProvisioning.js";
export * from "./hid-relay.js";
export * from "./overlay.js";
export * from "./presence.js";
export * from "./workerInstructions.js";
export * from "./observation-match.js";
export * from "./source-trigger-gate.js";
export * from "./genmodels.js";
export * from "./apps.js";
export * from "./app-manifest.js";
export * from "./task.js";
export * from "./calendar.js";
export * from "./contacts.js";
export * from "./vcard.js";
export * from "./pim-files.js";
export * from "./sim-success.js";
export * from "./vc.js";

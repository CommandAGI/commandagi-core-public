/**
 * `@commandagi/host-core/webserial` — WebSerial servo buses and the arm driver they carry.
 *
 * A SUBPATH rather than part of the root barrel, because this half is browser-only by nature:
 * `navigator.serial` exists in a page and an extension context and nowhere else, so a Node daemon or
 * the Expo app must never pull it in by importing `HostClient`. Two consumers today — the web app's
 * USB-robot sheet and `deployments/clients/chrome-extension`'s robot page.
 */
export * from "./servoBus.js";
export * from "./webSerialArm.js";

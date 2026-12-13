/**
 * Worker-mode instruction copy now lives in `@commandagi/core` so the web Worker surface and the
 * mobile screen phrase actions identically. Re-exported here to keep existing imports + tests stable.
 */
export { humanText, spokenText } from "@commandagi/primitives";

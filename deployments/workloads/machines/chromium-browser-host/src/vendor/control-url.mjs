// THE runtime control-URL contract — ONE producer for every first-party runtime.
//
// `authorizeRt` (`deployments/platform/cloudflare/api-worker/src/routes/rt.ts`) decides whether a WebSocket connection to
// `/v1/rt/run/:key` is a RUNTIME (vs. an anonymous viewer) from the QUERY STRING alone —
// `url.searchParams.get("runtime") === "1"` — and reads `role`/`token` the same way. It never
// inspects request headers on this path. That is the whole contract; this file is the one place
// that spells it.
//
// Until 2026-09-09 eight first-party services each hand-built this query string independently
// (`services/{sim,runtime,browser,pose,vla,stt,scene-splat,sam3d}`, plus a ninth,
// `deployments/workloads/processors/video-object-indexer`, found while consolidating this — none of them named it). Seven of the
// eight got it right by copying working code; the cloud's simulation host sent the token as an
// `authorization: Bearer` header instead, so `authorizeRt` never saw a runtime connection, the
// AgentThread DO never registered one, and the world streamed zero STATE frames — silently, because
// nothing had an `error`/`unexpected-response` listener either. See
// docs/records/findings/2026-09-09-cloud-sim-runtime-never-connects-in-dev-zero-state-frames.md for that
// incident and docs/records/findings/2026-09-09-runtime-control-url-eight-hand-spellings-one-owner.md for
// this file's reason to exist.
//
// WHY THIS FILE IS PLAIN JAVASCRIPT, NOT TYPESCRIPT, IN AN OTHERWISE ALL-`.ts` PACKAGE: a runtime that needs this
// contract (`deployments/workloads/machines/chromium-browser-host`) is NOT a pnpm workspace
// member — it builds as a standalone Docker image with no workspace symlinks — and it
// runs plain `node src/main.mjs` with no compile/transpile step at all. A `.ts` producer would need a
// build step before `browser` could execute it, which is exactly the kind of contortion the platform
// asks us not to add. Plain ESM + JSDoc types is importable, byte-identical, and typechecked by
// this package's own `tsc --noEmit` (`allowJs` + `checkJs` in its tsconfig), with zero
// transpilation anywhere. `.ts` CONSUMERS read `control-url.d.mts` beside this file, NOT the JSDoc:
// this line used to say consumers typechecked it "via allowJs", which asserted something about
// every consumer's tsconfig that was not true -- `deployments/clients/chrome-extension` sets none and failed with TS7016.
// A declaration file costs none of the properties above; a consumer-side `allowJs` would have to be
// repeated in every consumer forever.
// `services/{runtime,pose,vla,stt,scene-splat,sam3d,semantic-video}` are Python and cannot import this
// file at all, in any form — see the seven `ws_url`/`runtime_ws_url` functions there, and
// `scripts/checks/check-runtime-control-url.mjs`, which keeps them honest by comparing their hand-written
// bodies against the same contract this file encodes, since they cannot share the code itself.

/**
 * @typedef {object} RuntimeControlUrlOptions
 * @property {string} [role] Defaults to `"agent"` — every first-party runtime connects with this role.
 */

/**
 * Build the control-session WebSocket URL a runtime opens to publish onto its own session: appends
 * `runtime=1&role=<role>&token=<token>` to the query string, preserving any query the base URL
 * already carries and URL-encoding the token.
 *
 * NO FALLBACKS: a runtime that cannot construct a real control URL cannot connect, so this throws
 * loudly rather than returning a URL missing its token — a runtime that "starts" without a way to
 * connect is exactly the failure mode `docs/records/findings/2026-09-09-...` cost us.
 *
 * @param {string} controlUrl The base control URL (`COMMANDAGI_CONTROL_URL` / `COMMANDAGI_API_ORIGIN`
 *   + `/rt/run/<key>`, in whatever scheme it already carries — this function does not rewrite
 *   `https:`/`http:` to `wss:`/`ws:`; callers that need that conversion do it before calling this).
 * @param {string} token The runtime's session token (`COMMANDAGI_TOKEN`).
 * @param {RuntimeControlUrlOptions} [opts]
 * @returns {string}
 */
export function runtimeControlUrl(controlUrl, token, opts = {}) {
  if (!controlUrl) {
    throw new Error("runtimeControlUrl: controlUrl is required (COMMANDAGI_CONTROL_URL missing?)");
  }
  if (!token) {
    throw new Error("runtimeControlUrl: token is required (COMMANDAGI_TOKEN missing?)");
  }
  const role = opts.role ?? "agent";
  const sep = controlUrl.includes("?") ? "&" : "?";
  return `${controlUrl}${sep}runtime=1&role=${encodeURIComponent(role)}&token=${encodeURIComponent(token)}`;
}

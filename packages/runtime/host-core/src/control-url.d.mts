// TYPES FOR `control-url.mjs`, HAND-WRITTEN AND NOT GENERATED.
//
// The implementation is deliberately plain ESM + JSDoc rather than `.ts` — its own header explains
// why at length: `deployments/workloads/machines/chromium-browser-host` runs `node src/main.mjs` with no compile step and is
// not a pnpm workspace member, so a `.ts` producer would need a build stage before it could execute the one contract it
// must not diverge from.
//
// WHAT THIS FILE FIXES. That header also claimed the module was "typechecked by both `.ts` consumers
// (`allowJs`) and this package's own `tsc --noEmit`". The second half is true — `packages/runtime/host-core/
// tsconfig.json` sets `allowJs` + `checkJs`. The first half was an assumption about every consumer's
// tsconfig, and `deployments/clients/chrome-extension` does not set `allowJs`: it imports `protocol.ts`, which imports this
// module, and failed with
//
//     TS7016: Could not find a declaration file for module './control-url.mjs'
//
// A declaration file is the fix that costs nothing the module was protecting: it is not a build step,
// it emits nothing, `node src/main.mjs` is untouched, and every `.ts` consumer now resolves types
// regardless of its own `allowJs` setting — rather than each one having to opt into JS checking to
// import a contract that is the whole point of being shared.
//
// KEEP IT IN STEP WITH THE JSDoc NEXT DOOR. Two spellings of one signature is exactly the hazard this
// contract exists to remove, so the signature is deliberately tiny and `control-url.test.ts` exercises
// the implementation (not this file) against `control-url.vectors.json`.

/** Options for {@link runtimeControlUrl}. */
export interface RuntimeControlUrlOptions {
  /** Defaults to `"agent"` — every first-party runtime connects with this role. */
  role?: string;
}

/**
 * Build the control-session WebSocket URL a runtime opens to publish onto its own session: appends
 * `runtime=1&role=<role>&token=<token>`, preserving any query the base URL already carries and
 * URL-encoding the token.
 *
 * NO FALLBACKS: throws when `controlUrl` or `token` is missing, rather than returning a URL that
 * would connect as an anonymous viewer.
 */
export function runtimeControlUrl(
  controlUrl: string,
  token: string,
  opts?: RuntimeControlUrlOptions,
): string;

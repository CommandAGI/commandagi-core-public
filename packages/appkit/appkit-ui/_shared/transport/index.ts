/**
 * The shared transport — ONE animation bar for every editor and studio.
 *
 * Three layers, deliberately separable:
 *   · `timeAxis`      — pure arithmetic on a bare number (clamp, scrub, snap, quantise, advance).
 *   · `timeFormat`    — what that number MEANS (seconds · timecode · bars·beats · pages). The only
 *                       unit-aware layer, so a domain's units can never leak into another's.
 *   · `TransportBar`  — the control. Owns the invariants; takes a `TimeFormat` and a lane from its host.
 *
 * See `TransportBar.tsx` for the full "what the bar owns vs what each domain supplies" contract.
 */
export * from "./timeAxis";
export * from "./timeFormat";
export * from "./transportKeys";
export * from "./TransportBar";

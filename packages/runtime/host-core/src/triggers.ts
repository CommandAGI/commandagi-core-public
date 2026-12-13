import {
  SourceTriggerGate,
  type RuntimeSourceTrigger,
  type SourceGateDecision,
} from "@commandagi/primitives/source-trigger-gate";
import { decodeObservation } from "@commandagi/primitives";

const MAX_INLINE_STRUCTURED_BYTES = 2_000_000;
// Percent encoding can take three characters per byte; the fixed allowance covers the data: header.
const MAX_INLINE_DATA_URL_CHARS = MAX_INLINE_STRUCTURED_BYTES * 3 + 512;

/**
 * The narrow shape the host needs off the wire. It is structural so full durable Trigger rows can be
 * sent without translation, while host-core remains unaware of schemas and cognitive machinery.
 */
export type SourceGateTrigger = RuntimeSourceTrigger;

/**
 * A cheap, bounded change score (0..1) between two encoded frame payloads. We do not decode the image:
 * evenly-spaced characters plus the length delta make the work O(1) and deliberately bias toward
 * forwarding uncertain changes rather than hiding one.
 */
export function frameChangeScore(prev: string, next: string): number {
  if (prev === next) return 0;
  const max = Math.max(prev.length, next.length) || 1;
  const min = Math.min(prev.length, next.length);
  const lenDelta = Math.abs(prev.length - next.length) / max;
  const samples = Math.min(1024, min);
  if (samples === 0) return 1;
  let diff = 0;
  for (let i = 0; i < samples; i++) {
    const idx = Math.floor((i * min) / samples);
    if (prev[idx] !== next[idx]) diff++;
  }
  return Math.min(1, lenDelta + (diff / samples) * (1 - lenDelta));
}

/**
 * Source-side trigger evaluator used by every HostClient stream, not just screenshots. The generic
 * scheduler handles periodic and on-change union semantics; this wrapper adds an inexpensive visual
 * delta while leaving arbitrary data samples transparent when no trustworthy scorer exists.
 */
export class FrameGate {
  private scheduler = new SourceTriggerGate();
  /** channelId → last EMITTED frame, so slow drift accumulates against transported evidence. */
  private lastEmitted = new Map<string, string>();

  setTriggers(triggers: SourceGateTrigger[], embodimentId?: string): void {
    this.scheduler.setTriggers(triggers, embodimentId);
  }

  hasGate(channelId: string): boolean {
    return this.scheduler.hasGate(channelId);
  }

  gate(
    channelId: string,
    encodedFrame: string,
    now: number,
  ): SourceGateDecision & { score: number } {
    const prev = this.lastEmitted.get(channelId);
    const score = prev === undefined ? 1 : frameChangeScore(prev, encodedFrame);
    const decision = this.scheduler.gate(channelId, now, score);
    if (decision.emit) this.lastEmitted.set(channelId, encodedFrame);
    return { ...decision, score };
  }

  /** Evaluate cadence for a non-visual sample; on-change scoring remains at the hub. */
  gateData(channelId: string, now: number, encodedArtifact?: string): SourceGateDecision {
    return this.scheduler.gate(channelId, now, undefined, decodeStructuredValue(encodedArtifact));
  }
}

/** Decode only bounded inline JSON. Remote/binary artifacts deliberately fall back to hub evaluation. */
export function decodeStructuredValue(encodedArtifact: string | undefined): unknown {
  if (!encodedArtifact?.startsWith("data:") || encodedArtifact.length > MAX_INLINE_DATA_URL_CHARS)
    return undefined;
  const comma = encodedArtifact.indexOf(",");
  if (comma < 0) return undefined;
  const head = encodedArtifact.slice(5, comma);
  const mime = head.split(";")[0]?.toLowerCase() ?? "";
  if (!(mime === "application/json" || mime.endsWith("+json") || mime.startsWith("text/"))) {
    return undefined;
  }
  try {
    const payload = encodedArtifact.slice(comma + 1);
    let text: string;
    if (head.split(";").includes("base64")) {
      const decoded = atob(payload);
      if (decoded.length > MAX_INLINE_STRUCTURED_BYTES) return undefined;
      text = new TextDecoder().decode(Uint8Array.from(decoded, (char) => char.charCodeAt(0)));
    } else {
      text = decodeURIComponent(payload);
    }
    if (text.length > MAX_INLINE_STRUCTURED_BYTES) return undefined;
    try {
      return decodeObservation(JSON.parse(text))?.value;
    } catch {
      return mime.startsWith("text/") ? text : undefined;
    }
  } catch {
    return undefined;
  }
}

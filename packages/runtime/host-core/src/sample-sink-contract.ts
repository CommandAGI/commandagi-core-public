import type {
  HostOutbound,
  SampleSinkArtifactLite,
  SampleSinkReceiptLite,
  SampleSinkSpecLite,
} from "./protocol.js";

export const MAX_DECLARED_SAMPLE_SINKS = 64;
const MAX_ADDRESS_CHARS = 200;
const MAX_LABEL_CHARS = 240;
const MAX_KIND_CHARS = 160;
const MAX_FORMAT_CHARS = 255;
const MAX_ACCEPTS = 64;
const MAX_URL_CHARS = 24_000_000;
const MAX_REF_CHARS = 4_096;
const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024;
const MAX_DETAIL_CHARS = 1_000;

function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text && text.length <= max ? text : null;
}

function isWhole(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function normalizeSpec(value: unknown): SampleSinkSpecLite | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const allowedSpecKeys = new Set([
    "sinkId",
    "label",
    "accepts",
    "maxArtifactBytes",
    "maxInFlight",
  ]);
  if (Object.keys(input).some((key) => !allowedSpecKeys.has(key))) return null;
  const sinkId = boundedText(input.sinkId, MAX_ADDRESS_CHARS);
  if (
    !sinkId ||
    sinkId === "*" ||
    !Array.isArray(input.accepts) ||
    !input.accepts.length ||
    input.accepts.length > MAX_ACCEPTS
  )
    return null;
  const accepts = new Map<string, SampleSinkSpecLite["accepts"][number]>();
  for (const candidate of input.accepts) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const record = candidate as Record<string, unknown>;
    if (Object.keys(record).some((key) => key !== "artifactKind" && key !== "artifactFormat"))
      return null;
    const artifactKind = boundedText(record.artifactKind, MAX_KIND_CHARS);
    const artifactFormat =
      record.artifactFormat === null ? null : boundedText(record.artifactFormat, MAX_FORMAT_CHARS);
    if (
      !artifactKind ||
      artifactKind === "*" ||
      artifactFormat === "*" ||
      (artifactFormat === null && record.artifactFormat !== null)
    )
      return null;
    accepts.set(JSON.stringify([artifactKind, artifactFormat]), { artifactKind, artifactFormat });
  }
  if (!accepts.size) return null;
  const label = input.label === undefined ? undefined : boundedText(input.label, MAX_LABEL_CHARS);
  if (input.label !== undefined && !label) return null;
  const maxArtifactBytes =
    input.maxArtifactBytes === undefined
      ? undefined
      : isWhole(input.maxArtifactBytes, 1, MAX_ARTIFACT_BYTES)
        ? input.maxArtifactBytes
        : null;
  const maxInFlight =
    input.maxInFlight === undefined
      ? 1
      : isWhole(input.maxInFlight, 1, 256)
        ? input.maxInFlight
        : null;
  if (maxArtifactBytes === null || maxInFlight === null) return null;
  return {
    sinkId,
    ...(label ? { label } : {}),
    accepts: [...accepts.values()],
    ...(maxArtifactBytes === undefined ? {} : { maxArtifactBytes }),
    maxInFlight,
  };
}

/** Bounded producer-side normalization; duplicate addresses are poisoned rather than order-selected. */
export function normalizeSampleSinkSpecs(value: unknown): SampleSinkSpecLite[] {
  if (!Array.isArray(value) || value.length > MAX_DECLARED_SAMPLE_SINKS) return [];
  const byId = new Map<string, SampleSinkSpecLite>();
  const poisoned = new Set<string>();
  for (const candidate of value) {
    const spec = normalizeSpec(candidate);
    if (!spec || poisoned.has(spec.sinkId)) continue;
    if (byId.has(spec.sinkId)) {
      byId.delete(spec.sinkId);
      poisoned.add(spec.sinkId);
      continue;
    }
    byId.set(spec.sinkId, spec);
  }
  return [...byId.values()].map((spec) => ({
    ...spec,
    accepts: spec.accepts.map((accepted) => ({ ...accepted })),
  }));
}

function normalizeArtifact(value: unknown): SampleSinkArtifactLite | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const source = input.source as Record<string, unknown> | null;
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const allowedArtifactKeys = new Set([
    "source",
    "ref",
    "url",
    "artifactKind",
    "artifactFormat",
    "capturedAt",
    "seq",
    "sizeBytes",
  ]);
  if (Object.keys(input).some((key) => !allowedArtifactKeys.has(key))) return null;
  if (Object.keys(source).some((key) => key !== "embodimentId" && key !== "channelId")) return null;
  const embodimentId = boundedText(source.embodimentId, MAX_ADDRESS_CHARS);
  const channelId = boundedText(source.channelId, MAX_ADDRESS_CHARS);
  const ref = boundedText(input.ref, MAX_REF_CHARS);
  const artifactKind = boundedText(input.artifactKind, MAX_KIND_CHARS);
  const artifactFormat =
    input.artifactFormat === null ? null : boundedText(input.artifactFormat, MAX_FORMAT_CHARS);
  if (
    !embodimentId ||
    embodimentId === "*" ||
    !channelId ||
    channelId === "*" ||
    !ref ||
    !artifactKind ||
    artifactKind === "*" ||
    artifactFormat === "*" ||
    (artifactFormat === null && input.artifactFormat !== null) ||
    typeof input.url !== "string" ||
    !input.url ||
    input.url.length > MAX_URL_CHARS ||
    !isWhole(input.capturedAt, 0, Number.MAX_SAFE_INTEGER) ||
    (input.seq !== undefined && !isWhole(input.seq, 0, Number.MAX_SAFE_INTEGER)) ||
    (input.sizeBytes !== undefined && !isWhole(input.sizeBytes, 0, MAX_ARTIFACT_BYTES))
  ) {
    return null;
  }
  return {
    source: { embodimentId, channelId },
    ref,
    url: input.url,
    artifactKind,
    artifactFormat,
    capturedAt: input.capturedAt,
    ...(input.seq === undefined ? {} : { seq: input.seq as number }),
    ...(input.sizeBytes === undefined ? {} : { sizeBytes: input.sizeBytes as number }),
  };
}

function sinkAccepts(spec: SampleSinkSpecLite, artifact: SampleSinkArtifactLite): boolean {
  if (
    spec.maxArtifactBytes !== undefined &&
    (artifact.sizeBytes === undefined || artifact.sizeBytes > spec.maxArtifactBytes)
  ) {
    return false;
  }
  return spec.accepts.some(
    (accepted) =>
      accepted.artifactKind === artifact.artifactKind &&
      accepted.artifactFormat === artifact.artifactFormat,
  );
}

export type SampleSinkExecutor = (
  sinkId: string,
  artifact: Readonly<SampleSinkArtifactLite>,
) => SampleSinkReceiptLite | Promise<SampleSinkReceiptLite>;

function refusal(
  requestId: string,
  embodimentId: string,
  sinkId: string,
  detail: string,
): Extract<HostOutbound, { type: "sample_result" }> {
  return {
    type: "sample_result",
    requestId,
    embodimentId,
    sinkId,
    result: { ok: false, code: "refused", detail: detail.slice(0, MAX_DETAIL_CHARS) },
  };
}

function normalizeReceipt(value: unknown): SampleSinkReceiptLite | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (input.ok === true && Object.keys(input).every((key) => key === "ok")) return { ok: true };
  if (input.ok !== false || (input.code !== "backpressure" && input.code !== "refused"))
    return null;
  const detail =
    input.detail === undefined ? undefined : boundedText(input.detail, MAX_DETAIL_CHARS);
  const retryAfterMs =
    input.retryAfterMs === undefined
      ? undefined
      : isWhole(input.retryAfterMs, 1, 300_000)
        ? input.retryAfterMs
        : null;
  if ((input.detail !== undefined && !detail) || retryAfterMs === null) return null;
  const allowed = new Set(["ok", "code", "detail", "retryAfterMs"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) return null;
  return {
    ok: false,
    code: input.code,
    ...(detail ? { detail } : {}),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  };
}

/**
 * Validate and execute one inbound request against the producer's actual declaration. Every
 * well-addressed request returns a correlated explicit success/backpressure/refusal envelope; a
 * missing executor, thrown error, invalid artifact, or non-explicit executor result is a refusal.
 * `null` means the envelope itself lacked a bounded correlation/address tuple and cannot be answered.
 */
export async function executeSampleSinkRequest(
  raw: unknown,
  expectedEmbodimentId: string,
  declarations: readonly SampleSinkSpecLite[],
  executor?: SampleSinkExecutor,
): Promise<Extract<HostOutbound, { type: "sample_result" }> | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const requestId = boundedText(input.requestId, MAX_ADDRESS_CHARS);
  const embodimentId = boundedText(input.embodimentId, MAX_ADDRESS_CHARS);
  const sinkId = boundedText(input.sinkId, MAX_ADDRESS_CHARS);
  if (!requestId || !embodimentId || embodimentId === "*" || !sinkId || sinkId === "*") return null;
  const allowedRequestKeys = new Set(["type", "requestId", "embodimentId", "sinkId", "artifact"]);
  if (Object.keys(input).some((key) => !allowedRequestKeys.has(key))) {
    return refusal(requestId, embodimentId, sinkId, "sample request envelope is invalid");
  }
  if (input.type !== "sample" || embodimentId !== expectedEmbodimentId) {
    return refusal(requestId, embodimentId, sinkId, "sample request target is not this runtime");
  }
  const specs = normalizeSampleSinkSpecs(declarations);
  const matches = specs.filter((candidate) => candidate.sinkId === sinkId);
  if (matches.length !== 1)
    return refusal(requestId, embodimentId, sinkId, "sample sink is not uniquely declared");
  const artifact = normalizeArtifact(input.artifact);
  if (!artifact || !sinkAccepts(matches[0]!, artifact)) {
    return refusal(requestId, embodimentId, sinkId, "artifact is invalid or incompatible");
  }
  if (!executor) return refusal(requestId, embodimentId, sinkId, "sample sink has no executor");
  try {
    const result = normalizeReceipt(await executor(sinkId, artifact));
    if (!result)
      return refusal(requestId, embodimentId, sinkId, "sample sink returned no explicit receipt");
    return { type: "sample_result", requestId, embodimentId, sinkId, result };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "sample sink execution failed";
    return refusal(requestId, embodimentId, sinkId, detail);
  }
}

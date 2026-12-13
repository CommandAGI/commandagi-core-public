export type EdgeActionHandoffDismissReason = "dismissed" | "expired" | "replaced";

export interface EdgeActionDisplaySummary {
  title: string;
  subtitle?: string;
  detail?: string;
}

/**
 * A embodiment-owner approval request surfaced by an edge integration.
 *
 * Only this process receives the callbacks. Edge provider responses expose their own bounded payload
 * schemas, never this object or its executable fields.
 */
export interface EdgeActionHandoff<Payload = unknown> {
  id: string;
  integration: string;
  operation: string;
  display: EdgeActionDisplaySummary;
  payload: Payload;
  createdAt: number;
  expiresAt: number;
  approve: () => Promise<void>;
  dismiss: (reason: EdgeActionHandoffDismissReason) => void;
}

export interface EdgeActionHandoffInput<Payload> {
  id: string;
  integration: string;
  operation: string;
  display: EdgeActionDisplaySummary;
  payload: Payload;
  ttlMs: number;
  approve: () => Promise<void>;
  dismiss?: (reason: EdgeActionHandoffDismissReason) => void;
}

const listeners = new Set<(handoff: EdgeActionHandoff | null) => void>();
let pending: EdgeActionHandoff | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let approvingId: string | null = null;

/** Replaces the sole visible handoff, notifying the displaced request before publishing the new one. */
export function replacePendingEdgeActionHandoff<Payload>(
  input: EdgeActionHandoffInput<Payload>,
): EdgeActionHandoff<Payload> {
  if (
    !input.id ||
    !input.integration ||
    !input.operation ||
    !Number.isFinite(input.ttlMs) ||
    input.ttlMs <= 0
  ) {
    throw new Error("edge_action_handoff_invalid");
  }
  const now = Date.now();
  const handoff: EdgeActionHandoff<Payload> = {
    id: input.id,
    integration: input.integration,
    operation: input.operation,
    display: input.display,
    payload: input.payload,
    createdAt: now,
    expiresAt: now + input.ttlMs,
    approve: input.approve,
    dismiss: input.dismiss ?? (() => {}),
  };
  if (pending) clearPending(pending.id, "replaced");
  pending = handoff;
  expiryTimer = setTimeout(() => clearPending(handoff.id, "expired"), input.ttlMs);
  notify();
  return handoff;
}

export function getPendingEdgeActionHandoff(): EdgeActionHandoff | null {
  if (pending && pending.expiresAt <= Date.now()) clearPending(pending.id, "expired");
  return pending;
}

export function subscribePendingEdgeActionHandoff(
  listener: (handoff: EdgeActionHandoff | null) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function approvePendingEdgeActionHandoff(id: string): Promise<void> {
  const handoff = getPendingEdgeActionHandoff();
  if (!handoff || handoff.id !== id) throw new Error("edge_action_handoff_missing_or_expired");
  if (approvingId === id) throw new Error("edge_action_handoff_already_approving");
  approvingId = id;
  try {
    await handoff.approve();
    if (pending?.id === id) clearPending(id, null);
  } finally {
    if (approvingId === id) approvingId = null;
  }
}

export function dismissPendingEdgeActionHandoff(
  id: string,
  reason: EdgeActionHandoffDismissReason = "dismissed",
): boolean {
  return clearPending(id, reason);
}

function clearPending(id: string, reason: EdgeActionHandoffDismissReason | null): boolean {
  if (!pending || pending.id !== id) return false;
  const removed = pending;
  pending = null;
  if (approvingId === id) approvingId = null;
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
  if (reason) removed.dismiss(reason);
  notify();
  return true;
}

function notify() {
  for (const listener of listeners) listener(pending);
}

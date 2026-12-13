/**
 * What a case on an agreement can show of that agreement (docs/integrity.md § evidence, § execution): its stream
 * leaves and its intents. The contract files an agreement's case with a text part labelled `agreement` that holds the
 * signed evaluator (`api-worker/src/routes/services/cases.ts`); this reads it from there. Pure: no React, no I/O.
 */
import type { InputPart } from "@commandagi/primitives/contract";
import { validateIntent, executorProblem } from "@commandagi/world/intents.js";

export interface StreamLeafView {
  id: string;
  stream: string;
  at: string;
  beforeMs: number;
  afterMs: number;
  pick: string;
  kinds?: string[];
  test?: { field: string; op: string; value?: number | string | boolean };
  proposition?: string;
  require: { trust?: string[]; sealed?: boolean; complete?: boolean; anchored?: boolean; hardwareKey?: boolean; envelope?: boolean };
}

export interface IntentView {
  on: "pass" | "fail";
  intent: Record<string, unknown>;
  /** Why `validateIntent` refuses it (the contract refuses to sign such an agreement), or null. */
  problem: string | null;
}

export interface AgreementTerms {
  title: string;
  leaves: StreamLeafView[];
  intents: IntentView[];
}

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** The intents of an evaluator spec, each checked as the contract checks it before anyone signs. */
export function intentsOfSpec(spec: unknown): IntentView[] {
  const lists = isObject(spec) && isObject(spec.intents) ? spec.intents : {};
  return (["pass", "fail"] as const).flatMap((on) => {
    const raw = lists[on === "pass" ? "onPass" : "onFail"];
    return (Array.isArray(raw) ? raw : []).filter(isObject).map((intent) => {
      try {
        return { on, intent, problem: executorProblem(validateIntent(intent)) };
      } catch (e) {
        return { on, intent, problem: e instanceof Error ? e.message : String(e) };
      }
    });
  });
}

/** The stream leaves of an evaluator spec, with the schema's defaults filled in. */
export function streamLeavesOfSpec(spec: unknown): StreamLeafView[] {
  const leaves = isObject(spec) && Array.isArray(spec.leaves) ? spec.leaves : [];
  return leaves.filter((l): l is Record<string, unknown> => isObject(l) && l.kind === "stream").map((l) => ({
    id: String(l.id ?? ""),
    stream: String(l.stream ?? ""),
    at: String(l.at ?? ""),
    beforeMs: Number(l.beforeMs ?? 0),
    afterMs: Number(l.afterMs ?? 0),
    pick: String(l.pick ?? "last"),
    ...(Array.isArray(l.kinds) ? { kinds: l.kinds.map(String) } : {}),
    ...(isObject(l.test) ? { test: l.test as StreamLeafView["test"] } : {}),
    ...(typeof l.proposition === "string" ? { proposition: l.proposition } : {}),
    require: { sealed: true, complete: true, anchored: false, hardwareKey: false, envelope: false, ...(isObject(l.require) ? l.require : {}) },
  }));
}

/** The agreement a case was filed on, from its `agreement` part; null when the case carries none. */
export function agreementOfParts(parts: readonly InputPart[]): AgreementTerms | null {
  for (const p of parts) {
    if (p.type !== "text" || p.label !== "agreement") continue;
    try {
      const doc = JSON.parse(p.text) as { title?: unknown; evaluatorSpec?: unknown };
      return { title: typeof doc.title === "string" ? doc.title : "", leaves: streamLeavesOfSpec(doc.evaluatorSpec), intents: intentsOfSpec(doc.evaluatorSpec) };
    } catch {
      return null;
    }
  }
  return null;
}

/** A text part the contract kept for a stream window (`stream <address>`, data/integrity.ts resolveStreamParts). */
export const streamFactsOf = (p: InputPart): string | null => (p.type === "text" && p.label?.startsWith("stream ") ? p.label.slice("stream ".length) : null);

const CLUSTERS = new Set(["devnet", "testnet", "mainnet-beta"]);

/** A transaction on the Solana explorer, only when the cluster it was sent on is known. */
export function explorerTx(signature: string | null | undefined, cluster: string | null | undefined): string | null {
  if (!signature || !cluster || !CLUSTERS.has(cluster)) return null;
  const sig = encodeURIComponent(signature);
  return cluster === "mainnet-beta" ? `https://explorer.solana.com/tx/${sig}` : `https://explorer.solana.com/tx/${sig}?cluster=${cluster}`;
}

/** The fields of an intent that say what it does, in a fixed order (the rest — kind, nonce, window — shown apart). */
export function intentFields(i: Record<string, unknown>): Array<[string, string]> {
  const order = [...(i.kind === "command" ? ["unit", "channel", "verb", "program", "file", "record"] : i.kind === "write" ? ["file", "sha256", "size"] : ["run", "text"]), "executor"];
  return order.filter((k) => i[k] !== undefined).map((k) => [k, typeof i[k] === "string" ? (i[k] as string) : JSON.stringify(i[k])]);
}

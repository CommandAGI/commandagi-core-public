/**
 * Contract state: kernel hash, law, engine, and the history that lets a case be judged under the law in force at the
 * time of the act (k6). The state moves only by applying an adopted RFC (k4). Pure.
 */
import { contractHash } from "./hash";
import { kernelHash } from "./kernel";
import { applyLawChanges, lawViolations, type Law } from "./law";
import { engineHash, engineViolations, type Engine } from "./engine";
import { STATUS_QUO, type Rfc, type RfcDecision } from "./rfc";

export interface ContractState {
  kernelHash: string;
  /** Increments with every adopted RFC. */
  version: number;
  law: Law;
  engine: Engine;
  engineHash: string;
  /** Every law the contract has had, with the instant it took effect (ascending). */
  lawHistory: Array<{ effectiveAt: number; version: number; law: Law }>;
  /** Every engine, by hash, with the instant it took effect (ascending). */
  engineHistory: Array<{ effectiveAt: number; hash: string; name: string }>;
  /** The RFC that produced this version (null at genesis). */
  lastRfc: string | null;
}

export async function genesisState(law: Law, engine: Engine, now: number): Promise<ContractState> {
  const lv = lawViolations(law);
  const ev = engineViolations(engine, law.evidenceModalities);
  if (lv.length || ev.length) throw new Error(`genesis violates the kernel: ${[...lv, ...ev].map((v) => v.code).join(", ")}`);
  const eh = await engineHash(engine);
  return {
    kernelHash: await kernelHash(),
    version: 0,
    law,
    engine,
    engineHash: eh,
    lawHistory: [{ effectiveAt: now, version: law.version, law }],
    engineHistory: [{ effectiveAt: now, hash: eh, name: engine.name }],
    lastRfc: null,
  };
}

/** The law in force at an instant. Before genesis: the genesis law (acts before the contract existed have no duties beyond it). */
export function lawAt(state: ContractState, at: number): Law {
  let found = state.lawHistory[0]!.law;
  for (const h of state.lawHistory) if (h.effectiveAt <= at) found = h.law;
  return found;
}

export type AdoptionRefusal = { code: string; detail: string };

/**
 * Apply an adopted RFC. The options were checked when the RFC opened; they are checked again against the state now,
 * because another RFC may have changed the law in between. A change that no longer applies cleanly is not adopted.
 */
export async function applyAdoption(state: ContractState, rfc: Rfc, decision: RfcDecision, now: number): Promise<{ state: ContractState } | { refused: AdoptionRefusal[] }> {
  if (decision.rfcId !== rfc.id) return { refused: [{ code: "adopt.mismatch", detail: "decision is for another RFC" }] };
  if (!decision.adopted || decision.adopted === STATUS_QUO) return { refused: [{ code: "adopt.nothing", detail: "nothing was adopted" }] };
  if (rfc.baseStateHash !== (await stateHash(state)))
    return { refused: [{ code: "adopt.superseded", detail: "the contract changed after this RFC opened; its voice was given on a contract that no longer exists" }] };
  const option = rfc.options.find((o) => o.id === decision.adopted);
  if (!option) return { refused: [{ code: "adopt.unknown_option", detail: decision.adopted }] };
  if (option.target === "law") {
    let law: Law;
    try {
      law = applyLawChanges(state.law, option.changes);
    } catch (e) {
      return { refused: [{ code: "adopt.stale", detail: e instanceof Error ? e.message : String(e) }] };
    }
    const v = [...lawViolations(law), ...engineViolations(state.engine, law.evidenceModalities)];
    if (v.length) return { refused: v };
    return {
      state: { ...state, version: state.version + 1, law, lawHistory: [...state.lawHistory, { effectiveAt: now, version: law.version, law }], lastRfc: rfc.id },
    };
  }
  if (option.target === "engine") {
    const v = engineViolations(option.engine, state.law.evidenceModalities);
    if (v.length) return { refused: v };
    const hash = await engineHash(option.engine);
    return {
      state: { ...state, version: state.version + 1, engine: option.engine, engineHash: hash, engineHistory: [...state.engineHistory, { effectiveAt: now, hash, name: option.engine.name }], lastRfc: rfc.id },
    };
  }
  return { refused: [{ code: "adopt.nothing", detail: "the status quo changes nothing" }] };
}

/** The decision record's hash: what an on-chain adoption binds (`decision_hash`), recomputable from the public record. */
export function decisionHash(decision: RfcDecision): Promise<string> {
  return contractHash("rfc-decision", decision);
}

/** A digest of the state now (kernel, version, law, engine) — what an on-chain registry records. */
export function stateHash(state: ContractState): Promise<string> {
  return contractHash("state", { kernel: state.kernelHash, version: state.version, law: state.law, engine: state.engineHash });
}

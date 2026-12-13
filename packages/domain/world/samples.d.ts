/** Types for samples.js (a stream's samples as evidence, docs/integrity.md § evidence). */
import type { TrustStore, IdentityFacts } from './certs.js';
import type { AnchorProof, AnchorFacts, BeaconProof } from './anchors.js';
export interface Selector { from: string; to: string; pick?: 'last' | 'first' | 'all'; kinds?: string[]; limit?: number }
export interface SampleProof { line: string; sealed: boolean; seal?: number; index?: number; size?: number; path?: string[] }
export interface RunStatement { text: string; alg: string; key: string; spki: string; sig: string }
export interface Bundle { stream: string; selector: Selector; span: SampleProof[]; picks: number[]; seals: string[]; keys: Record<string, { chain?: string[]; spki?: string }>; anchors?: Record<string, AnchorProof>; beacons?: Record<string, BeaconProof>; unsealed?: boolean; run?: RunStatement }
export interface SampleFacts {
  stream: string; reality: 'physical' | 'simulation' | null; realityBy: { key: string; by: 'device' | 'recorder' } | null; window: { from: string; to: string }; pick: string;
  samples: Array<{ seq: number; t: string; sealed: boolean; record: Record<string, unknown> }>;
  complete: boolean; completeness: string; sealed: boolean; unsealed: boolean;
  signer: ({ key: string } & IdentityFacts) | null; signers: Array<{ key: string } & IdentityFacts>; clock: string | null; status: Record<string, unknown> | null;
  notBefore: { chain?: string; slot?: number; time: string | null; checked?: boolean; via?: { seq: number }; unproven?: boolean } | null;
  notAfter: (AnchorFacts & { seal: number }) | { checked: false; seal: number } | null;
  problems: string[];
}
export declare const PICKS: string[];
export declare const MAX_SAMPLES: number;
export declare function validateSelector(s: unknown): Selector;
export declare function windowAt(at: string, o: { beforeMs?: number; afterMs?: number }, moments?: Record<string, number>): { from: string; to: string };
export declare function proveSamples(text: string, selector: Selector, o?: { stream?: string; anchors?: Record<string, AnchorProof>; beacons?: Record<string, BeaconProof>; run?: string | null; signer?: { alg: string; key: string; spki: Uint8Array; sign: (bytes: Uint8Array) => Promise<Uint8Array>; chain?: string[] } | null }): Promise<Bundle>;
export declare function verifySamples(bundle: Bundle, o?: { trust?: TrustStore | null; block?: ((chain: string, slot: number) => Promise<{ hash: string; time: string } | null>) | null; anchor?: ((proof: AnchorProof, sealHash: string) => Promise<AnchorFacts | null>) | null; at?: number | null }): Promise<SampleFacts>;
export declare function samplesText(f: SampleFacts): string;

/** Types for frame-requests.js (a frame on demand, docs/integrity.md). */
import type { AnchorProof } from "./anchors.js";
export declare const FRAME_VERB: 'frame';
export declare const FRAME_GRANT_VERB: 'open';
export declare const FRAME_TIMEOUT_MS: number;
export interface FrameChannel { id: string; dir: 'in'; medium: 'records'; format: 'frame-requests' }
export declare const requestChannelOf: (channel: { id: string }) => FrameChannel;
export declare const takesFrameRequest: (channel: { medium?: string; seals?: string } | null | undefined) => boolean;
export interface FrameRequestMessage { type: 'frame_request'; channelId: string; requestId: string; expedite: boolean }
export declare function frameRequestMessage(o: { channelId: string; requestId: string; expedite?: boolean }): FrameRequestMessage;
export type FrameSealed = { requestId: string; channelId: string; seq: number; hash: string } | { requestId: string; channelId: string; refused: string };
export declare function parseFrameSealed(m: unknown): FrameSealed | null;
export declare const requestRecord: (o: { t: string; requestId: string; channel: string; expedite?: boolean; by: string }) => Record<string, unknown>;
export declare function outcomeRecord(o: { t: string; requestId: string; outcome: 'sealed' | 'captured' | 'refused' | 'unknown'; seal?: { seq: number; hash: string } | null; reason?: string | null; anchor?: Record<string, unknown> | null }): Record<string, unknown>;
export declare function sealKept(lines: string[], seq: number, hash: string): Promise<boolean>;
export interface FrameAnchor { checkpoint: { seq: number; status: string; tx?: string } | null; proofs?: Record<string, AnchorProof> }
export type FrameExpediteOutcome = { anchored: FrameAnchor['checkpoint']; refused?: undefined; limit?: undefined } | { anchored?: undefined; refused: string; limit?: string };
export interface FrameResult { requestId: string; outcome: 'sealed' | 'captured' | 'refused' | 'unknown'; seal?: { seq: number; hash: string }; captured?: string; reason?: string; expedite?: FrameExpediteOutcome; checkpoint?: FrameAnchor['checkpoint']; proof?: AnchorProof | null }
export declare function askFrame(o: {
    log: { append(record: Record<string, unknown>): unknown; flush(): Promise<unknown> };
    ask(request: { requestId: string; expedite: boolean }): Promise<unknown>;
    kept(seq: number, hash: string): Promise<boolean>;
    anchor?: ((hash: string) => Promise<FrameAnchor | { refused: string; limit?: string }>) | null;
    channel: string; by: string; expedite?: boolean; timeoutMs?: number;
}): Promise<FrameResult>;

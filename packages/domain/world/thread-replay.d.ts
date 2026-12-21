/**
 * Types for pure thread context replay (`inject-replay`) packets
 * (`core/packages/domain/world/thread-replay.js`).
 */

export type ReplayRole = 'user' | 'assistant' | 'system';
export type ReplayInputRole = ReplayRole | 'agent';

export declare const REPLAY_KIND: 'thread_context_replay';
export declare const REPLAY_ROLES: readonly ['user', 'assistant', 'system'];
export declare const MAX_REPLAY_MESSAGES: 100;
export declare const MAX_MESSAGE_CHARS: 16000;
export declare const MAX_TOTAL_REPLAY_BYTES: 256000;

export interface ReplayMessageInput {
    id?: string | null;
    role: ReplayInputRole;
    text: string;
    ts?: number | string | Date | null;
}

export interface BuildReplayPacketInput {
    sourceThreadId: string;
    targetThreadId: string;
    messages: readonly ReplayMessageInput[];
    operator?: string | null;
    note?: string | null;
    now?: number | string | Date | null;
}

export interface ReplayedMessage {
    index: number;
    role: ReplayRole;
    text: string;
    originMessageId: string | null;
    originTs: string | null;
    replayedFrom: string;
}

export interface ThreadReplayPacket {
    kind: 'thread_context_replay';
    replayId: string;
    sourceThreadId: string;
    targetThreadId: string;
    operator: string | null;
    note: string | null;
    createdAt: string;
    count: number;
    messages: ReplayedMessage[];
}

export interface ReplayValidationError {
    code: string;
    path: string;
    message: string;
}

export interface ReplayValidationResult {
    ok: boolean;
    valid: boolean;
    errors: ReplayValidationError[];
}

export declare function buildReplayPacket(input: BuildReplayPacketInput): ThreadReplayPacket;
export declare function validateReplayPacket(packet: unknown): ReplayValidationResult;
export declare function renderReplayMarkdown(packet: ThreadReplayPacket): string;

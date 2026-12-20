export type CallPlatform =
    | 'pstn'
    | 'webrtc'
    | 'meet'
    | 'zoom'
    | 'teams'
    | 'whatsapp'
    | 'discord'
    | 'facetime';

export const CALL_PLATFORMS: readonly [
    'pstn',
    'webrtc',
    'meet',
    'zoom',
    'teams',
    'whatsapp',
    'discord',
    'facetime',
];

export interface CallSessionInput {
    target: string;
    destination: string;
    platform?: string | null;
    brief?: string | null;
    audioDevice?: string | null;
    videoDevice?: string | null;
    record?: boolean | null;
    maxSeconds?: number | null;
    runId?: string | null;
    threadId?: string | null;
}

export interface CallSession {
    target: string;
    destination: string;
    platform: CallPlatform;
    record: boolean;
    brief?: string;
    audioDevice?: string;
    videoDevice?: string;
    maxSeconds?: number;
    runId?: string;
    threadId?: string;
}

export interface CallTranscriptInput {
    sessionId: string;
    speaker: string;
    text: string;
    at: number | string;
    confidence?: number;
}

export interface CallTranscriptRecord {
    kind: 'call.transcript';
    sessionId: string;
    speaker: string;
    text: string;
    at: number | string;
    confidence?: number;
}

export function detectCallPlatform(destination: string): CallPlatform | null;
export function validateCallSession(spec: CallSessionInput): CallSession;
export function buildCallJoinPrompt(session: CallSessionInput): string;
export function callTranscriptRecord(input?: CallTranscriptInput): CallTranscriptRecord;

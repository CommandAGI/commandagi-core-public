/** The VPN relay's rules (docs/vpn.md § NAT traversal). */
export declare const RELAY_MAX_DATAGRAM: number;
export declare const RELAY_MAX_BYTES_PER_MINUTE: number;
export declare const RELAY_MAX_SESSIONS: number;
export declare const RELAY_LEASE_MS: number;
export declare const RELAY_REFRESH_MS: number;
export declare const relayRefreshFrame: (ticket: string) => string;
export declare function relayRefreshTicket(text: unknown): string | null;
export declare class RelayLease {
    constructor(opts: { now?: number; ticketExp: number; leaseMs?: number });
    leaseMs: number;
    deadline: number;
    extend(opts: { now?: number; ticketExp: number }): number;
    over(now?: number): boolean;
}

export declare function relayFrame(to: string, bytes: Uint8Array): string;
export declare function relayReply(from: string, bytes: Uint8Array): string;
export type RelayDatagram =
    | { ok: true; to?: string; from?: string; key: string; bytes: Uint8Array }
    | { ok: false; reason: string };
export declare function relayDatagram(text: unknown, opts?: { maxDatagram?: number }): RelayDatagram;

export interface RelaySession {
    key: string;
    account: string;
    send: (text: string) => void;
    close: (reason?: string) => void;
}

export declare class RelayHub {
    constructor(opts?: { maxSessions?: number; maxBytesPerMinute?: number; now?: () => number });
    join(input: { key: string; account: string; send: (text: string) => void; close?: (reason: string) => void }): RelaySession | null;
    leave(session: RelaySession | null | undefined): void;
    deliver(session: RelaySession, text: unknown): { ok: boolean; delivered?: boolean; reason?: string };
    readonly keys: string[];
    readonly size: number;
}

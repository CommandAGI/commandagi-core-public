/** The VPN overlay's rules (docs/vpn.md). */
export type NodeKind = 'host' | 'vm' | 'exit' | 'thread';
export type Operator = 'commandagi' | 'account';
export interface VpnNode {
    id: string; account: string; name: string; kind: NodeKind;
    /** `null` until the node claims a key made on itself (docs/vpn.md § credentials of an exit). */
    publicKey: string | null;
    address: string;
    os?: string; endpoints?: string[]; listenPort?: number; offersExit?: boolean; operator?: Operator;
    country?: string | null; continent?: string | null; load?: number; lastSeen?: number | null; revokedAt?: number | null;
}
export interface ExitGrant { id: string; account: string; principal: string; exits: string[]; bytesPerDay: number | null; expiresAt: number | null; revokedAt?: number | null }
export interface Acl { peering: Array<{ src: string; dst: string }> }
export interface NetmapPeer { id: string; name: string; publicKey: string; allowedIps: string[]; endpoints: string[]; persistentKeepalive: number; allowIn?: boolean; allowOut?: boolean }
export interface NetmapExit { id: string; name: string; publicKey: string; endpoint: string | null; allowedIps: string[]; persistentKeepalive: number; dns: string; failClosed: boolean; allowLan: boolean; operator?: Operator }
export interface Netmap { self: { id: string; name: string; address: string; listenPort: number }; peers: NetmapPeer[]; exit: NetmapExit | null }
/** An argv; an object element is a file's content that the runner writes to a 0600 file and passes as its path. */
export type Command = Array<string | { file: string }>;

export declare const OVERLAY_CIDR: string;
export declare const NODE_KINDS: NodeKind[];
export declare const OPERATORS: Operator[];
export declare const EXIT_SETTING: RegExp;
export declare const WG_PORT: number;
export declare const PROXY_PORT: number;
export declare const BLOCK_BYTES: number;
export declare const MB_BYTES: number;
export declare const TOKEN_TTL_MS: number;
export declare const RELAY_TOKEN_TTL_MS: number;
export declare const ABUSE_DROPS_PER_HOUR: number;
export declare const KEEPALIVE_S: number;
export declare const EXIT_DNS: string;
export declare const EXIT_ONLINE_MS: number;
export declare const DEFAULT_ACL: Acl;
export declare const PRIVATE_V4: string[];
export declare const MAIL_PORTS: number[];

export declare function ipv4ToInt(ip: string): number | null;
export declare function intToIpv4(n: number): string;
export declare function inCidr(ip: string, cidr: string): boolean;
export declare function overlayAddress(n: number): string;
export declare function isPublicKey(k: unknown): k is string;
export declare function isEndpoint(e: unknown): e is string;
export declare function nodeInput(body: unknown): { name: string; kind: NodeKind; publicKey: string | null; os: string; endpoints: string[]; listenPort: number };
export declare function aclInput(body: unknown): Acl;
export declare function reaches(acl: Acl | null | undefined, from: VpnNode, to: VpnNode): boolean;
export declare function peers(acl: Acl | null | undefined, a: VpnNode, b: VpnNode): boolean;
export declare function mayUseExit(input: { exit: VpnNode | null | undefined; account: string; principal: string; grants?: ExitGrant[]; usedToday?: number; now?: number }): { ok: boolean; reason?: string; paid?: boolean; grant?: string };
export declare function chooseExit(exits: VpnNode[], opts?: { account?: string; country?: string | null; continent?: string | null; rtts?: Record<string, number>; now?: number; onlineWithinMs?: number }): VpnNode | null;
export declare function exitMatches(exit: { id?: string; name?: string; country?: string | null } | null | undefined, selector: string): boolean;
export declare function netmap(input: { node: VpnNode; nodes: VpnNode[]; acl: Acl | null; exit?: VpnNode | null; failClosed?: boolean; allowLan?: boolean }): Netmap;
export declare function exitNetmap(input: { exit: VpnNode; users: VpnNode[] }): Netmap;
export declare function relayPeers(map: Netmap, opts?: { handshakes?: Record<string, number>; since?: number }): string[];
export declare function wgSet(iface: string, map: Netmap, opts?: { privateKeyPath?: string; current?: string[]; endpointOverride?: Record<string, string> | null }): string[];
export declare function routeDrops(map: Netmap, routed?: string[]): string[];
export declare function hostWidePlan(input: { iface?: string; map: Netmap; privateKeyPath: string; serviceCgroup?: string; lanCidrs?: string[] }): Command[];
export declare function peerNft(input: { iface?: string; peers: NetmapPeer[] }): string | null;
export declare function hostNft(input: { iface: string; mark: string; serviceCgroup: string; exit: NetmapExit; lanCidrs: string[] }): string;
export declare function wgQuickConfig(map: Netmap, privateKey: string): string;
export declare function platformPlan(os: string, confPath: string, iface?: string): string[][] | null;
export declare function platformDown(os: string, confPath: string, iface?: string): string[][];
export declare function parseBlocklist(text: string): string[];
export declare function blocked(ip: string, cidrs: string[]): boolean;
export declare function exitNft(input: { wg?: string; wan: string; overlay?: string; blocklist?: string[]; blockMail?: boolean }): string;
export declare function abusers(dropsByPeer: Record<string, number>, threshold?: number): string[];
export declare function blockLeft(block: { bytes: number } | null | undefined, used: number): number;
export declare function signEgressToken(privateKey: CryptoKey, input: { account: string; principal: string; exit: string; dest: string; now?: number; ttlMs?: number; nonce?: string }): Promise<string>;
export declare function verifyEgressToken(publicKey: CryptoKey, token: string, check: { exit: string; dest: string; now?: number }): Promise<{ ok: true; payload: { account: string; principal: string; exit: string; dest: string; exp: number; nonce: string } } | { ok: false; reason: string }>;
export declare function signRelayTicket(secret: string, input: { account: string; node: string; key: string; now?: number; ttlMs?: number; nonce?: string }): Promise<string>;
export declare function verifyRelayTicket(secret: string, ticket: unknown, check?: { now?: number }): Promise<{ ok: true; payload: { kind: string; account: string; node: string; key: string; exp: number; nonce?: string } } | { ok: false; reason: string }>;
export declare function importSigningKey(pkcs8B64: string): Promise<CryptoKey>;
export declare function importVerifyKey(rawB64: string): Promise<CryptoKey>;

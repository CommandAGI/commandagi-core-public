export const ADDRESS_TYPES: readonly string[];
export function ownershipName(hostname: string): string;
export interface DnsRecord { id?: string; type: string; name: string; content: string; ttl?: number; proxied?: boolean; priority?: number; readOnly?: boolean }
export function zoneOf<Z extends { name: string }>(hostname: string, zones: Z[]): Z | null;
export function splitHost(hostname: string, zoneName: string): { domain: string; host: string };
export type DnsChange =
    | { op: 'delete'; before: DnsRecord }
    | { op: 'create'; after: DnsRecord }
    | { op: 'update'; before: DnsRecord; after: DnsRecord };
export function planDnsChanges(input: {
    hostname: string;
    target: string;
    ownership: { name: string; value: string } | null;
    existing: DnsRecord[];
}): DnsChange[];
/** A TXT record's value as one string: its quoted character-strings joined. */
export function txtValue(content: string): string;
export function undoChanges(changes: DnsChange[]): DnsChange[];
export const CLOUDFLARE_TOKEN_PERMISSIONS: readonly { key: string; type: string }[];
export const CLOUDFLARE_TOKEN_NAME: string;
export function cloudflareTokenUrl(name?: string): string;
export const CONNECT_PAGE: string;
export interface Step { id: string; text: string; link?: string }
export function cloudflareSteps(input?: { target?: string; inApp?: boolean }): Step[];
export function zoneAccounts(zones: { name: string; account?: { id: string; name?: string } }[]): { id: string; name: string; zones: string[] }[];
export function listedPicks(zones: { name: string; canEdit: boolean }[], listed: string[]): { boxes: string[]; others: string[] };
export function stepsMarkdown(steps?: Step[]): string;
export function stepsText(steps?: Step[]): string;
export const DOMAIN_CONNECT: {
    readonly providerId: string;
    readonly providerName: string;
    readonly serviceId: string;
    readonly apexServiceId: string;
    readonly mailServiceId: string;
    readonly mailInbound: string;
    readonly mailReturnPath: string;
    readonly mailReturnPathTarget: string;
    readonly keyHost: string;
    readonly pubKeyDomain: string;
    readonly redirectDomains: readonly string[];
};
export function domainConnectTemplates(input?: { target?: string }): Record<string, unknown>[];
export function dkimVars(domain: string, dkimHost: string, dkimValue: string): { dkimselector: string; dkimkey: string };
export const CLOUDFLARE_DC_PROVIDER: string;
export function serviceIdFor(host: string, providerId?: string): string;
export function returnWithState(redirectUri: string, state: string): string;
export function domainConnectHost(txts: string[] | null | undefined): string | null;
export function applyQuery(input: { domain: string; host: string; vars: Record<string, string>; redirectUri?: string; state?: string }): string;
export function returnAllowed(uri: string): boolean;
export function applyUrl(input: { urlSyncUX: string; serviceId: string; query: string; sig?: string; key?: string }): string;
export function publicKeyRecords(spkiBase64: string, size?: number): string[];
export function publicKeyFromRecords(txts: string[]): string;
export type SetupPath = 'one-click' | 'cloudflare' | 'manual';
export function setupPath(input: {
    domainConnect?: { urlSyncUX?: string | null; templateSupported?: boolean } | null;
    cloudflareZone?: { canEdit: boolean } | null;
}): SetupPath;

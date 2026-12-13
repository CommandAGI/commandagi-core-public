/** An agent's capabilities (docs/capabilities.md): types for capabilities.js. */
export type CategoryId = 'sales' | 'research' | 'finance' | 'engineering' | 'science' | 'design' | 'operations' | 'security' | 'legal' | 'personal' | 'data' | 'media' | 'communication';
export type HostId = 'desktop' | 'this-computer' | 'phone' | 'chrome';
export type CapabilityStateId = 'equipped' | 'connected' | 'available' | 'needs-connection' | 'needs-desktop' | 'needs-phone' | 'needs-chrome';
export declare const CATEGORIES: Readonly<Record<CategoryId, { label: string; covers: string }>>;
export declare const CATEGORY_IDS: readonly CategoryId[];
export declare const HOSTS: Readonly<Record<HostId, { label: string; state: CapabilityStateId }>>;
export declare const HOST_IDS: readonly HostId[];
export declare const STATES: readonly CapabilityStateId[];
export declare function hostKind(requires: HostId): 'desktop' | 'phone' | 'chrome';
export interface DeviceCapability { id: string; label: string; category: CategoryId; requires: HostId; reach: { channel?: string; files?: boolean; code?: boolean; here?: boolean }; grant: string; about: string }
export declare const DEVICE_CAPABILITIES: readonly DeviceCapability[];
export interface HostStore { store: string; url: string | null; status: string }
export declare const HOST_APPS: Readonly<{ desktop: { download: string }; phone: { ios: HostStore; android: HostStore }; chrome: HostStore }>;
export type NextStep = { step: 'phone-app'; stores: HostStore[] } | { step: 'desktop-app'; href: string } | { step: 'chrome-extension'; store: HostStore } | { step: 'this-computer' } | { step: 'connect'; integration: string };
export declare function nextStep(missing?: readonly { kind: 'host' | 'integration'; id: string }[], opts?: { platform?: string | null }): NextStep | null;
export interface HeldGrant { principal: string; from?: string; world?: string; units?: string[]; channels?: string[]; folder?: string; files?: unknown; code?: unknown; revokedAt?: number | null; inForce?: boolean; expiresAt?: number | null; expires?: string }
export declare function grantsReach(grants?: readonly HeldGrant[], opts?: { principal: string; hosts?: readonly { kind: 'desktop' | 'phone' | 'chrome'; hostId?: string; unit?: { world: string; uid: string } | null }[]; now?: number }): Map<string, HeldGrant>;
export declare function equipPath(path: string | null | undefined, ref: string): string | null;
export declare function splitFront(text: string): { front: Record<string, string | string[]>; body: string };
export interface ReadSkill {
  name: string; description: string; tags: string[]; autoApply: boolean;
  category: CategoryId | null; requires: string[]; suggests: string[]; equips: string[];
  body: string; errors: string[];
}
export declare function readSkill(text: string, opts?: { integrations?: ReadonlySet<string> | readonly string[] }): ReadSkill;
export declare function equippedSkills(skills: readonly string[] | undefined, library?: ReadonlyMap<string, readonly string[]>): Map<string, string | null>;
export interface Capability { kind: 'skill' | 'integration' | 'device'; id: string; requires?: string | readonly string[]; suggests?: readonly string[] }
export interface CapabilityAgent { id: string; account: string; orgs?: readonly string[]; skills?: readonly string[]; grants?: readonly string[] }
export interface CapabilityConnection { integration: string; owner: { type: 'user' | 'org' | 'agent'; id: string }; status: string }
type HostUnit = { hostId?: string; unit?: { world: string; uid: string } | null };
export type CapabilityHost = ({ kind: 'desktop'; signedIn: boolean; here?: boolean } & HostUnit) | ({ kind: 'phone' | 'chrome'; paired: boolean } & HostUnit);
export interface CapabilityStateResult {
  state: CapabilityStateId; reason: string;
  missing: { kind: 'host' | 'integration'; id: string }[];
  suggested: string[]; equipped?: boolean; via?: string;
}
export declare function capabilityState(capability: Capability, ctx: { agent: CapabilityAgent; connections?: readonly CapabilityConnection[]; hosts?: readonly CapabilityHost[]; library?: ReadonlyMap<string, readonly string[]> }): CapabilityStateResult;

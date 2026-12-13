/** Types for certs.js (certificates and trust, docs/integrity.md). */
export interface Certificate { der: Uint8Array; tbs: Uint8Array; serial: string; subject: Record<string, string>; subjectDer: Uint8Array; issuer: Record<string, string>; issuerDer: Uint8Array; notBefore: number; notAfter: number; spki: Uint8Array; keyAlg: string; ca: boolean; extensions: Record<string, { critical: boolean; value: Uint8Array }> }
export interface TrustStore { sets: Map<string, Certificate[]>; revoked: Map<string, Set<string>> }
export interface IdentityFacts { trusted: boolean; set?: string; anchor?: string; subject?: Record<string, string>; serial?: string; notAfter?: string; device?: Record<string, string>; android?: Record<string, unknown>; bare?: boolean; problems?: string[] }
export declare const OID: Record<string, string>;
export declare function parseCertificate(bytes: Uint8Array): Certificate;
export declare function certificates(src: string | Array<string | Uint8Array>): Certificate[];
export declare function trustStore(sets: Record<string, string | Certificate[]>, revoked?: Record<string, string[]>): TrustStore;
export declare function verifyChain(chain: Certificate[], anchors: Certificate[], o?: { at?: number; revoked?: Set<string> }): Promise<{ ok: boolean; anchor: Certificate | null; path: Certificate[]; problems: string[] }>;
export declare function verifyIdentity(chain: Certificate[], store: TrustStore, o?: { at?: number }): Promise<{ ok: boolean; set: string | null; anchor: Certificate | null; path: Certificate[]; problems: string[] }>;
export declare function identityFacts(result: unknown): IdentityFacts;
export declare function parseSpki(spki: Uint8Array): { alg: string; curve: string | null; key: Uint8Array };
export declare function deviceProfile(cert: Certificate): Record<string, string> | null;
export declare function androidAttestation(cert: Certificate): Record<string, unknown> | null;
export declare function issueCertificate(o: { subject: Record<string, string>; subjectSpki: Uint8Array; issuer: { name: Record<string, string>; key: CryptoKey; alg: 'P-256' | 'P-384' | 'Ed25519'; spki?: Uint8Array }; serial: Uint8Array; notBefore: number; notAfter: number; ca?: boolean; pathLen?: number; profile?: Record<string, string> }): Promise<Uint8Array>;

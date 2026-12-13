/** Evidence-bearing file profiles; runtime validation is researchProfileProblems. */
export type ProfileKind = 'person' | 'company' | 'community';
export type ClaimState = 'unknown' | 'user-provided' | 'provider-reported' | 'self-reported' | 'verified' | 'disputed';
export type ProfileSection = 'identity' | 'affiliations' | 'theses' | 'interests' | 'investments' | 'psychometrics' | 'contacts' | 'relationships' | 'observations';
export interface ProfileOrigin {
    source_ref: string; source_kind: string; recorded_by: string; recorded_at: string;
    [key: string]: unknown;
}
export interface ClaimSource { kind: string; ref: string; [key: string]: unknown }
export interface ResearchClaim<T = unknown> {
    key: string; value: T; status: ClaimState; source: ClaimSource; observed_at: string;
    valid_from: string | null; valid_to: string | null; confidence: number | null;
    visibility: 'internal' | 'public'; publishable: boolean;
    [key: string]: unknown;
}
export type ResearchProfile = {
    kind: ProfileKind; name: string; record: string | null; origin: ProfileOrigin | null; provenance: ProfileOrigin[];
    collections: string[];
    tracking: { state: string; last_checked_at: string | null; next_review_at: string | null; gaps: string[] };
} & Record<ProfileSection, ResearchClaim[]>;
export declare const PROFILE_KINDS: ProfileKind[];
export declare const CLAIM_STATES: ClaimState[];
export declare const PROFILE_SECTIONS: ProfileSection[];
export declare function researchProfile(kind: ProfileKind, name: string, origin?: ProfileOrigin | null): ResearchProfile;
export declare function researchClaim<T>(key: string, value: T, options: {
    source: ClaimSource; observed_at: string; status?: ClaimState; valid_from?: string | null; valid_to?: string | null;
    confidence?: number | null; visibility?: 'internal' | 'public'; publishable?: boolean;
    [key: string]: unknown;
}): ResearchClaim<T>;
export declare function researchProfileProblems(profile: unknown): string[];
export declare function publicResearchProfile(profile: ResearchProfile): ResearchProfile | null;
export declare const RESEARCH_PROFILE_SCHEMA: Record<string, unknown> & { required: string[] };

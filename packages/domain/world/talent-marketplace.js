/**
 * TALENT MARKETPLACE & COMPANY HIRING BRIDGE.
 *
 * LinkedIn-style external contractor / talent self-promotion profiles layered directly onto
 * CommandAGI's existing service marketplace (`kind: 'agent_hire'`, `service_kind`, `metadata.talentProfile`)
 * and bridged cleanly into a company's plain files (`people/<DisplayName>.vcf` and
 * `people/<DisplayName>.engagement.json`, format `commandagi-engagement`).
 *
 * Privacy: public talent profiles and company people files NEVER hold SSNs, TINs, IBANs,
 * bank account or routing numbers, card numbers, identity document numbers, or dates of birth.
 * Both key-level and inline-text checks refuse them before anything is listed or written.
 *
 * Pure: no DOM, no storage, no network.
 */
import {
    ENGAGEMENT_FORMAT,
    ENGAGEMENT_EXT,
    PAY_PER,
    validDate,
    fileStem,
    validateEngagement,
} from './company.js';
import { privacyProblems } from './company-people.js';

export const TALENT_PROFILE_FORMAT = 'commandagi-talent-profile';
export const TALENT_PROFILE_EXT = '.talent.json';

export const PROVIDER_TYPES = Object.freeze(['human', 'agent', 'hybrid']);
export const AVAILABILITY_STATUSES = Object.freeze(['available', 'limited', 'booked', 'unavailable']);
export const BILLING_UNITS = Object.freeze(['hour', 'day', 'project', 'retainer']);
export const PORTFOLIO_KINDS = Object.freeze(['design', 'code', 'hardware', 'operations', 'writing', 'other']);
export const TALENT_SORT_MODES = Object.freeze(['relevance', 'rate-asc', 'rate-desc', 'verified']);
export const TALENT_SERVICE_KINDS = Object.freeze([
    'logistics', 'fulfillment', 'procurement', 'research', 'automation', 'creative',
    'communications', 'business', 'compliance', 'finance', 'accounting', 'legal',
    'workforce', 'engineering', 'manufacturing', 'robotics', 'compute', 'infrastructure',
    'intelligence', 'identity', 'knowledge', 'operations', 'product', 'capture', 'other',
]);

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const nonNegInt = n => typeof n === 'number' && Number.isInteger(n) && n >= 0;
const HANDLE_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const CURRENCY_RE = /^[A-Za-z]{3}$/;
const JURISDICTION_RE = /^(XX|[A-Z]{2}(-[A-Z0-9]{1,3}(-[0-9A-Z]{2,6})?)?(-[a-z0-9][a-z0-9-]{0,47})?)$/;

// ── Privacy checks (keys + inline sensitive text) ───────────────────────────────────────────────────────────────────

const INLINE_SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/;
const INLINE_IBAN_RE = /\b[A-Z]{2}\d{2}(?:[ \t-]?[A-Z0-9]){11,30}\b/;
const INLINE_BANK_HINT_RE = /\b(?:routing(?:\s*(?:number|no\.?|#))?|aba(?:\s*routing)?|bank\s+account(?:\s*(?:number|no\.?|#))?|acct(?:\s*(?:number|no\.?|#))?|account\s*(?:number|no\.?|#))\s*[:#-]?\s*\d[\d\s-]{6,18}\b/i;
const INLINE_DOB_HINT_RE = /\b(?:dob|date\s+of\s+birth|born\s+on)\s*[:#-]?\s*(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/i;

/**
 * Checks a profile, endorsement, or hiring payload for sensitive personal/financial data that
 * public talent profiles and company people files must never store.
 */
export function talentPrivacyProblems(value, at = '') {
    const out = [...privacyProblems(value, at)];
    const seen = new Set(out);
    const add = msg => { if (!seen.has(msg)) { seen.add(msg); out.push(msg); } };

    const walk = (v, where) => {
        if (typeof v === 'string') {
            const label = where || 'a value';
            if (INLINE_SSN_RE.test(v)) {
                add(`${label} contains an SSN-like tax identifier, which public profiles never hold`);
            }
            if (INLINE_IBAN_RE.test(v)) {
                const candidate = v.match(INLINE_IBAN_RE)?.[0]?.replace(/[\s-]/g, '') ?? '';
                if (/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(candidate)) {
                    add(`${label} contains an IBAN-like bank identifier, which public profiles never hold`);
                }
            }
            if (INLINE_BANK_HINT_RE.test(v)) {
                add(`${label} contains a bank or routing account number, which public profiles never hold`);
            }
            if (INLINE_DOB_HINT_RE.test(v)) {
                add(`${label} contains a date of birth, which public profiles never hold`);
            }
            return;
        }
        if (Array.isArray(v)) {
            v.forEach((x, i) => walk(x, `${where}[${i}]`));
            return;
        }
        if (!plain(v)) return;
        for (const [k, x] of Object.entries(v)) {
            walk(x, where ? `${where}.${k}` : k);
        }
    };

    walk(value, at);
    return out;
}

// ── Profile validation ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Validate a LinkedIn-style talent profile. Returns an array of human-readable problem strings
 * (empty array when valid). Enforces required fields, valid enums/rates, and strict privacy checks.
 */
export function validateTalentProfile(profile) {
    if (!plain(profile)) return ['profile must be an object'];
    const out = [];

    if (profile.format !== undefined && profile.format !== TALENT_PROFILE_FORMAT) {
        out.push(`format must be "${TALENT_PROFILE_FORMAT}"`);
    }
    if (!text(profile.handle) || !HANDLE_RE.test(profile.handle.trim())) {
        out.push('handle is required and must be 2-64 characters (letters, digits, ., _, -)');
    }
    if (!text(profile.displayName)) {
        out.push('displayName is required');
    }
    if (!text(profile.headline)) {
        out.push('headline is required');
    }
    if (profile.bio !== undefined && typeof profile.bio !== 'string') {
        out.push('bio must be a string');
    }
    if (profile.providerType !== undefined && !PROVIDER_TYPES.includes(profile.providerType)) {
        out.push(`providerType must be one of ${PROVIDER_TYPES.join(', ')}`);
    }
    if (profile.serviceKind !== undefined && !TALENT_SERVICE_KINDS.includes(profile.serviceKind)) {
        out.push(`serviceKind must be one of ${TALENT_SERVICE_KINDS.join(', ')}`);
    }
    if (profile.availability !== undefined && !AVAILABILITY_STATUSES.includes(profile.availability)) {
        out.push(`availability must be one of ${AVAILABILITY_STATUSES.join(', ')}`);
    }
    if (profile.remote !== undefined && typeof profile.remote !== 'boolean') {
        out.push('remote must be a boolean');
    }
    if (profile.hoursPerWeek !== undefined && (typeof profile.hoursPerWeek !== 'number' || !Number.isFinite(profile.hoursPerWeek) || profile.hoursPerWeek < 0 || profile.hoursPerWeek > 168)) {
        out.push('hoursPerWeek must be a number between 0 and 168');
    }
    if (!Array.isArray(profile.skills) || profile.skills.length === 0 || !profile.skills.every(text)) {
        out.push('skills must be a non-empty list of skill names');
    }
    if (profile.languages !== undefined && (!Array.isArray(profile.languages) || !profile.languages.every(text))) {
        out.push('languages must be a list of language names');
    }

    // Rate card
    if (!plain(profile.rateCard)) {
        out.push('rateCard is required');
    } else {
        const rc = profile.rateCard;
        if (!BILLING_UNITS.includes(rc.billingUnit)) {
            out.push(`rateCard.billingUnit must be one of ${BILLING_UNITS.join(', ')}`);
        }
        if (!text(rc.currency) || !CURRENCY_RE.test(rc.currency.trim())) {
            out.push('rateCard.currency must be a 3-letter ISO 4217 code (e.g. USD)');
        }
        for (const key of ['hourlyCents', 'dayCents', 'fixedMinCents']) {
            if (rc[key] !== undefined && !nonNegInt(rc[key])) {
                out.push(`rateCard.${key} must be a non-negative integer (cents)`);
            }
        }
        if (rc.hourlyCents === undefined && rc.dayCents === undefined && rc.fixedMinCents === undefined) {
            out.push('rateCard must provide at least one of hourlyCents, dayCents, or fixedMinCents');
        }
    }

    // Optional rich sections
    if (profile.experience !== undefined) {
        if (!Array.isArray(profile.experience)) out.push('experience must be a list');
        else profile.experience.forEach((e, i) => {
            if (!plain(e) || !text(e.role) || !text(e.organization) || !text(e.startDate)) {
                out.push(`experience[${i}] must include role, organization, and startDate`);
            }
        });
    }
    if (profile.portfolio !== undefined) {
        if (!Array.isArray(profile.portfolio)) out.push('portfolio must be a list');
        else profile.portfolio.forEach((p, i) => {
            if (!plain(p) || !text(p.title)) out.push(`portfolio[${i}] must include title`);
            if (p?.kind !== undefined && !PORTFOLIO_KINDS.includes(p.kind)) {
                out.push(`portfolio[${i}].kind must be one of ${PORTFOLIO_KINDS.join(', ')}`);
            }
        });
    }
    if (profile.credentials !== undefined) {
        if (!Array.isArray(profile.credentials)) out.push('credentials must be a list');
        else profile.credentials.forEach((c, i) => {
            if (!plain(c) || !text(c.name) || !text(c.issuer)) {
                out.push(`credentials[${i}] must include name and issuer`);
            }
        });
    }
    if (profile.endorsements !== undefined) {
        if (!Array.isArray(profile.endorsements)) out.push('endorsements must be a list');
        else profile.endorsements.forEach((e, i) => {
            if (!plain(e) || !text(e.byPrincipal) || !text(e.skill) || !text(e.note) || (e.at === undefined || e.at === null)) {
                out.push(`endorsements[${i}] must include byPrincipal, skill, note, and at`);
            }
        });
    }
    if (profile.verifiedContractsCount !== undefined && !nonNegInt(profile.verifiedContractsCount)) {
        out.push('verifiedContractsCount must be a non-negative integer');
    }
    if (profile.disputedContractsCount !== undefined && !nonNegInt(profile.disputedContractsCount)) {
        out.push('disputedContractsCount must be a non-negative integer');
    }

    out.push(...talentPrivacyProblems(profile, 'profile'));
    return out;
}

// ── Profile completeness ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Score a talent profile from 0..100 and classify its promotion tier (`draft` | `listed` | `featured`)
 * alongside the list of missing sections to help professionals strengthen their profile.
 */
export function profileCompleteness(profile) {
    if (!plain(profile)) {
        return { score: 0, missing: ['identity', 'headline', 'bio', 'skills', 'rateCard', 'availability', 'experience', 'portfolio', 'credentialsOrEndorsements', 'verifiedContracts'], tier: 'draft' };
    }

    let score = 0;
    const missing = [];

    // 1. Identity (10)
    if (text(profile.handle) && HANDLE_RE.test(profile.handle.trim()) && text(profile.displayName)) {
        score += 10;
    } else {
        missing.push('identity');
    }

    // 2. Headline (10)
    if (text(profile.headline) && profile.headline.trim().length >= 10) {
        score += 10;
    } else if (text(profile.headline)) {
        score += 5;
        missing.push('headline');
    } else {
        missing.push('headline');
    }

    // 3. Bio (15)
    if (text(profile.bio) && profile.bio.trim().length >= 40) {
        score += 15;
    } else if (text(profile.bio)) {
        score += 6;
        missing.push('bio');
    } else {
        missing.push('bio');
    }

    // 4. Skills (15)
    const skills = Array.isArray(profile.skills) ? profile.skills.filter(text) : [];
    if (skills.length >= 3) {
        score += 15;
    } else if (skills.length >= 1) {
        score += 8;
        missing.push('skills');
    } else {
        missing.push('skills');
    }

    // 5. Rate card (15)
    const rc = plain(profile.rateCard) ? profile.rateCard : null;
    const hasPositiveRate = !!rc && (
        (nonNegInt(rc.hourlyCents) && rc.hourlyCents > 0) ||
        (nonNegInt(rc.dayCents) && rc.dayCents > 0) ||
        (nonNegInt(rc.fixedMinCents) && rc.fixedMinCents > 0)
    );
    if (rc && BILLING_UNITS.includes(rc.billingUnit) && text(rc.currency) && hasPositiveRate) {
        score += 15;
    } else {
        missing.push('rateCard');
    }

    // 6. Location / timezone / availability (5)
    if ((text(profile.location) || text(profile.timezone) || profile.remote === true) && AVAILABILITY_STATUSES.includes(profile.availability ?? 'available')) {
        score += 5;
    } else {
        missing.push('availability');
    }

    // 7. Work experience (10)
    if (Array.isArray(profile.experience) && profile.experience.length > 0) {
        score += 10;
    } else {
        missing.push('experience');
    }

    // 8. Portfolio (10)
    if (Array.isArray(profile.portfolio) && profile.portfolio.length > 0) {
        score += 10;
    } else {
        missing.push('portfolio');
    }

    // 9. Credentials or endorsements (5)
    const hasCreds = Array.isArray(profile.credentials) && profile.credentials.length > 0;
    const hasEndorsements = Array.isArray(profile.endorsements) && profile.endorsements.length > 0;
    if (hasCreds || hasEndorsements) {
        score += 5;
    } else {
        missing.push('credentialsOrEndorsements');
    }

    // 10. Verified contract track record (5)
    if (nonNegInt(profile.verifiedContractsCount) && profile.verifiedContractsCount > 0) {
        score += 5;
    } else {
        missing.push('verifiedContracts');
    }

    const problems = validateTalentProfile(profile);
    const tier = problems.length > 0 || score < 50
        ? 'draft'
        : score >= 80
            ? 'featured'
            : 'listed';

    return { score, missing, tier };
}

// ── Listing payload adapter ─────────────────────────────────────────────────────────────────────────────────────────

/** Effective hourly rate in cents (from hourlyCents, or dayCents / 8 when only day rate is stated). */
export function effectiveHourlyCentsOf(profile) {
    const rc = profile?.rateCard;
    if (!plain(rc)) return null;
    if (nonNegInt(rc.hourlyCents)) return rc.hourlyCents;
    if (nonNegInt(rc.dayCents)) return Math.round(rc.dayCents / 8);
    return null;
}

/** Primary display price in cents for the profile's chosen billing unit. */
export function primaryRateCentsOf(rateCard) {
    if (!plain(rateCard)) return 0;
    if (rateCard.billingUnit === 'hour') return rateCard.hourlyCents ?? (rateCard.dayCents != null ? Math.round(rateCard.dayCents / 8) : rateCard.fixedMinCents ?? 0);
    if (rateCard.billingUnit === 'day') return rateCard.dayCents ?? (rateCard.hourlyCents != null ? rateCard.hourlyCents * 8 : rateCard.fixedMinCents ?? 0);
    return rateCard.fixedMinCents ?? rateCard.hourlyCents ?? rateCard.dayCents ?? 0;
}

/**
 * Convert a validated TalentProfile into a standard `/v1/services` (`agent_hire`) marketplace listing
 * payload with `metadata.talentProfile`, plugging directly into the existing marketplace store.
 */
export function profileToListingPayload(profile, opts = {}) {
    const problems = validateTalentProfile(profile);
    if (problems.length > 0) {
        throw Error(`invalid talent profile: ${problems.join('; ')}`);
    }

    const serviceKind = profile.serviceKind ?? 'workforce';
    const providerType = profile.providerType ?? 'human';
    const availability = profile.availability ?? 'available';
    const currency = profile.rateCard.currency.trim().toUpperCase();
    const unitPriceCents = primaryRateCentsOf(profile.rateCard);
    const completeness = profileCompleteness(profile);

    const normalizedProfile = {
        format: TALENT_PROFILE_FORMAT,
        handle: profile.handle.trim(),
        displayName: profile.displayName.trim(),
        headline: profile.headline.trim(),
        bio: (profile.bio ?? '').trim(),
        providerType,
        serviceKind,
        ...(profile.location ? { location: profile.location.trim() } : {}),
        ...(profile.timezone ? { timezone: profile.timezone.trim() } : {}),
        remote: profile.remote ?? true,
        availability,
        ...(profile.hoursPerWeek !== undefined ? { hoursPerWeek: profile.hoursPerWeek } : {}),
        skills: profile.skills.map(s => s.trim()),
        ...(profile.languages ? { languages: profile.languages.map(l => l.trim()) } : {}),
        rateCard: {
            ...profile.rateCard,
            currency,
        },
        experience: profile.experience ?? [],
        portfolio: profile.portfolio ?? [],
        credentials: profile.credentials ?? [],
        endorsements: profile.endorsements ?? [],
        verifiedContractsCount: profile.verifiedContractsCount ?? 0,
        disputedContractsCount: profile.disputedContractsCount ?? 0,
        ...(profile.openToW2 !== undefined ? { openToW2: profile.openToW2 } : {}),
        ...(profile.openTo1099 !== undefined ? { openTo1099: profile.openTo1099 } : {}),
    };

    const plan = profile.rateCard.billingUnit === 'project'
        ? { kind: 'fixed', amountCents: unitPriceCents, currency: currency.toLowerCase() }
        : {
            kind: 'metered',
            unit: profile.rateCard.billingUnit,
            unitPriceCents,
            currency: currency.toLowerCase(),
        };

    return {
        kind: 'agent_hire',
        service_kind: serviceKind,
        serviceKind,
        title: `${normalizedProfile.displayName} — ${normalizedProfile.headline}`,
        description: normalizedProfile.bio || normalizedProfile.headline,
        plan,
        tags: [...new Set([serviceKind, providerType, ...normalizedProfile.skills.slice(0, 8)])],
        status: opts.status ?? (completeness.tier === 'draft' ? 'draft' : 'active'),
        metadata: {
            format: TALENT_PROFILE_FORMAT,
            completeness,
            talentProfile: normalizedProfile,
        },
    };
}

// ── LinkedIn-style multi-signal search & ranking ────────────────────────────────────────────────────────────────────

const norm = s => String(s ?? '').trim().toLowerCase();

function skillMatches(profileSkills, wantedSkill) {
    const w = norm(wantedSkill);
    if (!w) return false;
    return profileSkills.some(s => {
        const ps = norm(s);
        return ps === w || ps.includes(w) || w.includes(ps);
    });
}

function tokenize(query) {
    return norm(query).split(/[\s,;/]+/).filter(Boolean);
}

/**
 * LinkedIn-style multi-signal search & ranking over talent profiles.
 * Matches headline, bio, skills, experience, portfolio, and credentials; filters by rate,
 * availability, remote, location, 1099/W-2 openness, providerType, serviceKind, and verified record;
 * ranks by skill overlap, query relevance, verified contracts, endorsements, completeness, and availability.
 *
 * Returns `[{ profile, score, matchedSkills, completeness, effectiveHourlyCents }]`.
 */
export function searchTalentProfiles(profiles = [], filter = {}) {
    if (!Array.isArray(profiles)) return [];
    const f = plain(filter) ? filter : {};
    const queryTokens = text(f.query) ? tokenize(f.query) : [];
    const wantedSkills = Array.isArray(f.skills) ? f.skills.filter(text) : [];
    const locationNeed = text(f.location) ? norm(f.location) : null;
    const sortBy = TALENT_SORT_MODES.includes(f.sortBy) ? f.sortBy : 'relevance';

    const availabilityBoost = {
        available: 8,
        limited: 3,
        booked: -5,
        unavailable: -15,
    };

    const hits = [];

    for (const profile of profiles) {
        if (!plain(profile)) continue;
        // Skip profiles that violate privacy rules so sensitive leaks never surface in search.
        if (talentPrivacyProblems(profile).length > 0) continue;

        const providerType = profile.providerType ?? 'human';
        const serviceKind = profile.serviceKind ?? 'workforce';
        const availability = profile.availability ?? 'available';
        const remote = profile.remote ?? true;
        const verifiedCount = profile.verifiedContractsCount ?? 0;
        const disputedCount = profile.disputedContractsCount ?? 0;
        const hourly = effectiveHourlyCentsOf(profile);

        // Hard filters
        if (f.serviceKind && serviceKind !== f.serviceKind) continue;
        if (f.providerType && providerType !== f.providerType) continue;
        if (f.availability && availability !== f.availability) continue;
        if (f.remoteOnly === true && remote !== true) continue;
        if (f.verifiedOnly === true && verifiedCount <= 0) continue;
        if (f.openTo1099 === true && profile.openTo1099 !== true) continue;
        if (f.openToW2 === true && profile.openToW2 !== true) continue;

        if (f.minHourlyCents !== undefined) {
            if (hourly === null || hourly < f.minHourlyCents) continue;
        }
        if (f.maxHourlyCents !== undefined) {
            if (hourly === null || hourly > f.maxHourlyCents) continue;
        }
        if (locationNeed) {
            const locText = `${norm(profile.location)} ${norm(profile.timezone)}`;
            if (!locText.includes(locationNeed)) continue;
        }

        // Skill overlap
        const profileSkills = Array.isArray(profile.skills) ? profile.skills : [];
        const matchedSkills = wantedSkills.filter(w => skillMatches(profileSkills, w));
        if (wantedSkills.length > 0 && matchedSkills.length === 0) continue;

        // Query matching across headline, bio, skills, experience, portfolio, credentials
        let queryScore = 0;
        if (queryTokens.length > 0) {
            const headlineText = norm(profile.headline);
            const nameHandleText = `${norm(profile.displayName)} ${norm(profile.handle)}`;
            const skillsText = profileSkills.map(norm).join(' ');
            const bioText = norm(profile.bio);
            const expText = (profile.experience ?? [])
                .map(e => `${norm(e.role)} ${norm(e.organization)} ${norm(e.summary)} ${(e.highlights ?? []).map(norm).join(' ')}`)
                .join(' ');
            const portfolioText = (profile.portfolio ?? [])
                .map(p => `${norm(p.title)} ${norm(p.summary)}`)
                .join(' ');
            const credText = (profile.credentials ?? [])
                .map(c => `${norm(c.name)} ${norm(c.issuer)}`)
                .join(' ');
            const allText = `${nameHandleText} ${headlineText} ${skillsText} ${bioText} ${expText} ${portfolioText} ${credText}`;

            let matchedTokens = 0;
            for (const tok of queryTokens) {
                if (!allText.includes(tok)) continue;
                matchedTokens++;
                if (headlineText.includes(tok)) queryScore += 14;
                if (skillsText.includes(tok)) queryScore += 12;
                if (nameHandleText.includes(tok)) queryScore += 10;
                if (expText.includes(tok)) queryScore += 8;
                if (bioText.includes(tok)) queryScore += 5;
                if (portfolioText.includes(tok) || credText.includes(tok)) queryScore += 4;
            }
            if (matchedTokens === 0) continue;
            // Reward matching all query terms
            if (matchedTokens === queryTokens.length) queryScore += 10;
        }

        const completeness = profileCompleteness(profile);
        const skillOverlapScore = wantedSkills.length > 0
            ? (matchedSkills.length / wantedSkills.length) * 35 + matchedSkills.length * 6
            : 0;
        const verifiedScore = Math.max(-20, Math.min(30, verifiedCount * 4 - disputedCount * 8));
        const endorsementScore = Math.min(18, (profile.endorsements ?? []).length * 3);
        const completenessScore = completeness.score * 0.2;
        const availScore = availabilityBoost[availability] ?? 0;

        const score = Math.round((queryScore + skillOverlapScore + verifiedScore + endorsementScore + completenessScore + availScore) * 100) / 100;

        hits.push({
            profile,
            score,
            matchedSkills,
            completeness,
            effectiveHourlyCents: hourly,
        });
    }

    const effectiveSortRate = item => item.effectiveHourlyCents ?? primaryRateCentsOf(item.profile.rateCard) ?? Number.MAX_SAFE_INTEGER;

    hits.sort((a, b) => {
        if (sortBy === 'rate-asc') {
            return effectiveSortRate(a) - effectiveSortRate(b) || b.score - a.score;
        }
        if (sortBy === 'rate-desc') {
            const ra = a.effectiveHourlyCents ?? primaryRateCentsOf(a.profile.rateCard) ?? -1;
            const rb = b.effectiveHourlyCents ?? primaryRateCentsOf(b.profile.rateCard) ?? -1;
            return rb - ra || b.score - a.score;
        }
        if (sortBy === 'verified') {
            const va = a.profile.verifiedContractsCount ?? 0;
            const vb = b.profile.verifiedContractsCount ?? 0;
            const da = a.profile.disputedContractsCount ?? 0;
            const db = b.profile.disputedContractsCount ?? 0;
            return vb - va || da - db || b.score - a.score;
        }
        // Default: relevance
        return b.score - a.score
            || (b.profile.verifiedContractsCount ?? 0) - (a.profile.verifiedContractsCount ?? 0)
            || String(a.profile.displayName ?? '').localeCompare(String(b.profile.displayName ?? ''));
    });

    return hits;
}

// ── Company Hiring Bridge ───────────────────────────────────────────────────────────────────────────────────────────

const vcardEscape = s => String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/([,;])/g, '\\$1');

/**
 * Generate a standard vCard 3.0 file for a marketplace contractor with name, headline/title,
 * handle URL, optional email, and note referencing the marketplace listing.
 */
export function contractorVCard(profile, { listingId = null, email = null, profileUrl = null } = {}) {
    const name = String(profile.displayName ?? '').trim();
    const parts = name.split(/\s+/);
    const first = parts[0] ?? '';
    const last = parts.slice(1).join(' ');
    const url = profileUrl || `https://commandagi.com/app/marketplace?tab=talent&handle=${encodeURIComponent(profile.handle.trim())}`;
    const noteParts = [`CommandAGI Talent Marketplace contractor (@${profile.handle.trim()})`];
    if (listingId) noteParts.push(`Marketplace Listing: ${listingId}`);
    if (profile.providerType && profile.providerType !== 'human') noteParts.push(`Provider Type: ${profile.providerType}`);

    const lines = [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `FN:${vcardEscape(name)}`,
        `N:${vcardEscape(last)};${vcardEscape(first)};;;`,
        `TITLE:${vcardEscape(profile.headline.trim())}`,
        `URL:${url}`,
        ...(text(email) ? [`EMAIL;TYPE=INTERNET:${vcardEscape(email.trim())}`] : []),
        `NOTE:${vcardEscape(noteParts.join(' | '))}`,
        'END:VCARD',
        '',
    ];
    return lines.join('\r\n');
}

/**
 * Build a contract escrow proposal summary ready for `/v1/contracts`: computes escrow hold,
 * milestones or hourly cap, deliverable proof specification, and settlement rail.
 */
export function proposeContractorEscrow(profile, opts = {}) {
    const problems = validateTalentProfile(profile);
    if (problems.length > 0) {
        throw Error(`invalid talent profile: ${problems.join('; ')}`);
    }

    const currency = (opts.currency ?? profile.rateCard.currency ?? 'USD').trim().toUpperCase();
    const billingUnit = opts.billingUnit ?? profile.rateCard.billingUnit ?? 'hour';
    const rateCents = nonNegInt(opts.rateCents)
        ? opts.rateCents
        : opts.rate !== undefined
            ? Math.round(Number(opts.rate) * 100)
            : primaryRateCentsOf(profile.rateCard);

    if (!Number.isInteger(rateCents) || rateCents < 0) {
        throw Error('escrow rate must be a non-negative amount');
    }

    const milestones = Array.isArray(opts.milestones)
        ? opts.milestones.map((m, idx) => ({
            id: m.id ?? `m-${idx + 1}`,
            title: String(m.title ?? `Milestone ${idx + 1}`).trim(),
            amountCents: nonNegInt(m.amountCents) ? m.amountCents : Math.round(Number(m.amount ?? 0) * 100),
            ...(m.dueDate ? { dueDate: m.dueDate } : {}),
            ...(m.proofKind ? { proofKind: m.proofKind } : {}),
        }))
        : [];

    const hourlyCapHours = typeof opts.hourlyCapHours === 'number' && opts.hourlyCapHours > 0
        ? opts.hourlyCapHours
        : (billingUnit === 'hour' ? (opts.estimatedHours ?? profile.hoursPerWeek ?? 20) : null);

    let escrowHoldCents;
    if (nonNegInt(opts.escrowHoldCents)) {
        escrowHoldCents = opts.escrowHoldCents;
    } else if (milestones.length > 0) {
        escrowHoldCents = milestones.reduce((sum, m) => sum + m.amountCents, 0);
    } else if (billingUnit === 'hour' && hourlyCapHours) {
        escrowHoldCents = Math.round(rateCents * hourlyCapHours);
    } else {
        escrowHoldCents = rateCents;
    }

    const deliverableSpec = {
        summary: text(opts.deliverableSummary)
            ? opts.deliverableSummary.trim()
            : `Agreed deliverables for ${opts.roleTitle || profile.headline}`,
        proof: Array.isArray(opts.deliverableProof) && opts.deliverableProof.length > 0
            ? opts.deliverableProof
            : [
                { kind: 'deliverable_artifact', value: 'Submitted work artifact or PR reference' },
                { kind: 'acceptance_signoff', value: 'Customer acceptance on /v1/contracts' },
            ],
    };

    const proposal = {
        listingId: opts.listingId ?? null,
        contractId: opts.contractId ?? null,
        providerHandle: profile.handle.trim(),
        providerName: profile.displayName.trim(),
        providerType: profile.providerType ?? 'human',
        serviceKind: profile.serviceKind ?? 'workforce',
        title: text(opts.title) ? opts.title.trim() : `Contractor engagement: ${profile.displayName.trim()}`,
        brief: text(opts.brief) ? opts.brief.trim() : `Engage ${profile.displayName.trim()} (${profile.headline.trim()})`,
        currency,
        billingUnit,
        rateCents,
        hourlyCapHours,
        escrowHoldCents,
        milestones,
        deliverableSpec,
        settlementRail: opts.settlementRail === 'solana' ? 'solana' : 'ledger',
        acceptWindowMs: nonNegInt(opts.acceptWindowMs) && opts.acceptWindowMs > 0
            ? opts.acceptWindowMs
            : 7 * 24 * 60 * 60 * 1000,
    };

    const privacy = talentPrivacyProblems(proposal, 'escrowProposal');
    if (privacy.length > 0) {
        throw Error(`privacy refusal in escrow proposal: ${privacy.join('; ')}`);
    }

    return proposal;
}

function billingUnitToPayPer(unit) {
    if (unit === 'retainer') return 'month';
    return PAY_PER.includes(unit) ? unit : 'hour';
}

function normalizeRateAmount(rate, rateCents, rateCard) {
    if (rate !== undefined && rate !== null && String(rate).trim() !== '') {
        const n = Number(String(rate).replace(/,/g, ''));
        if (!Number.isFinite(n) || n < 0) throw Error('rate must be a non-negative number');
        return n.toFixed(2);
    }
    const cents = nonNegInt(rateCents) ? rateCents : primaryRateCentsOf(rateCard);
    return (cents / 100).toFixed(2);
}

/**
 * Bridge a marketplace TalentProfile into a company's plain files:
 *  - `<companyPeopleDir>/<DisplayName>.vcf` (vCard 3.0)
 *  - `<companyPeopleDir>/<DisplayName>.engagement.json` (`commandagi-engagement`, `kind: 'contractor'`)
 *  - `escrowProposal` ready for `/v1/contracts`
 *
 * Sets `taxFormRequired` (`'W-9'` for US / US-* jurisdictions, `'W-8BEN'` otherwise) and
 * `track1099` (`true` for US / US-* jurisdictions). Validates privacy and engagement schema
 * before returning files to write.
 */
export function hireContractorIntoCompany(profile, companyContext = {}) {
    const profileProblems = validateTalentProfile(profile);
    if (profileProblems.length > 0) {
        throw Error(`invalid talent profile: ${profileProblems.join('; ')}`);
    }
    if (!plain(companyContext)) {
        throw Error('companyContext must be an object');
    }

    const ctxPrivacy = talentPrivacyProblems(companyContext, 'companyContext');
    if (ctxPrivacy.length > 0) {
        throw Error(`privacy refusal: ${ctxPrivacy.join('; ')}`);
    }

    const startDate = companyContext.startDate;
    if (!validDate(startDate)) {
        throw Error('companyContext.startDate must be a valid YYYY-MM-DD date');
    }

    const jurisdiction = text(companyContext.jurisdiction)
        ? companyContext.jurisdiction.trim().toUpperCase()
        : null;
    if (jurisdiction && !JURISDICTION_RE.test(jurisdiction)) {
        throw Error(`invalid jurisdiction code: ${jurisdiction}`);
    }

    const isUS = jurisdiction === 'US' || (jurisdiction !== null && jurisdiction.startsWith('US-'));
    const taxFormRequired = isUS ? 'W-9' : 'W-8BEN';
    const track1099 = isUS;

    const peopleDir = String(companyContext.companyPeopleDir ?? 'people/').replace(/\/?$/, '/');
    const stem = fileStem(profile.displayName.trim());
    const vcardFile = `${stem}.vcf`;
    const engagementFile = `${stem}${ENGAGEMENT_EXT}`;
    const vcardPath = `${peopleDir}${vcardFile}`;
    const engagementPath = `${peopleDir}${engagementFile}`;

    const currency = (companyContext.currency ?? profile.rateCard.currency ?? 'USD').trim().toUpperCase();
    if (!CURRENCY_RE.test(currency)) {
        throw Error('currency must be a 3-letter ISO 4217 code');
    }
    const payPer = billingUnitToPayPer(companyContext.per ?? companyContext.billingUnit ?? profile.rateCard.billingUnit);
    const amount = normalizeRateAmount(companyContext.rate, companyContext.rateCents, profile.rateCard);

    const engagement = {
        format: ENGAGEMENT_FORMAT,
        person: vcardFile,
        role: text(companyContext.roleTitle) ? companyContext.roleTitle.trim() : profile.headline.trim(),
        kind: 'contractor',
        ...(text(companyContext.roleId) ? { position: companyContext.roleId.trim() } : {}),
        ...(text(companyContext.department) ? { department: companyContext.department.trim() } : {}),
        workJurisdiction: jurisdiction,
        start: startDate,
        end: null,
        status: 'active',
        pay: { amount, currency, per: payPer },
        marketplaceListingId: companyContext.listingId ?? null,
        contractId: companyContext.contractId ?? null,
        providerHandle: profile.handle.trim(),
        providerType: profile.providerType ?? 'human',
        taxFormRequired,
        track1099,
    };

    const engProblems = validateEngagement(engagement);
    if (engProblems.length > 0) {
        throw Error(`invalid generated engagement: ${engProblems.join('; ')}`);
    }

    const vcardContent = contractorVCard(profile, {
        listingId: companyContext.listingId ?? null,
        email: companyContext.email ?? null,
        profileUrl: companyContext.profileUrl ?? null,
    });

    const outPrivacy = [
        ...talentPrivacyProblems(engagement, 'engagement'),
        ...talentPrivacyProblems(vcardContent, 'vcard'),
    ];
    if (outPrivacy.length > 0) {
        throw Error(`privacy refusal: ${outPrivacy.join('; ')}`);
    }

    const escrowProposal = proposeContractorEscrow(profile, {
        listingId: companyContext.listingId ?? null,
        contractId: companyContext.contractId ?? null,
        currency,
        billingUnit: companyContext.billingUnit ?? profile.rateCard.billingUnit,
        rateCents: Math.round(Number(amount) * 100),
        hourlyCapHours: companyContext.hourlyCapHours,
        milestones: companyContext.milestones,
        brief: companyContext.brief,
        roleTitle: engagement.role,
        deliverableSummary: companyContext.deliverableSummary,
        deliverableProof: companyContext.deliverableProof,
        settlementRail: companyContext.settlementRail,
        acceptWindowMs: companyContext.acceptWindowMs,
    });

    const engagementContent = JSON.stringify(engagement, null, 2) + '\n';

    return {
        vcard: { path: vcardPath, content: vcardContent },
        engagement: { path: engagementPath, json: engagement, content: engagementContent },
        files: [
            { path: vcardPath, content: vcardContent },
            { path: engagementPath, content: engagementContent },
        ],
        escrowProposal,
        taxFormRequired,
        track1099,
    };
}

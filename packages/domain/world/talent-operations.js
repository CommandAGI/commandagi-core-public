/**
 * TALENT MARKETPLACE OPERATIONS, declared once (after ./company-people-operations.js).
 *
 * Four parameterized operations over plain talent profile files (`<dir>/<handle>.talent.json`)
 * and a company's people folder (`<people>/<DisplayName>.vcf` + `<DisplayName>.engagement.json`):
 *   - `publishTalentProfile`: validate, check privacy, score completeness, write profile + listing payload
 *   - `searchTalent`: multi-signal LinkedIn-style search & ranking over talent profiles
 *   - `endorseContractor`: append a verified/peer skill endorsement to a contractor's profile
 *   - `hireContractor`: bridge a marketplace contractor into a company's people folder + escrow proposal
 *
 * Every operation checks everything before writing: a refusal writes nothing and never stores
 * SSNs, IBANs, bank numbers, or dates of birth.
 *
 * Pure: no DOM, no network, and no import of the layer.
 */
import {
    TALENT_PROFILE_FORMAT,
    TALENT_PROFILE_EXT,
    PROVIDER_TYPES,
    AVAILABILITY_STATUSES,
    BILLING_UNITS,
    TALENT_SERVICE_KINDS,
    TALENT_SORT_MODES,
    talentPrivacyProblems,
    validateTalentProfile,
    profileCompleteness,
    profileToListingPayload,
    searchTalentProfiles,
    hireContractorIntoCompany,
} from './talent-marketplace.js';
import { engagementFileName, fileStem, validDate } from './company.js';

export const TALENT_ROOT = 'workbench.talent';

/** The English catalog of talent marketplace operation declarations. */
export const TALENT_MESSAGES = {
    operations: {
        publishTalentProfile: {
            label: 'Publish talent profile',
            description: 'Validate and publish a LinkedIn-style contractor or agent talent profile into the marketplace directory, checking privacy rules and generating the standard /v1/services listing payload.',
            params: {
                dir: 'Talent directory',
                handle: 'Handle',
                displayName: 'Display name',
                headline: 'Headline',
                bio: 'Bio',
                providerType: 'Provider type',
                serviceKind: 'Service kind',
                location: 'Location',
                timezone: 'Timezone',
                remote: 'Remote',
                availability: 'Availability',
                hoursPerWeek: 'Hours per week',
                skills: 'Skills',
                languages: 'Languages',
                rateCard: 'Rate card',
                experience: 'Experience',
                portfolio: 'Portfolio',
                credentials: 'Credentials',
                openToW2: 'Open to W-2',
                openTo1099: 'Open to 1099',
            },
            values: {
                providerType: { human: 'Human', agent: 'Agent', hybrid: 'Hybrid' },
                availability: { available: 'Available', limited: 'Limited', booked: 'Booked', unavailable: 'Unavailable' },
            },
        },
        searchTalent: {
            label: 'Search talent',
            description: 'Search and rank contractor and agent profiles by skills, keywords, rate range, availability, remote preference, 1099/W-2 openness, and verified contract history.',
            params: {
                dir: 'Talent directory',
                query: 'Query',
                skills: 'Skills',
                serviceKind: 'Service kind',
                providerType: 'Provider type',
                availability: 'Availability',
                maxHourlyCents: 'Max hourly rate (cents)',
                minHourlyCents: 'Min hourly rate (cents)',
                remoteOnly: 'Remote only',
                location: 'Location',
                verifiedOnly: 'Verified only',
                openTo1099: 'Open to 1099',
                openToW2: 'Open to W-2',
                sortBy: 'Sort by',
            },
            values: {
                sortBy: { relevance: 'Relevance', 'rate-asc': 'Rate (low to high)', 'rate-desc': 'Rate (high to low)', verified: 'Most verified' },
            },
        },
        endorseContractor: {
            label: 'Endorse contractor',
            description: 'Add a skill endorsement (optionally linked to a settled contract) to a contractor profile after verifying privacy rules.',
            params: {
                dir: 'Talent directory',
                handle: 'Contractor handle',
                byPrincipal: 'Endorser principal',
                role: 'Endorser role',
                skill: 'Endorsed skill',
                note: 'Endorsement note',
                contractId: 'Contract ID',
            },
        },
        hireContractor: {
            label: 'Hire contractor into company',
            description: 'Hire a marketplace contractor into a company: generates a vCard 3.0 file and a commandagi-engagement JSON file (with W-9/W-8BEN and 1099 tracking) in the company people folder plus a /v1/contracts escrow proposal.',
            params: {
                dir: 'Talent directory',
                handle: 'Contractor handle',
                profile: 'Inline talent profile',
                companyPeopleDir: 'Company people folder',
                startDate: 'Start date',
                roleId: 'Role ID',
                roleTitle: 'Role title',
                department: 'Department',
                contractId: 'Contract ID',
                listingId: 'Listing ID',
                rate: 'Rate',
                currency: 'Currency',
                billingUnit: 'Billing unit',
                jurisdiction: 'Work jurisdiction',
                brief: 'Scope brief',
                hourlyCapHours: 'Hourly cap',
            },
        },
    },
    errors: {
        invalidProfile: 'The talent profile is not valid: {why}',
        private: 'This is not kept in public talent profiles or people files: {why}',
        missing: 'No talent profile found at {path}',
        unreadable: '{path} could not be parsed: {why}',
        invalidHandle: 'Handle "{handle}" is not valid',
        invalidDate: '{date} is not a valid YYYY-MM-DD date',
        invalidEndorsement: 'Endorsement requires byPrincipal, skill, and note',
        hireFailed: 'Could not hire contractor: {why}',
    },
};

const say = (ctx, key, values) => ctx.say
    ? ctx.say(key, TALENT_MESSAGES.errors[key], values)
    : TALENT_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${TALENT_ROOT}.operations.${id}.label`;
const folder = ref => String(ref ?? 'talent/').replace(/\/?$/, '/');
const json = v => JSON.stringify(v, null, 2) + '\n';
const HANDLE_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date' };
const CURRENCY = { type: 'string', pattern: '^[A-Za-z]{3}$' };

function profileFilePath(dir, handle) {
    const h = String(handle ?? '').trim();
    if (!HANDLE_RE.test(h)) return null;
    return `${folder(dir)}${fileStem(h)}${TALENT_PROFILE_EXT}`;
}

async function readProfile(ctx, path) {
    const raw = await ctx.read(path);
    if (raw === null || raw === undefined) throw refused(ctx, 'missing', { path });
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (e) { throw refused(ctx, 'unreadable', { path, why: e.message }); }
    const bad = validateTalentProfile(parsed);
    if (bad.length) throw refused(ctx, 'invalidProfile', { why: bad.join('; ') });
    return parsed;
}

// ── Operations ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const publishTalentProfileOperation = Object.freeze({
    id: 'publishTalentProfile',
    label: label('publishTalentProfile'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            dir: { type: 'string', default: 'talent/', description: 'Folder where talent profile files (<handle>.talent.json) are stored.' },
            handle: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$', description: 'Unique contractor handle (e.g. ada-lovelace).' },
            displayName: { type: 'string', pattern: '\\S', description: 'Public display name.' },
            headline: { type: 'string', pattern: '\\S', description: 'Short professional headline.' },
            bio: { type: 'string', default: '', description: 'Detailed professional summary (never include SSN, IBAN, or bank details).' },
            providerType: { type: 'string', enum: [...PROVIDER_TYPES], default: 'human', description: 'Provider kind: human, agent, or hybrid.' },
            serviceKind: { type: 'string', enum: [...TALENT_SERVICE_KINDS], default: 'workforce', description: 'Marketplace service taxonomy kind.' },
            location: { type: 'string', description: 'City/region (e.g. San Francisco, CA).' },
            timezone: { type: 'string', description: 'IANA timezone or offset (e.g. America/Los_Angeles).' },
            remote: { type: 'boolean', default: true, description: 'Whether remote engagements are accepted.' },
            availability: { type: 'string', enum: [...AVAILABILITY_STATUSES], default: 'available', description: 'Current availability status.' },
            hoursPerWeek: { type: 'number', minimum: 0, maximum: 168, description: 'Available hours per week.' },
            skills: { type: 'array', items: { type: 'string', pattern: '\\S' }, minItems: 1, description: 'List of core skills.' },
            languages: { type: 'array', items: { type: 'string', pattern: '\\S' }, description: 'Spoken or working languages.' },
            rateCard: {
                type: 'object',
                properties: {
                    hourlyCents: { type: 'integer', minimum: 0 },
                    dayCents: { type: 'integer', minimum: 0 },
                    fixedMinCents: { type: 'integer', minimum: 0 },
                    currency: CURRENCY,
                    billingUnit: { type: 'string', enum: [...BILLING_UNITS] },
                },
                required: ['currency', 'billingUnit'],
                additionalProperties: false,
                description: 'Pricing schedule in integer minor units (cents).',
            },
            experience: { type: 'array', items: { type: 'object' }, description: 'Work experience entries.' },
            portfolio: { type: 'array', items: { type: 'object' }, description: 'Portfolio work items.' },
            credentials: { type: 'array', items: { type: 'object' }, description: 'Licenses, certifications, and credentials.' },
            openToW2: { type: 'boolean', description: 'Open to W-2 employment.' },
            openTo1099: { type: 'boolean', description: 'Open to 1099 independent contracting.' },
        },
        required: ['handle', 'displayName', 'headline', 'skills', 'rateCard'],
        additionalProperties: false,
    },
    defaults: () => ({ dir: 'talent/', providerType: 'human', serviceKind: 'workforce', remote: true, availability: 'available' }),
    async run(p, ctx) {
        const privacy = talentPrivacyProblems(p, 'profile');
        if (privacy.length) throw refused(ctx, 'private', { why: privacy.join('; ') });

        const path = profileFilePath(p.dir ?? 'talent/', p.handle);
        if (!path) throw refused(ctx, 'invalidHandle', { handle: p.handle ?? '' });

        // Preserve verified contract counts & existing endorsements if updating an existing profile.
        let existing = null;
        if (ctx.read) {
            const prev = await ctx.read(path);
            if (prev !== null && prev !== undefined) {
                try { existing = JSON.parse(prev); } catch { existing = null; }
            }
        }

        const { dir: _dir, ...fields } = p;
        const profile = {
            format: TALENT_PROFILE_FORMAT,
            bio: '',
            providerType: 'human',
            serviceKind: 'workforce',
            remote: true,
            availability: 'available',
            experience: [],
            portfolio: [],
            credentials: [],
            endorsements: existing?.endorsements ?? [],
            verifiedContractsCount: existing?.verifiedContractsCount ?? 0,
            disputedContractsCount: existing?.disputedContractsCount ?? 0,
            ...fields,
        };

        const bad = validateTalentProfile(profile);
        if (bad.length) throw refused(ctx, 'invalidProfile', { why: bad.join('; ') });

        const completeness = profileCompleteness(profile);
        const listingPayload = profileToListingPayload(profile);
        await ctx.write(path, json(listingPayload.metadata.talentProfile));
        return {
            profilePath: path,
            handle: listingPayload.metadata.talentProfile.handle,
            completeness,
            listingPayload,
        };
    },
});

export const searchTalentOperation = Object.freeze({
    id: 'searchTalent',
    label: label('searchTalent'),
    icon: 'search',
    readOnly: true,
    params: {
        type: 'object',
        properties: {
            dir: { type: 'string', default: 'talent/', description: 'Folder containing <handle>.talent.json files.' },
            query: { type: 'string', description: 'Keyword search across headline, bio, skills, experience, and portfolio.' },
            skills: { type: 'array', items: { type: 'string' }, description: 'Skills to match and rank by overlap.' },
            serviceKind: { type: 'string', enum: [...TALENT_SERVICE_KINDS], description: 'Filter by service kind.' },
            providerType: { type: 'string', enum: [...PROVIDER_TYPES], description: 'Filter by human, agent, or hybrid.' },
            availability: { type: 'string', enum: [...AVAILABILITY_STATUSES], description: 'Filter by availability status.' },
            maxHourlyCents: { type: 'integer', minimum: 0, description: 'Maximum hourly rate in cents.' },
            minHourlyCents: { type: 'integer', minimum: 0, description: 'Minimum hourly rate in cents.' },
            remoteOnly: { type: 'boolean', description: 'Only include remote-friendly profiles.' },
            location: { type: 'string', description: 'Substring match on location or timezone.' },
            verifiedOnly: { type: 'boolean', description: 'Only include providers with at least 1 verified contract.' },
            openTo1099: { type: 'boolean', description: 'Only include contractors open to 1099 engagements.' },
            openToW2: { type: 'boolean', description: 'Only include candidates open to W-2 employment.' },
            sortBy: { type: 'string', enum: [...TALENT_SORT_MODES], default: 'relevance', description: 'Result ranking mode.' },
        },
        required: [],
        additionalProperties: false,
    },
    defaults: () => ({ dir: 'talent/', sortBy: 'relevance' }),
    async run(p, ctx) {
        const dir = folder(p.dir ?? 'talent/');
        let profiles = [];
        if (Array.isArray(ctx.profiles)) {
            profiles = ctx.profiles;
        } else if (ctx.list && ctx.read) {
            const names = await ctx.list(dir);
            for (const name of names) {
                if (!name.endsWith(TALENT_PROFILE_EXT)) continue;
                const raw = await ctx.read(`${dir}${name}`);
                if (!raw) continue;
                try {
                    const parsed = JSON.parse(raw);
                    if (validateTalentProfile(parsed).length === 0) profiles.push(parsed);
                } catch { /* skip malformed files */ }
            }
        }
        const { dir: _dir, ...filter } = p;
        const results = searchTalentProfiles(profiles, filter);
        return { results, total: results.length };
    },
});

export const endorseContractorOperation = Object.freeze({
    id: 'endorseContractor',
    label: label('endorseContractor'),
    icon: 'star',
    params: {
        type: 'object',
        properties: {
            dir: { type: 'string', default: 'talent/', description: 'Folder containing <handle>.talent.json files.' },
            handle: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$', description: 'Contractor handle to endorse.' },
            byPrincipal: { type: 'string', pattern: '\\S', description: 'Principal issuing the endorsement (user or org principal).' },
            role: { type: 'string', description: 'Endorser role or title.' },
            skill: { type: 'string', pattern: '\\S', description: 'Skill being endorsed.' },
            note: { type: 'string', pattern: '\\S', description: 'Public endorsement note.' },
            contractId: { type: 'string', description: 'Optional settled contract ID anchoring the endorsement.' },
        },
        required: ['handle', 'byPrincipal', 'skill', 'note'],
        additionalProperties: false,
    },
    defaults: ctx => ({ dir: 'talent/', ...(ctx.by ? { byPrincipal: ctx.by } : {}) }),
    async run(p, ctx) {
        const path = profileFilePath(p.dir ?? 'talent/', p.handle);
        if (!path) throw refused(ctx, 'invalidHandle', { handle: p.handle ?? '' });

        const endorsement = {
            byPrincipal: String(p.byPrincipal ?? '').trim(),
            ...(p.role?.trim() ? { role: p.role.trim() } : {}),
            skill: String(p.skill ?? '').trim(),
            note: String(p.note ?? '').trim(),
            ...(p.contractId?.trim() ? { contractId: p.contractId.trim() } : {}),
            at: ctx.now ? ctx.now() : new Date().toISOString(),
        };
        if (!endorsement.byPrincipal || !endorsement.skill || !endorsement.note) {
            throw refused(ctx, 'invalidEndorsement', {});
        }
        const privacy = talentPrivacyProblems(endorsement, 'endorsement');
        if (privacy.length) throw refused(ctx, 'private', { why: privacy.join('; ') });

        const profile = await readProfile(ctx, path);
        const next = {
            ...profile,
            endorsements: [...(profile.endorsements ?? []), endorsement],
        };
        const bad = validateTalentProfile(next);
        if (bad.length) throw refused(ctx, 'invalidProfile', { why: bad.join('; ') });

        await ctx.write(path, json(next));
        return {
            profilePath: path,
            handle: next.handle,
            endorsementsCount: next.endorsements.length,
            endorsement,
        };
    },
});

export const hireContractorOperation = Object.freeze({
    id: 'hireContractor',
    label: label('hireContractor'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            dir: { type: 'string', default: 'talent/', description: 'Folder containing <handle>.talent.json files.' },
            handle: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$', description: 'Contractor handle to load from the talent directory.' },
            profile: { type: 'object', description: 'Inline TalentProfile object (alternative to loading by handle).' },
            companyPeopleDir: { type: 'string', default: 'people/', description: 'Company people folder where the vCard and engagement JSON are written.' },
            startDate: { ...DATE, description: 'Engagement start date (YYYY-MM-DD).' },
            roleId: { type: 'string', description: 'Optional org-chart role ID.' },
            roleTitle: { type: 'string', description: 'Optional engagement role title (defaults to contractor headline).' },
            department: { type: 'string', description: 'Optional department name.' },
            contractId: { type: 'string', description: 'Marketplace contract ID.' },
            listingId: { type: 'string', description: 'Marketplace listing ID.' },
            rate: { type: 'string', pattern: '^\\d[\\d,]*(\\.\\d{1,8})?$', description: 'Agreed pay rate per billing unit as decimal text.' },
            currency: CURRENCY,
            billingUnit: { type: 'string', enum: [...BILLING_UNITS], description: 'Billing unit (hour, day, project, retainer).' },
            jurisdiction: { type: 'string', pattern: '^[A-Z]{2}(-[A-Za-z0-9-]+)?$', description: 'Work jurisdiction code (e.g. US, US-CA, DE).' },
            brief: { type: 'string', description: 'Scope brief for the escrow proposal.' },
            hourlyCapHours: { type: 'number', minimum: 1, description: 'Optional hourly cap for escrow hold calculation.' },
        },
        required: ['startDate'],
        additionalProperties: false,
    },
    defaults: ctx => ({
        dir: 'talent/',
        companyPeopleDir: ctx.company?.standard?.people ?? 'people/',
        startDate: ctx.today ? ctx.today() : new Date().toISOString().slice(0, 10),
        ...(ctx.currency ? { currency: ctx.currency } : {}),
    }),
    async run(p, ctx) {
        if (!validDate(p.startDate)) throw refused(ctx, 'invalidDate', { date: p.startDate ?? '' });

        let profile = p.profile ?? null;
        if (!profile) {
            const path = profileFilePath(p.dir ?? 'talent/', p.handle);
            if (!path) throw refused(ctx, 'invalidHandle', { handle: p.handle ?? '' });
            profile = await readProfile(ctx, path);
        }

        const peopleDir = folder(p.companyPeopleDir ?? ctx.company?.standard?.people ?? 'people/');
        let bridged;
        try {
            bridged = hireContractorIntoCompany(profile, {
                companyPeopleDir: peopleDir,
                startDate: p.startDate,
                roleId: p.roleId,
                roleTitle: p.roleTitle,
                department: p.department,
                contractId: p.contractId,
                listingId: p.listingId,
                rate: p.rate,
                currency: p.currency ?? ctx.currency,
                billingUnit: p.billingUnit,
                jurisdiction: p.jurisdiction,
                brief: p.brief,
                hourlyCapHours: p.hourlyCapHours,
            });
        } catch (err) {
            if (/privacy/i.test(err.message)) throw refused(ctx, 'private', { why: err.message });
            throw refused(ctx, 'hireFailed', { why: err.message });
        }

        // Keep an existing vCard untouched, and pick a collision-free engagement filename if needed.
        const stem = fileStem(profile.displayName.trim());
        const taken = new Set();
        let engFile = engagementFileName(stem, taken);
        if (ctx.read) {
            while (await ctx.read(`${peopleDir}${engFile}`) !== null) {
                taken.add(engFile);
                engFile = engagementFileName(stem, taken);
            }
        }
        const engagementPath = `${peopleDir}${engFile}`;

        const existingCard = ctx.read ? await ctx.read(bridged.vcard.path) : null;
        if (existingCard === null) {
            await ctx.write(bridged.vcard.path, bridged.vcard.content);
        }
        await ctx.write(engagementPath, bridged.engagement.content);

        return {
            person: bridged.vcard.path,
            engagement: engagementPath,
            escrowProposal: bridged.escrowProposal,
            taxFormRequired: bridged.taxFormRequired,
            track1099: bridged.track1099,
        };
    },
});

export const TALENT_OPERATIONS = [
    publishTalentProfileOperation,
    searchTalentOperation,
    endorseContractorOperation,
    hireContractorOperation,
];

const TARGET = {
    properties: {
        folder: { type: 'string', description: 'The folder containing the talent directory or company files.' },
    },
    required: [],
};
const NOTE = 'Manages LinkedIn-style contractor talent profiles (<handle>.talent.json) and bridges marketplace hires into company people files (<DisplayName>.vcf and <DisplayName>.engagement.json). Never stores tax IDs, bank numbers, IBANs, or dates of birth.';

export const TALENT_AGENT = {
    prefix: 'talent',
    root: TALENT_ROOT,
    messages: TALENT_MESSAGES,
    target: TARGET,
    note: NOTE,
};

export const TALENT_DECLARED = TALENT_OPERATIONS.map(op => ({ op, agent: TALENT_AGENT, host: 'talent' }));

/** Module index matching the shape of `COMPANY_PEOPLE` in `./company-people-operations.js`. */
export const TALENT = {
    root: TALENT_ROOT,
    messages: TALENT_MESSAGES,
    operations: TALENT_OPERATIONS,
    agents: TALENT_DECLARED,
};

// ── MCP tool descriptors (derived from TALENT_OPERATIONS for local-host/mcp.mjs) ────────────────────────────────────

function stripFormKeywords(schema) {
    if (!schema || typeof schema !== 'object') return schema;
    if (Array.isArray(schema)) return schema.map(stripFormKeywords);
    const out = {};
    for (const [k, v] of Object.entries(schema)) {
        if (k.startsWith('x-')) continue;
        out[k] = stripFormKeywords(v);
    }
    return out;
}

const TOOL_NAMES = {
    publishTalentProfile: 'talent_publish_profile',
    searchTalent: 'talent_search',
    endorseContractor: 'talent_endorse_contractor',
    hireContractor: 'talent_hire_contractor',
};

export const TALENT_MCP_TOOLS = TALENT_OPERATIONS.map(op => ({
    name: TOOL_NAMES[op.id],
    operationId: op.id,
    description: TALENT_MESSAGES.operations[op.id].description,
    inputSchema: stripFormKeywords(op.params),
    ...(op.readOnly ? { readOnly: true } : { principal: true }),
}));

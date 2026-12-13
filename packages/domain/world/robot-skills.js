/**
 * Robot Skill Library (pure): promote passing recorded trajectories or fine-tuned policies into named,
 * parameterized, versioned robotics skills, search/filter compatible skills, compose multi-skill sequences,
 * and generate parameterized replay plans for digital twins or real robots.
 */
import { checkPath, sampleJoints } from './trajectories.js';

export const ROBOT_SKILL_SCHEMA_VERSION = 1;
const SLUG = /^[a-z][a-z0-9-]{0,63}$/;
const finite = x => typeof x === 'number' && Number.isFinite(x);
const round = (x, d = 6) => {
    const f = 10 ** d;
    return Math.round(x * f) / f;
};

/** Normalize a human name to a valid skill id slug. */
export function skillSlug(name) {
    const s = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    if (!s || !/^[a-z]/.test(s)) return `skill-${s || 'unnamed'}`;
    return s;
}

/** Validate a robot skill document. Returns the normalized skill or throws with a clear reason. */
export function validateRobotSkill(skill) {
    if (!skill || typeof skill !== 'object' || Array.isArray(skill)) {
        throw Error('robot skill must be an object');
    }
    if (typeof skill.id !== 'string' || !SLUG.test(skill.id)) {
        throw Error(`robot skill id must be a lowercase slug (got ${JSON.stringify(skill.id)})`);
    }
    if (typeof skill.name !== 'string' || !skill.name.trim()) {
        throw Error(`robot skill ${skill.id}: name is required`);
    }
    if (!Number.isInteger(skill.version) || skill.version < 1) {
        throw Error(`robot skill ${skill.id}: version must be a positive integer`);
    }
    if (!Array.isArray(skill.compatibleRobots) || !skill.compatibleRobots.length || !skill.compatibleRobots.every(r => typeof r === 'string' && r.trim())) {
        throw Error(`robot skill ${skill.id}: compatibleRobots must name at least one robot`);
    }
    const exec = skill.execution;
    if (!exec || typeof exec !== 'object') {
        throw Error(`robot skill ${skill.id}: execution is required`);
    }
    if (exec.kind === 'trajectory') {
        if (!['world', 'base', 'joints'].includes(exec.frame ?? 'joints')) {
            throw Error(`robot skill ${skill.id}: invalid trajectory frame ${JSON.stringify(exec.frame)}`);
        }
        checkPath(exec.waypoints, `skill ${skill.id}`);
    } else if (exec.kind === 'policy') {
        if (typeof exec.policyRef !== 'string' || !exec.policyRef.trim()) {
            throw Error(`robot skill ${skill.id}: policy execution requires policyRef`);
        }
    } else if (exec.kind === 'composite') {
        if (!Array.isArray(exec.steps) || !exec.steps.length) {
            throw Error(`robot skill ${skill.id}: composite execution requires at least one step`);
        }
        for (const [i, st] of exec.steps.entries()) {
            if (typeof st?.skillId !== 'string' || !SLUG.test(st.skillId)) {
                throw Error(`robot skill ${skill.id}, step ${i}: invalid skillId`);
            }
        }
    } else {
        throw Error(`robot skill ${skill.id}: unknown execution kind ${JSON.stringify(exec.kind)}`);
    }

    const params = skill.parameters ?? [];
    if (!Array.isArray(params)) throw Error(`robot skill ${skill.id}: parameters must be an array`);
    for (const p of params) {
        if (typeof p?.name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(p.name)) {
            throw Error(`robot skill ${skill.id}: invalid parameter name ${JSON.stringify(p?.name)}`);
        }
        if (!['number', 'vec3', 'string', 'boolean'].includes(p.type)) {
            throw Error(`robot skill ${skill.id}, param ${p.name}: unsupported type ${JSON.stringify(p.type)}`);
        }
    }

    const m = skill.metrics ?? {};
    if (m.passRate !== undefined && (!finite(m.passRate) || m.passRate < 0 || m.passRate > 1)) {
        throw Error(`robot skill ${skill.id}: metrics.passRate must be between 0 and 1`);
    }

    return {
        schemaVersion: ROBOT_SKILL_SCHEMA_VERSION,
        id: skill.id,
        name: skill.name.trim(),
        version: skill.version,
        description: typeof skill.description === 'string' ? skill.description.trim() : '',
        tags: [...new Set((skill.tags ?? []).filter(t => typeof t === 'string' && t.trim()).map(t => t.trim().toLowerCase()))],
        compatibleRobots: [...new Set(skill.compatibleRobots.map(r => r.trim()))],
        preconditions: skill.preconditions && typeof skill.preconditions === 'object' ? { ...skill.preconditions } : {},
        parameters: params.map(p => ({ ...p })),
        execution: structuredClone(exec),
        metrics: {
            passRate: finite(m.passRate) ? round(m.passRate, 4) : null,
            passes: Number.isInteger(m.passes) ? m.passes : 0,
            trials: Number.isInteger(m.trials) ? m.trials : 0,
            meanDurationS: finite(m.meanDurationS) ? round(m.meanDurationS, 4) : null,
            ...(finite(m.meanErrorMm) ? { meanErrorMm: round(m.meanErrorMm, 3) } : {}),
            ...(m.lastEvaluatedAt ? { lastEvaluatedAt: m.lastEvaluatedAt } : {}),
        },
        provenance: {
            sourceRuns: [...new Set((skill.provenance?.sourceRuns ?? []).filter(r => typeof r === 'string'))],
            promotedAt: skill.provenance?.promotedAt ?? new Date().toISOString(),
            ...(skill.provenance?.promotedBy ? { promotedBy: skill.provenance.promotedBy } : {}),
            ...(skill.provenance?.parentVersion ? { parentVersion: skill.provenance.parentVersion } : {}),
        },
    };
}

/** Downsample a dense trajectory into clean waypoints for storage in a reusable skill. */
function canonicalWaypoints(samples, { maxWaypoints = 40, mode = 'joints' } = {}) {
    if (!Array.isArray(samples) || !samples.length) return [];
    const step = Math.max(1, Math.floor(samples.length / maxWaypoints));
    const picked = [];
    for (let i = 0; i < samples.length; i += step) picked.push(samples[i]);
    if (picked.at(-1) !== samples.at(-1)) picked.push(samples.at(-1));
    const t0 = finite(picked[0].t) ? picked[0].t : 0;
    let lastAt = -1;
    const out = [];
    for (const s of picked) {
        const at = Math.max(lastAt >= 0 ? lastAt : 0, round((finite(s.t) ? s.t : 0) - t0, 4));
        lastAt = at;
        if (mode === 'joints' && s.joints && Object.keys(s.joints).length) {
            out.push({ at, targets: Object.fromEntries(Object.entries(s.joints).map(([k, v]) => [k, round(v, 5)])) });
        } else if (s.pos && s.pos.length === 3) {
            out.push({ at, to: s.pos.map(v => round(v, 5)), ...(s.quat ? { q: s.quat.map(v => round(v, 5)) } : {}) });
        }
    }
    return out;
}

/**
 * Promote one or more passing recorded runs/trajectories (or a fine-tuned policy checkpoint) into a named,
 * parameterized, versioned robot skill.
 */
export function promoteRunToSkill({
    id = null,
    name,
    description = '',
    runs = [],
    trajectory = null,
    waypoints = null,
    frame = 'world',
    grips = [],
    policyRef = null,
    policyKind = 'state',
    task = null,
    compatibleRobots = ['so-101'],
    preconditions = {},
    parameters = [],
    tags = [],
    version = 1,
    promotedBy = 'operator',
    now = () => new Date().toISOString(),
} = {}) {
    if (!name || typeof name !== 'string') throw Error('promoteRunToSkill requires a skill name');
    const skillId = id ? skillSlug(id) : skillSlug(name);
    const trials = runs.length;
    const passing = runs.filter(r => r.success === true || r.success === 1 || r.verdict === 'pass');
    const passes = passing.length;
    const passRate = trials > 0 ? passes / trials : (policyRef || waypoints || trajectory ? 1 : 0);
    const durations = runs.map(r => r.durationS).filter(finite);
    const meanDurationS = durations.length
        ? durations.reduce((a, b) => a + b, 0) / durations.length
        : (trajectory?.stats?.durationS ?? (waypoints?.length ? waypoints.at(-1).at : null));
    const errors = runs.map(r => r.errorMm).filter(finite);
    const meanErrorMm = errors.length ? errors.reduce((a, b) => a + b, 0) / errors.length : undefined;

    let execution;
    if (policyRef) {
        execution = { kind: 'policy', policyRef, policyKind, ...(task ? { task } : {}) };
    } else {
        const samples = trajectory?.samples ?? (Array.isArray(trajectory) ? trajectory : null);
        const preferJoints = samples?.some(s => s.joints && Object.keys(s.joints).length);
        const wps = waypoints ?? canonicalWaypoints(samples ?? [], { mode: preferJoints ? 'joints' : 'pose' });
        if (!wps.length) throw Error(`cannot promote skill ${skillId}: provide waypoints, trajectory samples, or policyRef`);
        const kind = wps[0].targets ? 'joints' : frame;
        execution = { kind: 'trajectory', frame: kind, waypoints: wps, ...(grips?.length ? { grips } : {}) };
    }

    return validateRobotSkill({
        id: skillId,
        name,
        version,
        description,
        tags,
        compatibleRobots,
        preconditions,
        parameters,
        execution,
        metrics: {
            passRate,
            passes,
            trials,
            meanDurationS,
            ...(meanErrorMm !== undefined ? { meanErrorMm } : {}),
            lastEvaluatedAt: now(),
        },
        provenance: {
            sourceRuns: runs.map(r => r.runId ?? r.run ?? r.id).filter(Boolean),
            promotedAt: now(),
            promotedBy,
        },
    });
}

/** Create the next version of an existing skill with updated execution, metrics, or provenance. */
export function bumpSkillVersion(existing, updates = {}, { now = () => new Date().toISOString() } = {}) {
    const prev = validateRobotSkill(existing);
    const sourceRuns = [...new Set([...(prev.provenance.sourceRuns ?? []), ...(updates.provenance?.sourceRuns ?? [])])];
    return validateRobotSkill({
        ...prev,
        ...updates,
        id: prev.id,
        version: prev.version + 1,
        metrics: { ...prev.metrics, ...(updates.metrics ?? {}), lastEvaluatedAt: now() },
        provenance: {
            ...prev.provenance,
            ...(updates.provenance ?? {}),
            sourceRuns,
            parentVersion: prev.version,
            promotedAt: now(),
        },
    });
}

/**
 * Search & rank skills in a library by robot compatibility, tag, minimum pass rate, execution kind, or text query.
 * When multiple versions of a skill exist, keeps the latest version unless `allVersions: true`.
 */
export function searchRobotSkills(skills, { query = null, robot = null, tag = null, minPassRate = null, executionKind = null, allVersions = false, limit = 50 } = {}) {
    let list = [...(skills ?? [])];
    if (!allVersions) {
        const latest = new Map();
        for (const s of list) {
            const cur = latest.get(s.id);
            if (!cur || s.version > cur.version) latest.set(s.id, s);
        }
        list = [...latest.values()];
    }
    if (robot) {
        const needle = robot.toLowerCase();
        list = list.filter(s => (s.compatibleRobots ?? []).some(r => r.toLowerCase() === needle || r.toLowerCase().includes(needle)));
    }
    if (tag) {
        const t = tag.toLowerCase();
        list = list.filter(s => (s.tags ?? []).includes(t));
    }
    if (finite(minPassRate)) {
        list = list.filter(s => finite(s.metrics?.passRate) && s.metrics.passRate >= minPassRate);
    }
    if (executionKind) {
        list = list.filter(s => s.execution?.kind === executionKind);
    }
    if (query && query.trim()) {
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
        list = list
            .map(s => {
                const hay = [s.id, s.name, s.description, ...(s.tags ?? []), ...(s.compatibleRobots ?? [])].join(' ').toLowerCase();
                const hits = terms.filter(term => hay.includes(term)).length;
                return { s, hits };
            })
            .filter(x => x.hits === terms.length)
            .sort((a, b) => (b.s.metrics?.passRate ?? 0) - (a.s.metrics?.passRate ?? 0) || b.s.version - a.s.version)
            .map(x => x.s);
    } else {
        list.sort((a, b) => (b.metrics?.passRate ?? 0) - (a.metrics?.passRate ?? 0) || b.version - a.version || a.id.localeCompare(b.id));
    }
    return list.slice(0, limit);
}

/** Resolve a skill by `id` (and optional `version`, default latest) from a library array. */
export function resolveRobotSkill(library, skillId, version = null) {
    const matches = (library ?? []).filter(s => s.id === skillId && (version === null || version === undefined || s.version === version));
    if (!matches.length) return null;
    matches.sort((a, b) => b.version - a.version);
    return matches[0];
}

/**
 * Compose an ordered sequence of existing robot skills into a single reusable composite skill.
 * Intersects robot compatibility, checks every referenced step exists, and computes combined duration & pass rate.
 */
export function composeRobotSkills({ id = null, name, description = '', steps, library, compatibleRobots = null, tags = [], promotedBy = 'operator', now = () => new Date().toISOString() }) {
    if (!Array.isArray(steps) || !steps.length) throw Error('composeRobotSkills requires at least one step');
    const resolved = steps.map((st, i) => {
        const skill = resolveRobotSkill(library, st.skillId, st.version ?? null);
        if (!skill) throw Error(`composite step ${i}: skill ${st.skillId}${st.version ? ` v${st.version}` : ''} not found in library`);
        return { st, skill };
    });
    let robots = compatibleRobots ? [...compatibleRobots] : [...resolved[0].skill.compatibleRobots];
    if (!compatibleRobots) {
        for (const { skill } of resolved.slice(1)) {
            robots = robots.filter(r => skill.compatibleRobots.includes(r));
        }
        if (!robots.length) throw Error('composed skills share no compatible robot; specify compatibleRobots explicitly if an adapter bridges them');
    }
    let combinedPassRate = 1, hasRate = false, totalDuration = 0;
    const sourceRuns = [];
    for (const { st, skill } of resolved) {
        if (finite(skill.metrics?.passRate)) {
            combinedPassRate *= skill.metrics.passRate;
            hasRate = true;
        }
        totalDuration += (skill.metrics?.meanDurationS ?? 0) + (finite(st.delayS) ? st.delayS : 0);
        sourceRuns.push(...(skill.provenance?.sourceRuns ?? []));
    }
    return validateRobotSkill({
        id: id ? skillSlug(id) : skillSlug(name),
        name,
        version: 1,
        description,
        tags: ['composite', ...tags],
        compatibleRobots: robots,
        preconditions: resolved[0].skill.preconditions ?? {},
        parameters: [],
        execution: {
            kind: 'composite',
            steps: resolved.map(({ st, skill }) => ({
                skillId: skill.id,
                version: skill.version,
                ...(st.args ? { args: st.args } : {}),
                ...(finite(st.delayS) ? { delayS: st.delayS } : {}),
            })),
        },
        metrics: {
            passRate: hasRate ? round(combinedPassRate, 4) : null,
            passes: 0,
            trials: 0,
            meanDurationS: round(totalDuration, 4),
            lastEvaluatedAt: now(),
        },
        provenance: {
            sourceRuns: [...new Set(sourceRuns)],
            promotedAt: now(),
            promotedBy,
        },
    });
}

/** Validate caller `args` against a skill's declared `parameters`, filling defaults. */
export function resolveSkillArgs(skill, args = {}) {
    const out = { ...args };
    for (const p of skill.parameters ?? []) {
        let v = out[p.name];
        if (v === undefined) {
            if (p.default !== undefined) v = structuredClone(p.default);
            else throw Error(`skill ${skill.id} requires parameter ${p.name}`);
        }
        if (p.type === 'number') {
            if (!finite(v)) throw Error(`skill ${skill.id}: parameter ${p.name} must be a finite number`);
            if (finite(p.min) && v < p.min) throw Error(`skill ${skill.id}: ${p.name} (${v}) is below min ${p.min}`);
            if (finite(p.max) && v > p.max) throw Error(`skill ${skill.id}: ${p.name} (${v}) exceeds max ${p.max}`);
        } else if (p.type === 'vec3') {
            if (!Array.isArray(v) || v.length !== 3 || !v.every(finite)) {
                throw Error(`skill ${skill.id}: parameter ${p.name} must be [x, y, z]`);
            }
        } else if (p.type === 'boolean' && typeof v !== 'boolean') {
            throw Error(`skill ${skill.id}: parameter ${p.name} must be boolean`);
        } else if (p.type === 'string' && typeof v !== 'string') {
            throw Error(`skill ${skill.id}: parameter ${p.name} must be string`);
        }
        out[p.name] = v;
    }
    return out;
}

/**
 * Generate a parameterized executable replay plan for a robot skill (trajectory, policy, or nested composite).
 * → { skillId, version, args, preconditions, commands, policyCalls, estimatedDurationS }
 */
export function replayRobotSkill(skill, { args = {}, library = [], timeScale = 1, offsetM = [0, 0, 0], sampleEvery = null, depth = 0 } = {}) {
    if (depth > 8) throw Error(`skill ${skill.id}: composite nesting exceeds depth 8`);
    if (!(finite(timeScale) && timeScale > 0)) throw Error('timeScale must be > 0');
    const valid = validateRobotSkill(skill);
    const bound = resolveSkillArgs(valid, args);
    const shift = Array.isArray(bound.offsetM) ? bound.offsetM : offsetM;

    if (valid.execution.kind === 'trajectory') {
        const wps = valid.execution.waypoints.map(w => {
            const at = round(w.at / timeScale, 5);
            if (w.targets) return { at, targets: { ...w.targets } };
            return {
                at,
                to: [round(w.to[0] + shift[0], 5), round(w.to[1] + shift[1], 5), round(w.to[2] + shift[2], 5)],
                ...(w.q ? { q: [...w.q] } : {}),
            };
        });
        const sampled = sampleEvery && wps[0].targets ? sampleJoints(wps, { every: sampleEvery }) : wps;
        const commands = [{ at: 0, verb: 'trajectory', frame: valid.execution.frame, waypoints: sampled }];
        for (const g of valid.execution.grips ?? []) {
            commands.push({ at: round((g.at ?? 0) / timeScale, 5), verb: 'grip', close: g.close === true });
        }
        commands.sort((a, b) => a.at - b.at);
        const dur = sampled.length ? sampled.at(-1).at : 0;
        return { skillId: valid.id, version: valid.version, args: bound, preconditions: valid.preconditions, commands, policyCalls: [], estimatedDurationS: dur };
    }

    if (valid.execution.kind === 'policy') {
        const dur = valid.metrics.meanDurationS ?? 5;
        return {
            skillId: valid.id,
            version: valid.version,
            args: bound,
            preconditions: valid.preconditions,
            commands: [],
            policyCalls: [{ at: 0, policyRef: valid.execution.policyRef, policyKind: valid.execution.policyKind, task: valid.execution.task ?? null, args: bound }],
            estimatedDurationS: round(dur / timeScale, 4),
        };
    }

    // Composite skill: expand each child sequentially.
    const commands = [], policyCalls = [];
    let cursor = 0;
    for (const step of valid.execution.steps) {
        const child = resolveRobotSkill(library, step.skillId, step.version ?? null);
        if (!child) throw Error(`skill ${valid.id}: missing child skill ${step.skillId}`);
        const plan = replayRobotSkill(child, { args: { ...bound, ...(step.args ?? {}) }, library, timeScale, offsetM: shift, sampleEvery, depth: depth + 1 });
        for (const c of plan.commands) commands.push({ ...c, at: round(c.at + cursor, 5), fromSkill: child.id });
        for (const p of plan.policyCalls) policyCalls.push({ ...p, at: round(p.at + cursor, 5), fromSkill: child.id });
        cursor += plan.estimatedDurationS + (finite(step.delayS) ? step.delayS / timeScale : 0);
    }
    return { skillId: valid.id, version: valid.version, args: bound, preconditions: valid.preconditions, commands, policyCalls, estimatedDurationS: round(cursor, 4) };
}

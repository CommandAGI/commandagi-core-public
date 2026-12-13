/**
 * SKILLS (docs/computer-use.md § skills and frozen chains): the repertoire of a symbolic agent. A skill is one folder with a
 * `skill.tsx`, or its `skill.py` or `skill.rs` (any SDK's `<skill>`); its name is its folder's name, and it is named by
 * its folder's address. What a skill may hold:
 *
 *   args       derived from its steps: every `{name}` a step reads that no earlier step binds with `as`. A model agent
 *              chooses the skill and gives these args as structured values (`play_skill { name, args }`); no code
 *              matches a person's words to a skill
 *   steps      what it does, in order. A step is exactly one of
 *                expr     an expression over the bindings (./expr.js)
 *                tool     one of CommandAGI's tools, called as the agent's principal (recorded and gated like any agent's)
 *                script   a code file beside the skill (.ts/.tsx/.js/.jsx/.py/.rs), run in the code sandbox with
 *                         `args` as its inputs; it declares a `<result value={…} />` (docs/code-sandbox.md)
 *                skill    another skill, by ref (a path relative to this skill's folder, or an address)
 *                see      a classical vision operation on an image file (./vision.js)
 *              and may bind its value with `as`. A step marked `always` runs even when an earlier step failed (it
 *              closes what was opened); a step that is not, does not run after a failure
 *   reply      what it says, with {bindings} filled in
 *
 * A skill holds no phrases and no utterance examples: free text is read only by a model agent with tools.
 * `buildRepertoire` admits a skill only when it reads and every skill it names is in the repertoire; a rejected skill
 * is listed with the reason and is never run. Pure.
 */
import { parseExpr, evaluate } from './expr.js';
import { SEE } from './vision.js';
import { resolveRef } from '../addresses.js';

export const SKILL_LIMITS = Object.freeze({ maxSteps: 64, maxDepth: 8, maxReply: 8000 });
export const STEP_KINDS = ['expr', 'tool', 'script', 'skill', 'see'];
const NAME = /^[a-z][a-z0-9_]*$/i;
const TOOL = /^[a-z][a-z0-9_]{0,63}$/;
const SCRIPT = /^\.\.?\/[A-Za-z0-9_.\/-]+\.(tsx?|jsx?|py|rs)$/;

/** A skill failed while it ran: the step and why. The turn ends failed; nothing after the step ran. */
export class SkillError extends Error {
    constructor(skill, step, why) { super(`${skill.name}, step ${step + 1}: ${why}`); this.skill = skill.address; this.step = step; }
}

const show = v => typeof v === 'string' ? v : JSON.stringify(v);
/** Read `{name}` and `{name.path}` in a text from the bindings. A text that is one `{name}` gives the value itself. */
export function fill(value, env) {
    if (typeof value === 'string') {
        const whole = /^\{([A-Za-z_][A-Za-z0-9_.]*)\}$/.exec(value);
        if (whole) return evaluate({ ref: whole[1].split('.') }, env);
        return value.replace(/\{([A-Za-z_][A-Za-z0-9_.]*)\}/g, (_, ref) => show(evaluate({ ref: ref.split('.') }, env)));
    }
    if (Array.isArray(value)) return value.map(v => fill(v, env));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, env)]));
    return value;
}

/**
 * A skill from the document its file declares (`skill.tsx`, `skill.py` or `skill.rs`). `address` is its folder's
 * address; `digest` the SHA-256 of its file's text (a trace names the skill it ran by both). Throws by name what does
 * not read.
 */
export function readSkill(doc, { address, digest = null }) {
    const name = address.replace(/\/+$/, '').split('/').pop();
    const where = `skill ${name}`;
    if (!doc || typeof doc !== 'object') throw Error(`${where} declares no <skill>`);
    const list = (v, max, what) => { const a = v ?? []; if (!Array.isArray(a)) throw Error(`${where}: ${what} is a list`); if (a.length > max) throw Error(`${where} has ${a.length} ${what} (the limit is ${max})`); return a; };
    const steps = list(doc.steps, SKILL_LIMITS.maxSteps, 'steps').map((s, i) => {
        const at = `${where}, step ${i + 1}`;
        const kinds = STEP_KINDS.filter(k => s[k] !== undefined);
        if (kinds.length !== 1) throw Error(`${at} is exactly one of ${STEP_KINDS.join(', ')}${kinds.length ? ` (it has ${kinds.join(' and ')})` : ''}`);
        const kind = kinds[0], out = { kind };
        if (s.as !== undefined) { if (!NAME.test(s.as) || s.as === 'it') throw Error(`${at}: as="${s.as}" is not a name`); out.as = s.as; }
        if (s.always === true) out.always = true;
        if (s.args !== undefined) { if (!s.args || typeof s.args !== 'object' || Array.isArray(s.args)) throw Error(`${at}: args is an object`); out.args = s.args; }
        if (kind === 'expr') { try { out.expr = parseExpr(s.expr); } catch (e) { throw Error(`${at}: ${e.message}`); } }
        else if (kind === 'tool') { if (!TOOL.test(s.tool)) throw Error(`${at}: tool="${s.tool}" is not a tool's name`); out.tool = s.tool; }
        else if (kind === 'script') { if (!SCRIPT.test(s.script)) throw Error(`${at}: script is a code file beside the skill ("./count.ts"), not ${JSON.stringify(s.script)}`); out.script = s.script; }
        else if (kind === 'skill') { try { out.skill = folderRef(address, s.skill); } catch (e) { throw Error(`${at}: skill="${s.skill}" is not a ref to a skill's folder (${e.message})`); } }
        else {
            if (!Object.prototype.hasOwnProperty.call(SEE, s.see)) throw Error(`${at}: see is one of ${Object.keys(SEE).join(', ')}, not "${s.see}"`);
            if (typeof s.image !== 'string' || !s.image) throw Error(`${at}: see="${s.see}" names its image (image="{file}")`);
            Object.assign(out, { see: s.see, image: s.image, ...(s.template ? { other: s.template } : {}), ...(s.against ? { other: s.against } : {}) });
        }
        for (const k of ['image', 'template', 'against']) if (kind !== 'see' && s[k] !== undefined) throw Error(`${at}: ${k} is for a see step`);
        return out;
    });
    const reply = doc.reply;
    if (reply !== undefined && (typeof reply !== 'string' || !reply)) throw Error(`${where}: its reply is text`);
    for (const k of ['phrases', 'examples', 'rules', 'facts', 'needs', 'gives', 'removes']) if (doc[k] !== undefined && !(Array.isArray(doc[k]) && !doc[k].length)) throw Error(`${where}: a skill holds no ${k}`);
    if (!steps.length) throw Error(`${where} holds nothing: no step`);
    return {
        name, address, digest, about: typeof doc.about === 'string' ? doc.about : '', origin: typeof doc.origin === 'string' ? doc.origin : null,
        args: argsOf(steps), steps, reply: reply ?? null,
    };
}
/** The names a skill's steps read that no earlier step binds: what a caller gives it. */
function argsOf(steps) {
    const bound = new Set(['thread']), out = [];
    const read = v => {
        if (typeof v === 'string') { for (const [, ref] of v.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)[A-Za-z0-9_.]*\}/g)) if (!bound.has(ref) && !out.includes(ref)) out.push(ref); }
        else if (Array.isArray(v)) v.forEach(read);
        else if (v && typeof v === 'object') Object.values(v).forEach(read);
    };
    for (const s of steps) {
        read(s.args ?? {});
        if (s.kind === 'see') { read(s.image); read(s.other); }
        if (s.kind === 'expr') for (const ref of refsIn(s.expr)) if (!bound.has(ref) && !out.includes(ref)) out.push(ref);
        if (s.as) bound.add(s.as);
    }
    return out;
}
const refsIn = e => !e || typeof e !== 'object' ? [] : Array.isArray(e) ? e.flatMap(refsIn) : e.ref ? [e.ref[0]] : Object.values(e).flatMap(refsIn);

function folderRef(skillAddress, ref) {
    if (typeof ref !== 'string' || !ref) throw Error('empty');
    // A ref is relative to the folder of the file that holds it: the skill's own folder.
    return resolveRef(`${skillAddress.replace(/\/+$/, '')}/skill.tsx`, ref).replace(/\/+$/, '');
}

/**
 * Run a skill with its args bound (and `context`: the bindings every skill has, such as `thread`): a generator that
 * yields what it needs done and what it did, and returns { reply, value, env }.
 *   yields { note }                                    a trace line (step, expr, see …)
 *          { do: 'tool', name, args }                  → { ok, value } | { ok: false, error }
 *          { do: 'script', skill, path, args }         → the same
 *          { do: 'image', path }                       → { ok, image } | { ok: false, error }
 * A step that fails ends the skill with a SkillError: no later step runs but those marked `always`, and nothing is retried.
 */
export function* runSkill(repertoire, skill, args, context = {}, depth = 0) {
    if (depth > SKILL_LIMITS.maxDepth) throw new SkillError(skill, 0, `skills nest more than ${SKILL_LIMITS.maxDepth} deep`);
    const env = { ...context, ...args };
    let value;
    yield { note: { step: 'skill', skill: skill.name, address: skill.address, ...(skill.digest ? { sha256: skill.digest } : {}), args } };
    let failure = null;
    for (let i = 0; i < skill.steps.length; i++) {
        if (failure && !skill.steps[i].always) continue;
        try { yield* step(i); }
        catch (e) {
            if (!(e instanceof SkillError)) throw e;
            // A failure of an `always` step after another failure is said, and the first failure stays the skill's.
            if (failure) yield { note: { step: 'failed', skill: skill.address, at: i + 1, why: e.message } };
            else failure = e;
        }
    }
    if (failure) throw failure;
    function* step(i) {
        const s = skill.steps[i];
        const failed = why => new SkillError(skill, i, why);
        let args;
        try { args = fill(s.args ?? {}, env); } catch (e) { throw failed(e.message); }
        if (s.kind === 'expr') {
            try { value = evaluate(s.expr, env); } catch (e) { throw failed(e.message); }
        }
        else if (s.kind === 'tool' || s.kind === 'script') {
            const r = yield s.kind === 'tool' ? { do: 'tool', name: s.tool, args } : { do: 'script', skill: skill.address, path: s.script, args };
            if (!r?.ok) throw failed(`${s.kind === 'tool' ? s.tool : s.script} failed: ${r?.error ?? 'no answer'}`);
            value = r.value;
        }
        else if (s.kind === 'skill') {
            const sub = repertoire.byAddress.get(s.skill);
            if (!sub) throw failed(`no skill ${s.skill} in the repertoire`);
            const missing = sub.args.filter(k => args[k] === undefined);
            if (missing.length) throw failed(`${sub.name} needs ${missing.map(k => `{${k}}`).join(', ')} in args`);
            const out = yield* runSkill(repertoire, sub, args, context, depth + 1);
            value = out.value ?? out.reply;
        }
        else {
            const images = [];
            for (const ref of [s.image, s.other].filter(Boolean)) {
                let path;
                try { path = fill(ref, env); } catch (e) { throw failed(e.message); }
                const r = yield { do: 'image', path };
                if (!r?.ok) throw failed(`${path} could not be seen: ${r?.error ?? 'no answer'}`);
                images.push(r.image);
            }
            try { value = SEE[s.see](images[0], args, images[1]); } catch (e) { throw failed(e.message); }
            yield { note: { step: 'see', op: s.see, image: { width: images[0].width, height: images[0].height }, result: value } };
        }
        if (s.as) env[s.as] = value;
        if (s.kind === 'expr') yield { note: { step: 'expr', ...(s.as ? { as: s.as } : {}), result: value } };
    }
    let reply;
    try { reply = skill.reply !== null ? fill(skill.reply, env) : value === undefined ? `${skill.name}: done.` : show(value); } catch (e) { throw new SkillError(skill, skill.steps.length, `its reply: ${e.message}`); }
    return { reply: show(reply).slice(0, SKILL_LIMITS.maxReply), value, env };
}

/**
 * The repertoire of the skills read along a search path: `read` is [{ skill }] | [{ address, problem }] in the order
 * found (nearest folder first). → { skills, byAddress, rejected: [{ address, name, reason }] }.
 */
export function buildRepertoire(read) {
    const rejected = read.filter(r => !r.skill).map(r => ({ address: r.address, name: r.address.split('/').pop(), reason: r.problem }));
    let skills = read.filter(r => r.skill).map(r => r.skill);
    // Dropping a skill may leave another naming a skill that is gone, so the check runs until none is dropped.
    for (let changed = true; changed;) {
        changed = false;
        const byAddress = new Map(skills.map(s => [s.address, s]));
        for (const s of skills) {
            const gone = s.steps.find(x => x.kind === 'skill' && !byAddress.has(x.skill));
            if (!gone) continue;
            rejected.push({ address: s.address, name: s.name, reason: `step names skill ${gone.skill}, which is not in the repertoire` });
            skills = skills.filter(x => x !== s);
            changed = true;
            break;
        }
    }
    return { skills, byAddress: new Map(skills.map(s => [s.address, s])), rejected };
}

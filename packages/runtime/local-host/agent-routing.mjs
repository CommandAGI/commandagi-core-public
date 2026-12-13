/**
 * THE POOL OF EXPERIENCE ON THIS HOST (docs/agent-routing.md): the host side of packages/domain/world/agent-routing.js.
 * The ratings are the truth: `rated` events of the threads' `tasks` streams. The pool is learned from them as they
 * come and is kept in `<user level>/agent-routing/pool.json`, written after each rating. A host that lost the file
 * starts from the inherited knowledge — its priors and its published observations — and learns again (`rebuild` reads
 * every rating back). The thread-tasks loop asks `choose` for the member that takes a task; `choose` reads memory only,
 * so a round never waits on a file or a cost reading. The knowledge of the thread's own folder is laid over the
 * inherited one for that thread's tasks, and never changes the pool every thread learns into. Splitting and merging
 * cells (`maintain`) runs a number of ratings apart, off the round.
 */
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { createPool, observe, route, maintain, describePool, configKey, ratingRecord, mergeRoutingKnowledge, applyKnowledge, poolWithKnowledge, auditedConfig, memberKey, statedCosts, embedTask, sameEmbedding, IMPORTANCE, CELLS, DIM } from '../../domain/world/agent-routing.js';

/** Ratings between two runs of the cells' maintenance. */
export const MAINTAIN_EVERY = 50;
/** How long the cost per task of a member, as `GET /agents/cost` gives it, is kept before it is read again. */
export const COSTS_TTL_MS = 10 * 60_000;
/** How long the knowledge documents read for a folder are kept before they are read again. */
export const KNOWLEDGE_TTL_MS = 60_000;
const EMPTY_KNOWLEDGE = Object.freeze({ priors: [], rules: [], prices: [], observations: [] });

/**
 * `costs`: () → { <member id>: USD a task costs it, or null } (the host's cost reading); `knowledge(folder)` →
 * { inherited, local }: the layers every task inherits (global, the account chain, the user level) and the layers the
 * thread's own folder adds, broad → local (`docs/agent-routing.md` § knowledge and its layers); `vectorizer`: the
 * vectorizer the pool's centroids are made with — `{ embedding, embed }`, and, when it learns its weights from the
 * ratings, `fit(abouts)` and `from(marker)` (scripts/agents/embed-learned.mjs is one); `now`: the clock.
 */
export function createRouting({ dirs, costs = async () => ({}), knowledge = async () => ({ inherited: [], local: [] }), vectorizer: named = null, now = () => Date.now(), log = () => { } }) {
    const file = path.join(dirs.user, 'agent-routing', 'pool.json');
    let vectorizer = named ?? { embedding: embedTask.embedding, embed: embedTask };
    let pool = null, loading = null, saving = Promise.resolve(), maintaining = null, sinceMaintain = 0, knowledgeOf = { priors: [], rules: [], prices: [], observations: [] };
    let costOf = {}, costsAt = -Infinity, costsReading = null, inheritedRead = false;
    const last = new Map(); // task address → how it was routed (for the claim's record)
    const locals = new Map(); // folder → { at, knowledge }

    /** The pool kept from the last run, or a new one seeded from the inherited knowledge ({ inherited: true }). */
    const load = async () => {
        try {
            const p = JSON.parse(await readFile(file, 'utf8'));
            if (p?.dim === DIM && p.cells?.length === CELLS) {
                // A pool's centroids are only meaningful to the vectorizer that made them: restore that one from the
                // pool's own marker, or read the pool only when it names the vectorizer this host runs.
                const restored = vectorizer.from?.(p.embedding) ?? null;
                if (restored) { vectorizer = restored; return { pool: p, inherited: false }; }
                if (sameEmbedding(p.embedding, vectorizer.embedding)) return { pool: p, inherited: false };
                log(`[agent-routing] ${file} was made with ${p.embedding?.name ?? 'a vectorizer this build does not know'}; starting from the knowledge (rebuild learns the ratings again)`);
            }
            else log(`[agent-routing] ${file} does not fit this build; starting from the knowledge`);
        }
        catch (e) { if (e.code !== 'ENOENT') log(`[agent-routing] ${file}: ${e.message}; starting from the knowledge`); }
        return { pool: createPool(knowledgeOf, { embed: vectorizer.embed }), inherited: true };
    };
    /**
     * The knowledge a thread's folder adds to what every task inherits, read again when old: a folder's document lands
     * without restarting the host, and a round never waits on it (a failure keeps the last reading).
     */
    const localKnowledge = async folder => {
        const key = folder ?? '';
        const held = locals.get(key);
        if (held && now() - held.at < KNOWLEDGE_TTL_MS) return held.knowledge;
        let read = null;
        try { read = await knowledge(folder ?? null); }
        catch (e) { log(`[agent-routing] knowledge of ${folder ?? 'the host'}: ${e.message}`); }
        const local = mergeRoutingKnowledge(...(read?.local ?? []).filter(Boolean));
        if (read) { locals.set(key, { at: now(), knowledge: local }); return local; }
        return held?.knowledge ?? local;
    };
    const save = () => {
        saving = saving.then(async () => {
            await mkdir(path.dirname(file), { recursive: true });
            await writeFile(`${file}.tmp`, JSON.stringify(pool));
            await rename(`${file}.tmp`, file);
        }).catch(e => log(`[agent-routing] ${file}: ${e.message}`));
        return saving;
    };
    /**
     * The pool is in memory (read once, seeded from the inherited knowledge when there is no kept one: its priors and
     * its published observations count once, not once per start). The cost reading is asked in the background when it
     * is old, and so is the knowledge of the caller's `folder`; a round never waits for either.
     */
    async function ready(folder = null) {
        if (!pool) {
            if (!inheritedRead) {
                const read = await knowledge(null).catch(e => { log(`[agent-routing] knowledge: ${e.message}`); return null; });
                knowledgeOf = mergeRoutingKnowledge(...(read?.inherited ?? []).filter(Boolean));
                inheritedRead = true;
            }
            const kept = await (loading ??= load());
            pool = kept.pool;
            // A kept pool already counted the observations it was created from; only its priors follow new knowledge.
            if (!kept.inherited) applyKnowledge(pool, knowledgeOf, { observations: false, embed: vectorizer.embed });
            else await save();
        }
        if (folder) await localKnowledge(folder);
        if (now() - costsAt > COSTS_TTL_MS && !costsReading) {
            costsReading = Promise.resolve(costs()).then(c => { costOf = c ?? {}; costsAt = now(); }).catch(e => log(`[agent-routing] costs: ${e.message}`)).finally(() => { costsReading = null; });
        }
        return pool;
    }

    /**
     * What is in force in `folder`: the inherited knowledge with the folder's laid over it. The pool already counted
     * the inherited observations, so only the folder's own are laid on; the priors are re-applied whole, which is what
     * a folder's entry replacing an inherited one means. `prices`: the costs the merged knowledge states. Memory only.
     */
    const inForce = folder => {
        const local = locals.get(folder ?? '')?.knowledge ?? EMPTY_KNOWLEDGE;
        const merged = mergeRoutingKnowledge(knowledgeOf, local);
        return { rules: merged.rules, prices: statedCosts(merged), pool: poolWithKnowledge(pool, local.priors?.length || local.observations?.length ? { priors: merged.priors, observations: local.observations } : null, { embed: vectorizer.embed }) };
    };

    return {
        ready,
        /**
         * The member of `members` that should take `task` (the task loop's view of it): its id, null when the pool has no
         * opinion, or `{ refused }` when a routing rule denies every member — the loop then leaves the task to wait for a
         * member a rule allows. `folder`: the thread's, whose knowledge the routing lays over the inherited one. Memory
         * only: ready() came first.
         */
        choose(task, members, folder = null) {
            if (!pool) return null;
            const ms = members.map(m => ({ id: m.id, config: configKey(m), model: m.model ?? null, channel: m.via ? 'api' : 'cli' }));
            const priced = {};
            for (const m of members) if (typeof costOf[m.id] === 'number') priced[configKey(m)] = costOf[m.id];
            const { rules, prices, pool: inFolder } = inForce(folder);
            const r = route(inFolder, { title: task.title, text: task.excerpt ?? '', labels: task.labels ?? [], importance: task.importance ?? IMPORTANCE[task.priority ?? 'none'] }, ms, { costs: priced, prices, now: now(), rules, embed: vectorizer.embed });
            last.set(task.address, {
                member: r.member, cell: r.cell, region: r.region, sim: +r.sim.toFixed(3), audited: r.audited,
                ...(r.refused ? { refusedBy: r.refusedBy } : {}),
                ranked: r.ranked.map(x => ({ member: x.member, config: x.config, quality: +x.quality.toFixed(3), prior: +x.prior.toFixed(3), bonus: +x.bonus.toFixed(3), cost: +x.cost.toFixed(4), score: +x.score.toFixed(3) })),
            });
            return r.refused ? { refused: `a routing rule denies every free member (${r.refusedBy.map(d => `${d.member}: ${d.rules.join(', ')}`).join('; ')})` } : r.member;
        },
        /** How a task was routed by the last `choose` (the claim records it), once. */
        routed(address) {
            const r = last.get(address) ?? null;
            last.delete(address);
            return r;
        },
        /** Learn a rating (checked); the pool is saved, and every MAINTAIN_EVERY ratings the cells are split and merged. */
        async observe(rating) {
            await ready();
            const r = ratingRecord(rating);
            const cell = observe(pool, r, { now: now(), embed: vectorizer.embed });
            if (++sinceMaintain >= MAINTAIN_EVERY) {
                sinceMaintain = 0;
                maintaining = new Promise(resolve => setImmediate(() => { try { const m = maintain(pool); if (m.merged || m.split) log(`[agent-routing] cells: ${m.merged} merged, ${m.split} split`); } catch (e) { log(`[agent-routing] maintain: ${e.message}`); } resolve(); }));
            }
            await save();
            return { cell };
        },
        /**
         * Whether a member's branch is audited under the hard rules the knowledge in force in `folder` carries: an
         * uncensored model's every branch is (docs/agent-routing.md § hard rules). Memory only.
         */
        audits(member, folder = null) {
            return auditedConfig(inForce(folder).rules, memberKey({ config: configKey(member), model: member.model ?? null, channel: member.via ? 'api' : 'cli' }));
        },
        /**
         * Start again from the knowledge's priors and observations and learn `ratings` (every `rated` event, oldest
         * first). A vectorizer that learns is fitted from these ratings first, and the pool records the weights that made
         * it, so a host that starts again restores them.
         */
        async rebuild(ratings) {
            if (typeof vectorizer.fit === 'function') vectorizer = vectorizer.fit(ratings.map(r => r.about ?? {}));
            pool = createPool(knowledgeOf, { embed: vectorizer.embed });
            for (const r of ratings) observe(pool, ratingRecord(r), { now: Date.parse(r.at ?? '') || now(), embed: vectorizer.embed });
            maintain(pool);
            await save();
            return describePool(pool, { now: now() });
        },
        async describe() { await ready(); return describePool(pool, { now: now() }); },
        /** For tests: wait for the saves and the maintenance in flight. */
        async settled() { await maintaining; await saving; },
        file,
    };
}

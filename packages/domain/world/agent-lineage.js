/**
 * Agent lineage as a tree (docs/agents.md): harness → its base instances → their forks → forks of forks.
 *
 * A harness runs agents; a base instance has no parent and names its harness; every other instance is a fork that
 * names its parent (`parentId`; null: a fork of its `base`). The agents view draws this tree per harness.
 *
 * Pure: the shipped files give the harnesses and bases, the platform gives the account's instances.
 */

/**
 * @typedef {{ id: string, kind?: string, label?: string, runs?: string[] }} Harness
 * @typedef {{ id: string, harness: string, name?: string, model?: string | null }} Base
 * @typedef {{ id: string, name?: string, harness: string, base: string, parentId?: string | null }} Instance
 * @typedef {{ instance: Instance, forks: Fork[] }} Fork
 * @typedef {{ harness: Harness, bases: { base: Base, forks: Fork[] }[], loose: Fork[] }} HarnessTree
 */

/**
 * The tree per harness, in the order the harnesses are given (a harness only the instances name comes last).
 * A fork whose parent is not listed (another account's agent) hangs under its base. An instance whose base is not
 * listed, or whose parents loop, is `loose` under its harness, at the end: it is shown, never dropped.
 * @param {Harness[]} harnesses @param {Base[]} bases @param {Instance[]} instances @returns {HarnessTree[]}
 */
export function lineageTree(harnesses, bases, instances = []) {
    const byId = new Map(instances.map(i => [i.id, i]));
    const children = new Map();
    const baseIds = new Set(bases.map(b => b.id));
    /** The place an instance hangs: its parent's id, `base:<id>`, or null (loose). */
    const placeOf = i => (i.parentId && byId.has(i.parentId) ? i.parentId : baseIds.has(i.base) ? `base:${i.base}` : null);
    for (const i of instances) {
        const at = placeOf(i);
        if (at)
            (children.get(at) ?? children.set(at, []).get(at)).push(i);
    }
    const placed = new Set();
    const grow = (key, seen) => (children.get(key) ?? []).filter(i => !seen.has(i.id)).map(i => {
        placed.add(i.id);
        return { instance: i, forks: grow(i.id, new Set([...seen, i.id])) };
    });
    const all = [...harnesses];
    for (const i of instances)
        if (!all.some(h => h.id === i.harness))
            all.push({ id: i.harness, label: i.harness });
    const trees = all.map(harness => ({
        harness,
        bases: bases.filter(b => b.harness === harness.id).map(base => ({ base, forks: grow(`base:${base.id}`, new Set()) })),
        loose: [],
    }));
    for (const i of instances)
        if (!placed.has(i.id)) {
            placed.add(i.id);
            trees.find(t => t.harness.id === i.harness).loose.push({ instance: i, forks: [] });
        }
    return trees;
}

/** How many instances a tree node holds below it (its forks, their forks …). */
export const forkCount = forks => forks.reduce((n, f) => n + 1 + forkCount(f.forks), 0);

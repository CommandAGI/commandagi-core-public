/**
 * What a run's agent members are called (docs/agents.md § files): the `name` an agent's own agent.tsx gives
 * (`<agent name="A1" />`, the file its membership names, runs.js MEMBERSHIP_FIELDS `file`), else the name this
 * computer's agent list gives it (`agents.list()`: an instance's or a program's `label`). A member none of them names
 * keeps its id; the caller says so. Until 2026-11-24 a thread named every agent that is not a writer by its id ("a1",
 * "claude").
 */
import { joinsOf } from '../../domain/world/runs.js';
import { staticElements } from '../../domain/document/code/jsx-source.ts';

/** The name an agent.tsx gives its agent, or null. */
export function agentFileName(text) {
    let name;
    try {
        name = staticElements(String(text ?? '')).find(e => e.tag === 'agent')?.props.name;
    }
    catch {
        return null;
    }
    return typeof name === 'string' && name.trim() ? name.trim() : null;
}

/**
 * Each agent member's name, id → name, for the members.jsonl `records`. `read(address)` → the file's text or null;
 * `listed`: what `agents.list()` answered (or null); `skip(id)`: a member named another way (a writer).
 */
export async function memberNames(records, { read, listed = null, skip = () => false }) {
    const joins = joinsOf(records).filter(m => m.kind === 'agent' && !skip(m.id));
    const byId = new Map([...(listed?.instances ?? []), ...(listed?.programs ?? [])].filter(c => typeof c?.label === 'string' && c.label).map(c => [c.id, c.label]));
    const named = await Promise.all(joins.map(async m => {
        const text = typeof m.file === 'string' ? await Promise.resolve(read(m.file)).catch(() => null) : null;
        return [m.id, (text ? agentFileName(text) : null) ?? byId.get(m.id) ?? null];
    }));
    return new Map(named.filter(([, n]) => n));
}

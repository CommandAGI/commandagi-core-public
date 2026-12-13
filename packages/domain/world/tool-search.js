/**
 * Keyword search over a tool catalog: how an agent finds a tool it was not shown (`search_tools`). The api Worker
 * searches its catalog with it (agent/tool-tiers.ts) and the local host searches its own (local-host/mcp.mjs), so a
 * declared operation is found the same way in both (docs/operations-and-tools.md § the agent). Pure.
 *
 * The score is a cheap word overlap with the name and the description: a word in the name counts 5, a word only in
 * the description 1. Ties keep the catalog's order. Each result names the tool, its first sentence, its arguments and
 * the ones it requires, so the agent can call it by name.
 */
export function searchToolCatalog(tools, query, { limit = 12, exclude = new Set(), tierOf = () => 'sdk' } = {}) {
    const terms = String(query ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1);
    const scored = tools.filter(t => !exclude.has(t.name)).map(t => {
        const name = t.name.toLowerCase(), hay = `${name} ${t.description}`.toLowerCase();
        let score = 0;
        for (const term of terms)
            if (name.includes(term))
                score += 5;
            else if (hay.includes(term))
                score += 1;
        return { t, score };
    });
    return scored
        .filter(s => terms.length === 0 || s.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(({ t }) => ({ name: t.name, tier: tierOf(t.name), summary: t.description.split('. ')[0], argKeys: Object.keys(t.inputSchema?.properties ?? {}), required: t.inputSchema?.required ?? [] }));
}

/**
 * THE TASKS A docs/next.md SECTION BECOMES (docs/research/agent-productivity.md § task sizing; the host's supervisor,
 * `packages/runtime/local-host/agent-supervisor.mjs`, issues them, and `scripts/agents/task-sizing.mjs --plan` prints
 * them). Pure: the Markdown in, the tasks out. A **section is no longer a task**: its open bold items are grouped —
 * the items that name a common file together, and at most `maxItems` items per task, because a pass costs about the
 * same for one item as for four. The section heading is each task's context, never a task of its own.
 *
 * An item is a top-level list line that opens with a bold title (the supervisor's own unit: it issues a pass while a
 * section still lists two or more open bold items). The key is that title, which a pass keeps while it rewrites the
 * item's tail ("Not done: …", "waiting on …"), so the same item is found before and after. An item with no bold title
 * is not counted (a floor on every count); its section still enters the plan as context.
 */

/**
 * docs/next.md's items, in file order: [{ section, key, id, text, bold }]. `id` is unique in the file, so two items
 * with one title in a section are told apart.
 */
export function nextItems(markdown) {
    const out = [], seen = new Map();
    let section = null, cur = null;
    const push = () => {
        if (!cur) return;
        const { section: s, bold, text } = cur; cur = null;
        const key = bold.replace(/\s+/g, ' ').trim().toLowerCase();
        const base = `${s}\u0000${key}`, n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        out.push({ section: s, key, id: n > 1 ? `${base}\u0000${n}` : base, text: text.replace(/\s+/g, ' ').trim(), bold });
    };
    for (const line of markdown.split('\n')) {
        const h = line.match(/^##\s+(.*)$/);
        if (h) { push(); section = h[1].trim(); continue; }
        const m = section === null ? null : line.match(/^(?:[-*]|\d+\.)\s+\*\*(.+?)\*\*(.*)$/);
        if (m) { push(); cur = { section, bold: m[1], text: m[1] + m[2] }; continue; }
        // A wrapped tail is indented; a line at column 0 starts a paragraph and ends the item.
        if (cur && /^\s+\S/.test(line)) cur.text += ` ${line.trim()}`;
        else if (cur && line.trim()) push();
    }
    push();
    return out;
}

/** A path word in an item: `task-loop.mjs`, `docs/next.md`, `packages/runtime/local-host/`. */
const PATH_WORD = /^[\w@./-]+\.(?:m?js|jsx|tsx?|py|rs|md|json|jsonl|css|html|toml|ya?ml|csv|txt|sh|tsx)$|^[\w@.-]+\/[\w@./-]+$/;
/** An item that says it is closed (the words a "what is left" section writes when it closes one). */
const CLOSED = /\(closed|—\s*closed|closed 20\d\d-|done 20\d\d-|Done 20\d\d-/i;

/** The open items of one section's text: [{ text, title, files }] (`files`: the paths it names). */
export function openItems(sectionText) {
    return nextItems(`## section\n${sectionText}`)
        .map(({ text, bold }) => ({
            text, title: bold,
            files: [...new Set([...text.matchAll(/`([^`]+)`/g)].map(m => m[1].trim()).filter(p => PATH_WORD.test(p)))],
        }))
        .filter(item => !CLOSED.test(item.text));
}

/** The text of one section: its heading line (a `title` that is part of it) to the next heading of the same level. */
export function sectionText(markdown, title) {
    const lines = markdown.split('\n');
    const at = lines.findIndex(l => /^##\s/.test(l) && l.slice(3).includes(title));
    if (at < 0) return null;
    let end = lines.length;
    for (let i = at + 1; i < lines.length; i++) if (/^##\s/.test(lines[i])) { end = i; break; }
    return lines.slice(at + 1, end).join('\n');
}

/**
 * The tasks a section becomes under the chosen sizing policy: one task per group of open items that name a common
 * file; items that name no file go in the section's order; every task holds at most `maxItems` items. The section is
 * each task's context, never a task of its own. → { title, items (the count), groups: [{ title, items, files }] }, or
 * null when there is no such section.
 */
export function planSection(markdown, title, { maxItems = 4 } = {}) {
    const text = sectionText(markdown, title);
    if (text === null) return null;
    const items = openItems(text);
    const parent = items.map((_, i) => i);
    const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
    const union = (a, b) => { const [x, y] = [find(a), find(b)]; if (x !== y) parent[x] = y; };
    const byFile = new Map();
    items.forEach((item, i) => { for (const file of item.files) { if (byFile.has(file)) union(i, byFile.get(file)); else byFile.set(file, i); } });
    const groups = new Map();
    items.forEach((item, i) => {
        const k = item.files.length ? `f${find(i)}` : 'prose';
        if (!groups.has(k)) groups.set(k, { title: item.title, items: [], files: new Set() });
        const g = groups.get(k);
        g.items.push(item.text);
        for (const f of item.files) g.files.add(f);
    });
    // Pack neighbouring groups into one task up to `maxItems`: a file-related group stays whole, and the items that
    // name no file (most of them) fill the rest of the task instead of each paying its own pass's fixed cost.
    const tasks = [];
    const push = cur => { if (cur.items.length) tasks.push({ title: cur.title, items: cur.items, files: [...cur.files] }); };
    let cur = { items: [], files: new Set(), title: null };
    for (const g of groups.values()) {
        if (g.items.length > maxItems) {
            push(cur); cur = { items: [], files: new Set(), title: null };
            for (let i = 0; i < g.items.length; i += maxItems) tasks.push({ title: g.items[i].replace(/\*\*/g, '').slice(0, 70), items: g.items.slice(i, i + maxItems), files: [...g.files] });
            continue;
        }
        if (cur.items.length + g.items.length > maxItems) { push(cur); cur = { items: [], files: new Set(), title: null }; }
        cur.title ??= g.items[0].replace(/\*\*/g, '').slice(0, 70);
        cur.items.push(...g.items);
        for (const f of g.files) cur.files.add(f);
    }
    push(cur);
    return { title, items: items.length, groups: tasks };
}

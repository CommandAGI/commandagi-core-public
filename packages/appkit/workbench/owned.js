/**
 * Files a document owns (docs/formats.md): files in the `<stem>.assets/` folder beside it that the document names by
 * relative path (a `$file` reference, an image path in a document, any JSON string that is such a path). When a save
 * stops naming one, it is deleted (this closed the known limit "files an older save owned are not deleted"). Pure;
 * the caller reads and deletes.
 *
 * A document in code (`.3d.tsx`, docs/formats.md § a 3D document in code) holds no JSON: its data files are the
 * `<stem>.assets/…` string literals in its source, so the same sweep reads them there.
 *
 * Only a path inside `<stem>.assets/` that the PREVIOUS version named is a candidate. A file the document does not own
 * (`../media/take-3.mp4`, a photo beside it) or never named (dropped in by a person) is never touched. Two documents
 * with the same stem share the folder, so a file either one still names is kept.
 */

/** A document whose source is code: its strings, not its JSON values, name its data files. */
const CODE_DOCUMENT = /\.(tsx|jsx|ts|js|mjs|cjs|py|rs)$/i;
const CODE_LANGUAGE = 'tsx|jsx|ts|js|mjs|cjs|py|rs';

/** `Plan.json` → `Plan.assets`; `Scan.3d.tsx` → `Scan.assets` (a document in code carries its kind and its language in
 *  its name, so both extensions go). A dotted name that is not code (`Report 2026.01.json`) keeps its stem whole. */
export function assetsDirOf(name) {
    const base = String(name).split('/').pop();
    const code = new RegExp(`^(.+)\\.[^./]+\\.(?:${CODE_LANGUAGE})$`, 'i').exec(base);
    const dot = base.lastIndexOf('.');
    const stem = code ? code[1] : dot > 0 ? base.slice(0, dot) : base;
    return `${stem || 'document'}.assets`;
}

/**
 * Every path under `<stem>.assets/` that the document `bytes` names — a JSON string value, or a string literal of a
 * document in code — or null when it is neither.
 */
export function ownedReferences(bytes, name) {
    const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        value = undefined;
    }
    if (value === undefined && !CODE_DOCUMENT.test(String(name).split('/').pop()))
        return null;
    const prefix = assetsDirOf(name) + '/', out = new Set();
    const add = v => {
        if (v.startsWith(prefix) && v.length > prefix.length && !v.split('/').some(s => s === '' || s === '.' || s === '..'))
            out.add(v);
    };
    if (value === undefined) {
        // A string literal in a code document: `{ $file: "Part.assets/feat/positions.f64" }`. A template literal's
        // `${…}` is not decoded; it names no path of a data file until it is one, and that is not a save's guess.
        for (const m of text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/g))
            if (!m[2].includes('${'))
                add(m[2]);
        return out;
    }
    const walk = (v, depth) => {
        if (depth > 256 || v === null)
            return;
        if (typeof v === 'string') {
            add(v);
            return;
        }
        if (typeof v !== 'object')
            return;
        for (const x of Array.isArray(v) ? v : Object.values(v))
            walk(x, depth + 1);
    };
    walk(value, 0);
    return out;
}

/**
 * The owned files a save dropped: named by `before`, not by `after`, nor by another document sharing the folder
 * (`others`: [{ name, bytes }]). Paths are relative to the documents' folder, sorted. If either version is neither
 * JSON nor a code document, nothing is stale (no guessing).
 */
export function staleOwnedFiles({ name, before, after, others = [] }) {
    const was = before ? ownedReferences(before, name) : null, now = ownedReferences(after, name);
    if (!was || !now)
        return [];
    const kept = new Set(now);
    // A sibling that names nothing (a photo beside the document) keeps nothing, and a code document's data files are
    // its literals: either way the folder is swept by what each document says it names.
    for (const o of others)
        if (o.name !== name && assetsDirOf(o.name) === assetsDirOf(name))
            for (const p of ownedReferences(o.bytes, o.name) ?? [])
                kept.add(p);
    return [...was].filter(p => !kept.has(p)).sort();
}

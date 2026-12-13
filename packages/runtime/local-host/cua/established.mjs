import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';

/** Freeze a balanced subset before model calls; no outcome participates in selection. */
export function selectGrounding(samples) {
    const ids = new Set(), groups = new Map();
    for (const sample of samples) {
        if (!sample.id || ids.has(sample.id)) throw Error(`missing or duplicate sample id: ${sample.id}`);
        ids.add(sample.id);
        const group = `${sample.application}/${sample.ui_type}`;
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(sample);
    }
    const rank = s => createHash('sha256').update(`commandagi-established-52:${s.id}`).digest('hex');
    return [...groups.keys()].sort().map(k => groups.get(k).sort((a, b) => rank(a).localeCompare(rank(b)))[0]);
}

/** The OCR of a frozen frame, as the live driver reads one (`cua/computer.mjs`): tesseract `tsv` words with boxes. */
function ocrWords(png, tesseract) {
    return new Promise((resolve) => {
        const p = execFile(tesseract, ['stdin', 'stdout', 'tsv'], { maxBuffer: 1 << 24, encoding: 'utf8' }, (err, out) => {
            if (err)
                return resolve({ items: [], text: '', ocrProblem: `${tesseract}: ${err.message.slice(0, 200)}` });
            const items = [];
            for (const line of out.split('\n').slice(1)) {
                const c = line.split('\t');
                if (c.length < 12 || !c[11]?.trim() || Number(c[10]) < 40)
                    continue;
                items.push({ id: `w-${items.length + 1}`, role: 'text', name: c[11].trim(), box: [Number(c[6]), Number(c[7]), Number(c[8]), Number(c[9])] });
            }
            resolve({ items, text: items.map(i => i.name).join(' ') });
        });
        p.stdin.end(Buffer.from(png, 'base64'));
    });
}

/**
 * A static benchmark image is an observation, never a desktop or a successful action receipt.
 *
 * `a11y` asks for the accessibility tree the live driver reads first, and `ocr` for its fallback: a frozen image has
 * no tree, so an a11y read returns none and OCR supplies the words and their boxes, exactly as `openComputer`'s
 * observe does when its tree is empty. Both are off by default: the eval then sees pixels and nothing else.
 */
export function groundingComputer(sample, png, { a11y = false, ocr = false, tesseract = 'tesseract' } = {}) {
    const actions = [], observations = [];
    const [width, height] = sample.img_size;
    const frame = { id: 'grounding', width, height };
    // The frame never changes, so the words are read once however often a harness asks (the router re-reads to verify).
    let words = null;
    const computer = {
        session: { frame },
        screenshot: async () => ({ ...frame, png }),
        observe: async () => {
            const out = { source: 'screenshot', items: [], text: '' };
            if (a11y)
                out.atspiProblem = 'no accessibility tree: the sample is a frozen screenshot, not a live desktop';
            if (ocr) {
                words ??= await ocrWords(png, tesseract);
                Object.assign(out, structuredClone(words), { source: words.ocrProblem ? 'none' : 'ocr' });
            }
            observations.push({ source: out.source, items: out.items.length, text: out.text.length });
            return out;
        },
        act: async action => {
            const list = Array.isArray(action) ? action : [action];
            if (list.some(a => !['click', 'double_click', 'triple_click'].includes(a.verb))) throw Error('grounding accepts only a click');
            actions.push(...structuredClone(list));
            return { status: 'recorded', changed: false, frame, png };
        }
    };
    return { computer, actions, observations };
}

/** Hits by one attribute of the samples (application, ui_type): the board's own breakdown. */
export function accuracyBy(rows, key) {
    const groups = new Map();
    for (const row of rows) {
        const k = row[key] ?? 'unknown';
        const g = groups.get(k) ?? { total: 0, hits: 0 };
        g.total++;
        if (row.ok)
            g.hits++;
        groups.set(k, g);
    }
    return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([k, g]) => [k, { ...g, accuracy: g.hits / g.total }]));
}

/** Match upstream's inclusive pixel xyxy test; the first prediction is the one scored. */
export function scoreGrounding(sample, actions) {
    const a = actions[0];
    const point = ['click', 'double_click', 'triple_click'].includes(a?.verb) && Number.isFinite(a.x) && Number.isFinite(a.y) ? [a.x, a.y] : null;
    const [x1, y1, x2, y2] = sample.bbox;
    return { point, ok: !!point && point[0] >= x1 && point[0] <= x2 && point[1] >= y1 && point[1] <= y2 };
}

import { clip, clocked, fnv32, json } from './text.js';

/**
 * The Harmonized Tariff Schedule of the United States, from the USITC's published REST service (hts.usitc.gov/reststop,
 * docs/sources.md § usitc-hts), keyless. One read asks for the release list (which revision is current and when it
 * starts) and one `exportList` range of lines, `from` to `to` (a range is a chapter at most: `7600` to `7700`, or chapter
 * 99's subchapter III, `9903` to `9904`). One `tariff.hts.line` per line that has a number, `at` the day the current
 * revision starts, `about` `hts:<number>`; a line a revision changes is a new key. Only structured fields are read: the
 * rate columns, the units, and each footnote with its columns and type. The schedule's free text is kept and never read.
 */
const ISO_DAY = (us) => {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(us ?? ''));
    return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
};
const NUMBER = /^\d{4}(\.\d{2}){0,3}$/;

export default {
    id: 'usitc-hts',
    describe: 'US Harmonized Tariff Schedule lines (USITC REST export): rates, units, footnotes of one range of chapters; keyless',
    classes: ['tariff.hts.line'],
    terms: 'usitc',
    needs: [],
    optional: [],
    minEvery: '1d',
    // The service publishes no limit; one request a second (a gap, so a read of two requests fits) is far under what its own web page asks of a browser.
    rate: { by: 'usitc-hts', every: '1s' },
    params: { from: 'string?', to: 'string?' },
    requests({ from = '9903', to = '9904' }) {
        if (!NUMBER.test(from) || !NUMBER.test(to)) throw new Error('usitc-hts: from and to are HTS numbers such as 7601 or 9903.85.00');
        return [
            { url: 'https://hts.usitc.gov/reststop/releaseList', headers: { accept: 'application/json' } },
            { url: `https://hts.usitc.gov/reststop/exportList?from=${from}&to=${to}&format=JSON&styles=false`, headers: { accept: 'application/json' } },
        ];
    },
    parse(params, responses) {
        let release = null;
        const lines = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body)) throw new Error('usitc-hts: not a list');
            if (body.some((r) => r?.releaseStartDate !== undefined)) {
                const current = body.find((r) => r.status === 'current');
                if (!current) throw new Error('usitc-hts: no current revision in the release list');
                release = { name: String(current.name), start: ISO_DAY(current.releaseStartDate) };
                if (!release.start) throw new Error('usitc-hts: the current revision has no start date');
            } else lines.push(...body);
        }
        if (!release) throw new Error('usitc-hts: the release list is missing');
        const records = [];
        for (const l of lines) {
            const htsno = String(l.htsno ?? '').trim();
            if (!NUMBER.test(htsno)) continue; // a caption line has no number
            const footnotes = (l.footnotes ?? []).map((f) => ({ columns: (f.columns ?? []).map(String), type: String(f.type ?? ''), value: String(f.value ?? '').trim() }));
            const data = {
                htsno, indent: Number(l.indent) || 0, description: clip(l.description, 1000), units: (l.units ?? []).map(String),
                general: String(l.general ?? '') || null, special: clip(String(l.special ?? ''), 500) || null, other: String(l.other ?? '') || null, footnotes,
                release: release.name, releaseStart: release.start,
            };
            records.push({ key: `${htsno}:${release.name}:${fnv32(JSON.stringify(l))}`, class: 'tariff.hts.line', at: release.start, title: clip(`HTS ${htsno}: ${data.description}`, 300), about: `hts:${htsno}`, data });
        }
        return clocked(records);
    },
};

/**
 * The outlets' catalog (docs/news-app.md § who covers a story): what open data says about a news outlet, by its
 * site's host. Nothing here is our judgment of an outlet, and no licensed rating (AllSides, Ad Fontes, Media
 * Bias/Fact Check) is used: their terms do not let us show them.
 *
 *   lean         Wikidata's "political alignment" statement of the outlet (P1387, CC0), mapped to five places on the
 *                left-right line by the table below (`LEAN_OF`). An alignment that is not a place on that line (big
 *                tent, an ideology, a party), two statements that map to different places, or no statement: not rated.
 *                Where Wikidata states none, in this order (each CC BY-SA 4.0 but the last, CC0; each shown with its
 *                words and its link):
 *                1. `infobox`: the political-position field of the outlet's article's infobox (English, then the
 *                   outlet's own language), read by the wikitext's grammar: the field's links resolved to Wikidata
 *                   items and mapped by `LEAN_OF` as Wikidata's own statement is (`infoboxPosition`).
 *                2. `wikipedia`: the stance the article's opening states (English, then its own language): a model
 *                   reads the opening with one fixed prompt (`LEAN_SYSTEM`) and answers a place and the phrase that
 *                   states it; the program keeps the place only when the phrase is in the opening (`applyLeanAnswer`).
 *                3. `owner`: Wikidata's P1387 of the outlet's one owner or parent, only where the outlet is that
 *                   owner's single title (`ownerLean`).
 *   owner        Wikidata's "owned by" (P127) with the owner's kind from the owner's own "instance of" (`OWNER_KIND_OF`).
 *   country      the outlet's country (P17) from Wikidata; an article's own country is its reader's (GDELT).
 *   reliability  what the editors of the English Wikipedia concluded about citing the source, from their list of
 *                perennial sources (CC BY-SA 4.0): the row's status template and its site templates, read by the
 *                wikitext's grammar. It says how Wikipedia treats the source, not whether a given article is true.
 *
 * Pure: no clock, no I/O. The catalog is written by the api worker (data/news-outlets.ts).
 */
import { alpha2Of } from './news-stories.js';
import { articlesOf } from './news-stories.js';

export const OUTLETS_FILE = 'records/news-outlets/outlets.json';
export const OUTLETS_RULE = 'docs/news-app.md § who covers a story';
export const LEANS = Object.freeze(['left', 'lean-left', 'center', 'lean-right', 'right']);
export const LEAN_TITLES = Object.freeze({ left: 'Left', 'lean-left': 'Lean left', center: 'Center', 'lean-right': 'Lean right', right: 'Right' });
/** Wikidata's alignment items on the left-right line → our five places. Every other item is not a place on the line. */
export const LEAN_OF = Object.freeze({
    Q1129409: 'left', // far-left politics
    Q15141601: 'left', // radical left
    Q164597: 'left', // left-wing
    Q737014: 'lean-left', // centre-left
    Q6587194: 'center', // centrism
    Q844072: 'lean-right', // centre-right
    Q76074: 'right', // right-wing
    Q21848959: 'right', // radical right
    Q127869500: 'right', // far-right
    Q204481: 'right', // right-wing extremism
});
export const OWNER_KINDS = Object.freeze(['state', 'public', 'company', 'person', 'nonprofit', 'other']);
export const OWNER_KIND_TITLES = Object.freeze({ state: 'State-owned', public: 'Public broadcaster', company: 'Company-owned', person: 'Owned by a person', nonprofit: 'Non-profit', other: 'Other owner' });
/** The owner's "instance of" → the kind of owner. An owner of none of these is `other`. */
export const OWNER_KIND_OF = Object.freeze({
    Q5: 'person',
    Q3624078: 'state', Q6256: 'state', Q7188: 'state', Q327333: 'state', Q270791: 'state', Q35657: 'state', Q107390: 'state', Q192350: 'state', Q2659904: 'state', Q20901295: 'state', Q131569: 'state',
    Q1126006: 'public',
    Q163740: 'nonprofit', Q157031: 'nonprofit', Q708676: 'nonprofit', Q79913: 'nonprofit', Q4539: 'nonprofit', Q3918: 'nonprofit', Q38723: 'nonprofit',
    Q4830453: 'company', Q891723: 'company', Q6881511: 'company', Q783794: 'company', Q43229: 'company', Q1331793: 'company', Q18388277: 'company', Q2085381: 'company', Q219577: 'company', Q778575: 'company', Q1110794: 'company', Q11032: 'company', Q134161: 'company', Q5621421: 'company',
});
export const RELIABILITY = Object.freeze(['generally-reliable', 'mixed', 'no-consensus', 'generally-unreliable', 'prohibited']);
export const RELIABILITY_TITLES = Object.freeze({ 'generally-reliable': 'Generally reliable', mixed: 'Depends on the subject', 'no-consensus': 'No consensus', 'generally-unreliable': 'Generally unreliable', prohibited: 'Generally prohibited' });
const RSP_STATUS = Object.freeze({ gr: 'generally-reliable', nc: 'no-consensus', gu: 'generally-unreliable', d: 'prohibited', b: 'prohibited' });

/** The classes of Wikidata item that are news outlets: newspapers, news sites, agencies, magazines, broadcasters, channels and stations. */
export const OUTLET_CLASSES = Object.freeze(['Q11032', 'Q17232649', 'Q1153191', 'Q192283', 'Q41298', 'Q1110794', 'Q2305295', 'Q15265344', 'Q2001305', 'Q14350', 'Q1616075', 'Q1193236', 'Q11033', 'Q5398426', 'Q1358344', 'Q20850562', 'Q1002697', 'Q561068']);
/** One query of Wikidata's query service: each outlet with a site and an alignment, an owner or an article in the English Wikipedia. */
export const OUTLETS_SPARQL = `SELECT ?i ?iLabel ?w ?a ?aLabel ?c ?o ?oLabel ?oc ?an WHERE {
  VALUES ?cls { ${OUTLET_CLASSES.map(q => `wd:${q}`).join(' ')} }
  ?i wdt:P31 ?cls; wdt:P856 ?w.
  OPTIONAL { ?i wdt:P1387 ?a }
  OPTIONAL { ?i wdt:P17 ?cn. ?cn wdt:P298 ?c }
  OPTIONAL { ?i wdt:P127 ?o. OPTIONAL { ?o wdt:P31 ?oc } }
  OPTIONAL { ?art schema:about ?i; schema:isPartOf <https://en.wikipedia.org/>; schema:name ?an }
  FILTER(BOUND(?a) || BOUND(?o) || BOUND(?an))
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;
export const RSP_PAGES = Object.freeze(Array.from({ length: 8 }, (_, i) => `Wikipedia:Reliable_sources/Perennial_sources/${i + 1}`));

/** CSV by RFC 4180 → rows of strings (the first is the header). */
export function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    const s = String(text ?? '');
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quoted) {
            if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && s[i + 1] === '\n') i++;
            row.push(cell); cell = '';
            if (row.length > 1 || row[0] !== '') rows.push(row);
            row = [];
        } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
}

/**
 * CSV by RFC 4180, fed in pieces (a large answer is never held whole): `push(text)` calls `row(cells)` for every record
 * complete so far, `end()` for the last.
 */
export function csvReader(row) {
    let cells = [], cell = '', quoted = false, pendingQuote = false, lastCr = false;
    const close = () => { cells.push(cell); cell = ''; if (cells.length > 1 || cells[0] !== '') row(cells); cells = []; };
    return {
        push(text) {
            for (const ch of String(text)) {
                if (lastCr) { lastCr = false; if (ch === '\n') continue; }
                if (pendingQuote) {
                    pendingQuote = false;
                    if (ch === '"') { cell += '"'; continue; }
                    quoted = false;
                }
                if (quoted) { if (ch === '"') pendingQuote = true; else cell += ch; continue; }
                if (ch === '"') quoted = true;
                else if (ch === ',') { cells.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') { lastCr = ch === '\r'; close(); } else cell += ch;
            }
        },
        end() { if (cell !== '' || cells.length) close(); },
    };
}

/** Every host a site of `hosts` may be found by: itself and its parent domains (never a top-level domain). */
export function hostKeys(hosts) {
    const out = new Set();
    for (const h of hosts ?? []) {
        const parts = String(h).toLowerCase().replace(/^www\./, '').split('.');
        for (let i = 0; i + 2 <= parts.length; i++) out.add(parts.slice(i).join('.'));
    }
    return out;
}

/** A site's host as the catalog keys it: lower case, no `www.`. Null when the address is not one. */
export function hostOf(url) {
    try {
        return new URL(/^[a-z]+:\/\//i.test(String(url)) ? String(url) : `https://${url}`).hostname.toLowerCase().replace(/^www\./, '') || null;
    } catch {
        return null;
    }
}
const qid = uri => /Q\d+$/.exec(String(uri ?? ''))?.[0] ?? null;
const uniq = list => [...new Set(list)];

/**
 * The query's CSV → outlets by host. One item may have several rows (an owner with two kinds, two alignments); two
 * items of one host are told apart by which has an alignment, then by the lower item number.
 */
export function outletsOfWikidata(csv) {
    return outletsOfWikidataRows(parseCsv(csv));
}
/** The same, from rows already read (the header first): the api worker streams the answer and keeps the cited sites' rows. */
export function outletsOfWikidataRows([head, ...rows]) {
    const col = name => (head ?? []).indexOf(name);
    const [I, L, W, A, AL, C, O, OL, OC, AN] = ['i', 'iLabel', 'w', 'a', 'aLabel', 'c', 'o', 'oLabel', 'oc', 'an'].map(col);
    const items = new Map();
    for (const r of rows) {
        const id = qid(r[I]), host = hostOf(r[W]);
        if (!id || !host) continue;
        const it = items.get(id) ?? items.set(id, { wikidata: id, name: r[L] || null, hosts: new Set(), alignments: new Map(), country: null, owners: new Map(), article: null }).get(id);
        if (AN >= 0 && r[AN]) it.article ??= r[AN];
        it.hosts.add(host);
        if (qid(r[A])) it.alignments.set(qid(r[A]), r[AL] || null);
        if (/^[A-Z]{3}$/.test(r[C] ?? '')) it.country ??= r[C];
        const o = qid(r[O]);
        if (o) {
            const own = it.owners.get(o) ?? it.owners.set(o, { wikidata: o, name: r[OL] || null, kinds: new Set() }).get(o);
            const k = OWNER_KIND_OF[qid(r[OC]) ?? ''];
            if (k) own.kinds.add(k);
        }
    }
    const byHost = new Map();
    const num = it => Number(it.wikidata.slice(1));
    for (const it of [...items.values()].sort((a, b) => num(a) - num(b))) {
        const places = uniq([...it.alignments.keys()].map(a => LEAN_OF[a]).filter(Boolean));
        const outlet = {
            wikidata: it.wikidata,
            name: it.name && !/^Q\d+$/.test(it.name) ? it.name : null,
            country: it.country ? alpha2Of(it.country) : null,
            lean: places.length === 1 ? places[0] : null,
            leanFrom: places.length === 1 ? 'wikidata' : null,
            // The outlet's article in the English Wikipedia, by its title.
            article: it.article,
            alignment: [...it.alignments.entries()].map(([id, label]) => ({ wikidata: id, label })),
            owners: [...it.owners.values()].map(o => ({ wikidata: o.wikidata, name: o.name && !/^Q\d+$/.test(o.name) ? o.name : null, kind: OWNER_KINDS.find(k => o.kinds.has(k)) ?? 'other' })),
        };
        for (const host of it.hosts) {
            const was = byHost.get(host);
            if (!was || (!was.lean && outlet.lean)) byHost.set(host, outlet);
        }
    }
    return byHost;
}

/**
 * The perennial sources' wikitext → status by host. A table row starts at `|-`; its status is the parameter of its
 * `{{WP:RSPSTATUS|…}}` template and its sites the parameters of `{{WP:RSPUSES|…}}`. A site that rows of different
 * statuses name (a source judged apart by subject: its news, its opinion pages) is `mixed`.
 */
export function reliabilityOfRsp(wikitext) {
    const out = new Map();
    for (const row of String(wikitext ?? '').split(/\n\|-/)) {
        const statuses = uniq([...row.matchAll(/\{\{WP:RSPSTATUS\|([a-z]+)\}\}/g)].map(m => m[1]));
        const status = statuses.length === 1 ? RSP_STATUS[statuses[0]] : statuses.length > 1 ? 'mixed' : null;
        if (!status) continue;
        for (const m of row.matchAll(/\{\{WP:RSPUSES\|([^{}]*)\}\}/g)) {
            for (const part of m[1].split('|')) {
                const host = part.includes('=') ? null : hostOf(part.trim());
                if (host && host.includes('.')) out.set(host, out.has(host) && out.get(host) !== status ? 'mixed' : status);
            }
        }
    }
    return out;
}

/** An article's key: its title in the English Wikipedia, else `<language>:<title>` (the interwiki link from there). */
export const articleKey = (lang, title) => (lang === 'en' ? title : `${lang}:${title}`);
/** An article's address, by its key. */
export function articleUrl(key) {
    const m = /^([a-z][a-z-]{1,11}):(.+)$/.exec(String(key));
    const [lang, title] = m ? [m[1], m[2]] : ['en', String(key)];
    return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
}
const wikidataUrl = q => `https://www.wikidata.org/wiki/${q}`;

/**
 * The second query, for the outlets that state no lean of their own (`qids`, at most a few hundred a call): the
 * outlet's languages (its "language of work" P407, else its country's official language P37 when the country has one),
 * its articles in those languages' Wikipedias, and its owners and parents (P127, P749).
 */
export const outletDetailsSparql = qids => `SELECT ?i ?how ?lc ?wiki ?an ?o WHERE {
  VALUES ?i { ${qids.map(q => `wd:${q}`).join(' ')} }
  { ?i wdt:P407 ?l. ?l wdt:P424 ?lc. BIND("work" AS ?how)
    OPTIONAL { ?art schema:about ?i; schema:inLanguage ?lc; schema:isPartOf ?wiki; schema:name ?an. ?wiki wikibase:wikiGroup "wikipedia". } }
  UNION { ?i wdt:P17 ?cn. ?cn wdt:P37 ?l. ?l wdt:P424 ?lc. BIND("country" AS ?how)
    OPTIONAL { ?art schema:about ?i; schema:inLanguage ?lc; schema:isPartOf ?wiki; schema:name ?an. ?wiki wikibase:wikiGroup "wikipedia". } }
  UNION { ?i wdt:P127|wdt:P749 ?o. BIND("owner" AS ?how) }
}`;
/** The owners' query: each owner's political alignment (P1387) and how many titles it holds (owned, a parent of, owner of, subsidiaries). */
export const ownersSparql = qids => `SELECT ?o ?oLabel ?a ?aLabel ?n WHERE {
  VALUES ?o { ${qids.map(q => `wd:${q}`).join(' ')} }
  OPTIONAL { ?o wdt:P1387 ?a }
  { SELECT ?o (COUNT(DISTINCT ?x) AS ?n) WHERE { VALUES ?o { ${qids.map(q => `wd:${q}`).join(' ')} } OPTIONAL { { ?x wdt:P127 ?o } UNION { ?x wdt:P749 ?o } UNION { ?o wdt:P1830 ?x } UNION { ?o wdt:P355 ?x } } } GROUP BY ?o }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;
const bindingsOf = json => json?.results?.bindings ?? [];
const val = (b, k) => b?.[k]?.value ?? null;

/**
 * The second query's answer (SPARQL JSON) → by outlet: its articles in its own languages (`{ lang, title }`, English
 * left out: the first query has it) and its owners and parents. A country's language counts only when the country has
 * one official language and the outlet names no language of its own.
 */
export function outletDetails(json) {
    const by = new Map();
    const of = q => by.get(q) ?? by.set(q, { work: new Map(), country: new Map(), owners: new Set() }).get(q);
    for (const b of bindingsOf(json)) {
        const i = qid(val(b, 'i')), how = val(b, 'how');
        if (!i) continue;
        const it = of(i);
        if (how === 'owner') { const o = qid(val(b, 'o')); if (o) it.owners.add(o); continue; }
        const lc = val(b, 'lc');
        if (!lc || (how !== 'work' && how !== 'country')) continue;
        const wiki = /^https:\/\/([a-z][a-z-]*)\.wikipedia\.org\/$/.exec(val(b, 'wiki') ?? '')?.[1] ?? null;
        const langs = it[how];
        if (!langs.has(lc)) langs.set(lc, null);
        if (wiki && val(b, 'an')) langs.set(lc, { lang: wiki, title: val(b, 'an') });
    }
    const out = new Map();
    for (const [q, it] of by) {
        const langs = it.work.size ? it.work : it.country.size === 1 ? it.country : new Map();
        const articles = uniq([...langs.values()].filter(a => a && a.lang !== 'en').map(a => articleKey(a.lang, a.title))).map(k => ({ lang: /^([a-z-]+):/.exec(k)[1], title: k.slice(k.indexOf(':') + 1) }));
        out.set(q, { articles, owners: [...it.owners] });
    }
    return out;
}

/** The owners' answer → by owner: its name, the place its alignment states (one place, else none), the label, its titles. */
export function ownersOf(json) {
    const by = new Map();
    for (const b of bindingsOf(json)) {
        const o = qid(val(b, 'o'));
        if (!o) continue;
        const it = by.get(o) ?? by.set(o, { wikidata: o, name: null, alignments: new Map(), titles: 0 }).get(o);
        const name = val(b, 'oLabel');
        if (name && !/^Q\d+$/.test(name)) it.name = name;
        it.titles = Math.max(it.titles, Number(val(b, 'n') ?? 0) || 0);
        const a = qid(val(b, 'a'));
        if (a) it.alignments.set(a, val(b, 'aLabel'));
    }
    const out = new Map();
    for (const [o, it] of by) {
        const places = uniq([...it.alignments.keys()].map(a => LEAN_OF[a]).filter(Boolean));
        const label = places.length === 1 ? [...it.alignments.entries()].find(([a]) => LEAN_OF[a] === places[0])?.[1] ?? null : null;
        out.set(o, { wikidata: o, name: it.name, lean: places.length === 1 ? places[0] : null, label, titles: it.titles });
    }
    return out;
}

/**
 * The lean an outlet's owner states, by Wikidata (P1387 of the owner): only when the outlet has one owner or parent and
 * is that owner's single title (a group of many papers says nothing of one of them). → { lean, owner, label } or null.
 */
export function ownerLean(detail, owners) {
    if (!detail || detail.owners.length !== 1) return null;
    const o = owners?.get(detail.owners[0]);
    if (!o || o.titles !== 1 || !o.lean) return null;
    return { lean: o.lean, owner: { wikidata: o.wikidata, name: o.name }, label: o.label };
}

/**
 * The infobox fields that state an outlet's political position, by the Wikipedia's language (the parameter names of
 * each Wikipedia's newspaper, broadcaster and website infoboxes, lower case, `_` as a space; surveyed 2026-11-27 on 25
 * newspapers' articles in each of 33 Wikipedias). `*`: the English infobox's names, which many Wikipedias' copies keep.
 */
export const INFOBOX_FIELDS = Object.freeze({
    '*': ['political position', 'political', 'political alignment'],
    es: ['posición política', 'postura', 'ideología'],
    pt: ['posição política', 'orientação política', 'ideologia'],
    tr: ['siyasi yönelimi', 'siyasiyönelimi'],
    sv: ['politisk', 'ideologi'],
    no: ['politisk'],
    nn: ['politisk'],
    da: ['politisk'],
    ko: ['정치적 입장'],
    hu: ['politikai kötődés', 'politikai ideológia'],
    ru: ['политическая позиция', 'идеология'],
    ur: ['ideology'],
});
/** Links to these namespaces are no statement (a file, a category, a language link). */
const NOT_A_PAGE = /^(file|image|category|datei|fichier|archivo|imagen|archivio|ficheiro|bild|kategorie|catégorie|categoría|categoria|media|:?[a-z]{2,3}):/i;

/** The template parameters of every top-level template in `wikitext` (`{ name, value }`, the name lower case, `_` as a space). */
export function templateParams(wikitext) {
    const t = String(wikitext ?? '').replace(/<!--[\s\S]*?-->/g, '');
    const out = [];
    for (let i = 0; i < t.length; i++) {
        if (t[i] !== '{' || t[i + 1] !== '{') continue;
        let depth = 0, links = 0, part = '', parts = [];
        let j = i;
        for (; j < t.length; j++) {
            const two = t.slice(j, j + 2);
            if (two === '{{') { depth++; j++; if (depth > 1) part += two; continue; }
            if (two === '}}') { depth--; j++; if (depth === 0) break; part += two; continue; }
            if (two === '[[') { links++; j++; part += two; continue; }
            if (two === ']]') { links = Math.max(0, links - 1); j++; part += two; continue; }
            if (t[j] === '|' && depth === 1 && links === 0) { parts.push(part); part = ''; continue; }
            part += t[j];
        }
        parts.push(part);
        for (const p of parts.slice(1)) {
            const eq = p.indexOf('=');
            if (eq > 0) out.push({ name: p.slice(0, eq).trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' '), value: p.slice(eq + 1) });
        }
        i = j;
    }
    return out;
}

/**
 * An article's political-position field, by the wikitext's grammar (no model): the first field `INFOBOX_FIELDS` names
 * for the language that has links, its references left out. → { field, targets: [the linked page titles], phrase: the
 * links' words as the field reads } or null.
 */
export function infoboxPosition(wikitext, lang) {
    const names = [...(INFOBOX_FIELDS[lang] ?? []), ...INFOBOX_FIELDS['*']];
    const params = templateParams(wikitext);
    for (const name of names) {
        for (const p of params.filter(x => x.name === name)) {
            const v = p.value.replace(/<ref\b[^>]*\/>/gi, '').replace(/<ref\b[\s\S]*?<\/ref>/gi, '');
            const links = [...v.matchAll(/\[\[([^\[\]|]+)(?:\|([^\[\]]*))?\]\]/g)].map(m => ({ target: m[1].trim().replace(/#.*$/, ''), words: (m[2] ?? m[1]).trim() })).filter(l => l.target && !NOT_A_PAGE.test(l.target));
            if (!links.length) continue;
            return { field: p.name, targets: uniq(links.map(l => l.target)), phrase: uniq(links.map(l => l.words)).join(', ').slice(0, 160) };
        }
    }
    return null;
}

/**
 * Wikipedia's answer to `action=query&prop=pageprops&ppprop=wikibase_item&redirects` (formatversion 2) → the Wikidata
 * item of each title asked, through its normalised form and its redirect.
 */
export function itemsOfTitles(json, asked) {
    const q = json?.query ?? {};
    const norm = new Map((q.normalized ?? []).map(n => [n.from, n.to]));
    const redir = new Map((q.redirects ?? []).map(r => [r.from, r.to]));
    const item = new Map((q.pages ?? []).filter(pg => pg?.pageprops?.wikibase_item).map(pg => [pg.title, pg.pageprops.wikibase_item]));
    const out = new Map();
    for (const t of asked) {
        let x = norm.get(t) ?? t;
        x = redir.get(x) ?? x;
        if (item.has(x)) out.set(t, item.get(x));
    }
    return out;
}

/** The place an infobox field states: its links' items mapped by `LEAN_OF`, one place only (as Wikidata's own rule). */
export function leanOfTargets(targets, items) {
    const places = uniq(targets.map(t => LEAN_OF[items.get(t) ?? '']).filter(Boolean));
    return places.length === 1 ? places[0] : null;
}

/**
 * The catalog file: the outlets that `hosts` name (the sites the stories cite), each with what the sources say.
 * `boxes` (the infobox fields read, by article key), `described` (the openings read, by article key), `details` (the
 * second query's, by outlet) and `owners` (the owners' query) are what the steps after Wikidata's own statement read.
 */
export function buildCatalog({ wikidataCsv, wikidataRows, rspWikitext, hosts, readAt, described = {}, boxes = {}, details = null, owners = null }) {
    const wd = wikidataRows ? outletsOfWikidataRows(wikidataRows) : outletsOfWikidata(wikidataCsv), rsp = reliabilityOfRsp(rspWikitext);
    const outlets = {};
    for (const host of uniq(hosts).sort()) {
        const w = lookupHost(wd, host), r = lookupHost(rsp, host);
        if (!w && !r) continue;
        const e = { ...(w ?? { wikidata: null, name: null, country: null, lean: null, leanFrom: null, article: null, alignment: [], owners: [] }), reliability: r ?? null };
        if (e.lean) Object.assign(e, { leanUrl: wikidataUrl(e.wikidata), leanPhrase: e.alignment.find(a => LEAN_OF[a.wikidata] === e.lean)?.label ?? null });
        const d = e.wikidata ? details?.get(e.wikidata) : null;
        // The outlet's articles: English first (the first query's), then its own languages' (the second query's).
        e.articles = [...(e.article ? [e.article] : []), ...(d?.articles ?? []).map(a => articleKey(a.lang, a.title))];
        const box = e.articles.map(k => [k, boxes[k]]).find(([, b]) => b?.lean);
        const said = e.articles.map(k => [k, described[k]]).find(([, x]) => x?.lean);
        const read = e.articles.map(k => described[k]).find(Boolean);
        if (read) e.described = read;
        const own = ownerLean(d, owners);
        if (e.lean) { /* Wikidata's own statement stands first */ }
        else if (box) Object.assign(e, { lean: box[1].lean, leanFrom: 'infobox', leanPhrase: box[1].phrase, leanField: box[1].field, leanUrl: articleUrl(box[0]) });
        else if (said) Object.assign(e, { lean: said[1].lean, leanFrom: 'wikipedia', leanPhrase: said[1].phrase, leanUrl: articleUrl(said[0]) });
        else if (own) Object.assign(e, { lean: own.lean, leanFrom: 'owner', leanPhrase: own.label, leanOwner: own.owner, leanUrl: wikidataUrl(own.owner.wikidata) });
        outlets[host] = e;
    }
    const all = Object.values(outlets), from = k => all.filter(o => o.leanFrom === k).length;
    return {
        rule: OUTLETS_RULE,
        readAt,
        sources: [
            { field: 'name, country, lean, alignment, owners', holder: 'Wikidata contributors', licence: 'CC0 1.0', url: 'https://www.wikidata.org/', terms: 'wikidata' },
            { field: 'reliability', holder: 'Wikipedia contributors', licence: 'CC BY-SA 4.0', url: 'https://en.wikipedia.org/wiki/Wikipedia:Reliable_sources/Perennial_sources', terms: 'wikipedia' },
            { field: 'lean where leanFrom is infobox or wikipedia, leanPhrase, boxes, described (each entry links its article: leanUrl)', holder: 'Wikipedia contributors', licence: 'CC BY-SA 4.0', url: 'https://www.wikipedia.org/', terms: 'wikipedia' },
            { field: 'lean where leanFrom is owner (the owner\'s political alignment)', holder: 'Wikidata contributors', licence: 'CC0 1.0', url: 'https://www.wikidata.org/', terms: 'wikidata' },
        ],
        // What each article's infobox field and opening state, by the article's key: kept so an article is read once.
        boxes,
        described,
        counts: { outlets: all.length, lean: all.filter(o => o.lean).length, leanFromWikidata: from('wikidata'), leanFromInfobox: from('infobox'), leanFromWikipedia: from('wikipedia'), leanFromOwner: from('owner'), owners: all.filter(o => o.owners.length).length, reliability: all.filter(o => o.reliability).length },
        outlets,
    };
}

/** What a quoted phrase is, by the model: only a phrase that names a place on the left-right line states a lean. */
export const LEAN_PHRASE_KINDS = Object.freeze(['spectrum', 'government', 'party', 'values', 'other']);
/** The most characters of an article's opening the prompt carries. */
export const LEAD_MAX = 1800;
export const LEAN_SYSTEM = [
    'You are given the opening of a Wikipedia article about a news outlet, in the language of that Wikipedia. Say whether the text itself states the outlet\'s political leaning or editorial stance, and where that is on the left-right line.',
    'Answer one JSON object:',
    '- "stated": true only when the text states a political leaning, alignment or editorial stance of the outlet itself (for example "a conservative newspaper", "left-leaning", "centre-right", "its editorial line is liberal", "far-right website"). false when it does not, or when it states only who owns it, that it is state-run, independent, a tabloid, a business paper, or what subjects it covers.',
    `- "lean": one of ${LEANS.map(l => `"${l}"`).join(', ')}, or null when "stated" is false. "left": left-wing, socialist, communist, far-left. "lean-left": centre-left, left-leaning, liberal (in the American sense), progressive, social-democratic. "center": centrist, moderate. "lean-right": centre-right, right-leaning, conservative, liberal-conservative, Christian-democratic. "right": right-wing, hard-right, nationalist-conservative, far-right. Use only the text, never what you know of the outlet.`,
    '- "phrase": the exact words of the text that state it, copied character for character in the text\'s own language, at most 160 characters; "" when "stated" is false.',
    `- "kind": what the phrase is, one of ${LEAN_PHRASE_KINDS.map(k => `"${k}"`).join(', ')}. "spectrum": it names a place on the left-right line or a political family that has one (left, right, centre, conservative, liberal, progressive, socialist, libertarian). "government": for or against a government, state-run, official. "party": it supports, endorsed or belongs to a party. "values": causes or values (democracy, the free market, a religion, a nation, an alliance). "other": anything else. A phrase that is not "spectrum" does not state a leaning: answer "stated": false for it.`,
    'Answer with JSON only: {"stated":true,"lean":"lean-right","phrase":"…","kind":"spectrum"}',
].join('\n');
export const leanPrompt = (title, lead) => `ARTICLE: ${title}\n\n${String(lead ?? '').replace(/\s+/g, ' ').trim().slice(0, LEAD_MAX)}`;

/**
 * The model's answer about one article's opening, checked. A lean is kept only when it is one of the five places and
 * its phrase is in the opening the prompt carried (spaces aside): a place with no words of the article behind it is
 * no statement of Wikipedia's. The model also says what the phrase is (`kind`, a closed field): "pro-government",
 * "backed the Liberal Party" and "pro-democracy" are not places on the line, and only `spectrum` is kept. → { lean, phrase } with both null when nothing is stated or the answer fails a check.
 */
export function applyLeanAnswer(lead, answer) {
    const none = { lean: null, phrase: null };
    if (!answer || typeof answer !== 'object' || answer.stated !== true || !LEANS.includes(answer.lean) || answer.kind !== 'spectrum') return none;
    const text = String(lead ?? '').replace(/\s+/g, ' ').trim().slice(0, LEAD_MAX);
    const phrase = String(answer.phrase ?? '').replace(/\s+/g, ' ').trim();
    if (phrase.length < 4 || phrase.length > 160 || !text.includes(phrase)) return none;
    return { lean: answer.lean, phrase };
}

/** A host's entry in a Map or a plain object keyed by host: the host itself, else its parent domains (edition.cnn.com → cnn.com). */
export function lookupHost(table, host) {
    const get = h => (table instanceof Map ? table.get(h) : Object.hasOwn(table ?? {}, h) ? table[h] : undefined);
    const parts = String(host ?? '').toLowerCase().replace(/^www\./, '').split('.');
    for (let i = 0; i + 2 <= parts.length; i++) {
        const v = get(parts.slice(i).join('.'));
        if (v !== undefined) return v;
    }
    return null;
}

/** A blindspot needs this many outlets with a lean, and one side with at most this share of them. */
export const BLINDSPOT_MIN_RATED = 4;
export const BLINDSPOT_MAX_SHARE = 0.2;

/**
 * Who covers a story: its outlets (once each, with the catalog's entry), and the counts by lean, by the articles'
 * country, by the kind of owner and by reliability. `blindspot` names the side that covers it little: `left` when the
 * left and lean-left outlets are at most a fifth of the outlets with a lean (and there are four or more), `right` the
 * same for the right. → { outlets, byLean, byCountry, byOwner, byReliability, rated, blindspot }
 */
export function coverageOf(story, catalog) {
    const table = catalog?.outlets ?? {};
    const seen = new Map();
    for (const a of articlesOf(story)) if (!seen.has(a.outlet)) seen.set(a.outlet, a);
    const outlets = [...seen.values()].map(a => {
        const e = lookupHost(table, a.outlet);
        return { outlet: a.outlet, name: e?.name ?? null, country: a.country ?? e?.country ?? null, lean: e?.lean ?? null, leanFrom: e?.lean ? e.leanFrom ?? null : null, reliability: e?.reliability ?? null, owner: e?.owners?.[0] ?? null, wikidata: e?.wikidata ?? null };
    });
    const tally = (keyOf, keys) => {
        const out = Object.fromEntries((keys ?? []).map(k => [k, 0]));
        for (const o of outlets) { const k = keyOf(o); out[k] = (out[k] ?? 0) + 1; }
        return out;
    };
    const byLean = tally(o => o.lean ?? 'unrated', [...LEANS, 'unrated']);
    const rated = outlets.length - byLean.unrated;
    const left = byLean.left + byLean['lean-left'], right = byLean.right + byLean['lean-right'];
    const blindspot = rated < BLINDSPOT_MIN_RATED ? null : left / rated <= BLINDSPOT_MAX_SHARE && right > left ? 'left' : right / rated <= BLINDSPOT_MAX_SHARE && left > right ? 'right' : null;
    return {
        outlets,
        byLean,
        byCountry: tally(o => o.country ?? 'unknown'),
        byOwner: tally(o => o.owner?.kind ?? 'unknown', [...OWNER_KINDS, 'unknown']),
        byReliability: tally(o => o.reliability ?? 'unrated', [...RELIABILITY, 'unrated']),
        rated,
        blindspot,
    };
}

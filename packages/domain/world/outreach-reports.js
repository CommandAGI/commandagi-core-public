/* A campaign's reports to its customer, as documents in code (docs/outreach.md § reports; docs/formats.md § a workbook,
   a page and a deck in code). Pure: the host (packages/runtime/local-host/outreach.mjs `report`) reads the thread runs
   and writes the two files once, dated; a later report is a new file, never an edit of an earlier one.

     reports/<customer>/<date>-<campaign>-distribution.sheet.tsx   where the news went: one row a contact, what was sent,
                                                                   what came back, how the conversation stands
     reports/<customer>/<date>-<campaign>-coverage.page.tsx        what was published: earned coverage, then paid
                                                                   placements under their own heading (never mixed)

   Both say only what the records and the caller's list say. A coverage item is an article someone read (a URL, its
   title and outlet); nothing here searches for or judges coverage. */

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** A JS string literal: what a JSX attribute or child holds, whatever the text contains. */
const lit = (s) => JSON.stringify(String(s ?? ''));
const col = (i) => String.fromCharCode(65 + i);

export const reportFiles = ({ customer, date, campaign }) => {
    if (!SLUG.test(customer ?? '')) throw Error('customer is the customer\'s folder name in reports/ (a lowercase slug)');
    if (!DATE.test(date ?? '')) throw Error('date is YYYY-MM-DD');
    const stem = `reports/${customer}/${date}-${campaign}`;
    return { distribution: `${stem}-distribution.sheet.tsx`, coverage: `${stem}-coverage.page.tsx` };
};

/** The caller's coverage list, checked: each { url (http/https), title, outlet, byline?, published? (YYYY-MM-DD), paid? }. */
export function validateCoverage(list = []) {
    if (!Array.isArray(list)) throw Error('coverage is a list of articles');
    return list.map((a, i) => {
        if (!isObj(a)) throw Error(`coverage[${i}] is an object`);
        let u;
        try { u = new URL(a.url); } catch { throw Error(`coverage[${i}].url is the article's address`); }
        if (!/^https?:$/.test(u.protocol)) throw Error(`coverage[${i}].url is an http(s) address`);
        for (const k of ['title', 'outlet']) if (typeof a[k] !== 'string' || !a[k].trim()) throw Error(`coverage[${i}].${k} is missing`);
        if (a.published !== undefined && !DATE.test(a.published)) throw Error(`coverage[${i}].published is YYYY-MM-DD`);
        return { url: u.toString(), title: a.title.trim().slice(0, 300), outlet: a.outlet.trim().slice(0, 200), ...(typeof a.byline === 'string' && a.byline.trim() ? { byline: a.byline.trim().slice(0, 200) } : {}), ...(a.published ? { published: a.published } : {}), paid: a.paid === true };
    });
}

/**
 * One row a thread: `threads` as outreach.js `campaignThreads` gives them, `nodes` the network's nodes (for names,
 * outlets and countries). → [{ contact, address, outlet, country, firstSent, sent, failed, unknown, refused, replies, outcome, status }]
 */
export function distributionRows(threads, nodes = []) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return threads.map((t) => {
        const n = byId.get(t.person), d = n?.data ?? {};
        const actions = [...t.actions.values()];
        const count = (s) => actions.filter((a) => a.state === s).length;
        const sentAt = actions.map((a) => a.sentAt).filter(Boolean).sort()[0] ?? '';
        const address = actions.map((a) => a.to?.address).find(Boolean) ?? d.email ?? '';
        const outcome = [...t.chat].reverse().find((r) => r.kind === 'event' && r.event === 'outcome')?.outcome ?? '';
        return {
            contact: n?.label || t.person, address, outlet: d.outlet ?? d.org ?? '', country: d.country ?? '',
            firstSent: sentAt, sent: count('sent'), failed: count('failed'), unknown: count('unknown'), refused: count('refused'),
            replies: t.chat.filter((r) => r.kind === 'note' && r.direction === 'in').length, outcome, status: t.status ?? '',
        };
    }).sort((a, b) => a.contact.localeCompare(b.contact));
}

const HEAD = [['contact', 'Contact'], ['address', 'Address'], ['outlet', 'Outlet'], ['country', 'Country'], ['firstSent', 'First sent'], ['sent', 'Sent'], ['failed', 'Failed'], ['unknown', 'Unknown'], ['refused', 'Refused'], ['replies', 'Replies'], ['outcome', 'Outcome'], ['status', 'Status']];
const NUMERIC = new Set(['sent', 'failed', 'unknown', 'refused', 'replies']);

/** The distribution report: a workbook with a Summary sheet (totals as formulas over the rows) and a Distribution sheet. */
export function distributionSheet({ campaign, customer, date, rows }) {
    const cell = (at, value, extra = '') => typeof value === 'number' ? `      <cell at="${at}" value={${value}}${extra} />` : `      <cell at="${at}" value={${lit(value)}}${extra} />`;
    const grid = [
        ...HEAD.map(([, label], i) => cell(`${col(i)}1`, label, ' bold')),
        ...rows.flatMap((r, y) => HEAD.map(([k], i) => r[k] === '' ? null : cell(`${col(i)}${y + 2}`, NUMERIC.has(k) ? Number(r[k]) : r[k])).filter(Boolean)),
    ];
    const last = rows.length + 1, sum = (k) => `=SUM(Distribution!${col(HEAD.findIndex(([x]) => x === k))}2:${col(HEAD.findIndex(([x]) => x === k))}${Math.max(2, last)})`;
    const totals = [['Campaign', campaign.goal], ['Customer', customer], ['Report date', date], ['Contacts', rows.length], ['Messages sent', null, sum('sent')], ['Failed', null, sum('failed')], ['Unknown (may have left)', null, sum('unknown')], ['Refused before sending', null, sum('refused')], ['Replies', null, sum('replies')]];
    const summary = totals.flatMap(([label, value, formula], y) => [
        cell(`A${y + 1}`, label, ' bold'),
        formula ? `      <cell at="B${y + 1}" formula={${lit(formula)}} />` : cell(`B${y + 1}`, value),
    ]);
    return [
        `// The distribution report of the campaign ${campaign.id} for ${customer}, ${date}: where the news went and what came`,
        '// back, from the thread runs in outreach/. Written once by outreach_report; a later report is a new file.',
        'export default () => (',
        `  <workbook title={${lit(`Distribution: ${campaign.goal}`)}}>`,
        '    <sheet name="Summary">',
        '      <column at="A" width={200} />',
        '      <column at="B" width={320} />',
        ...summary,
        '    </sheet>',
        '    <sheet name="Distribution" frozenRows={1}>',
        '      <column at="A" width={180} />',
        '      <column at="B" width={220} />',
        ...grid,
        '    </sheet>',
        '  </workbook>',
        ');',
        '',
    ].join('\n');
}

/** The coverage report: a page. Paid placements are under their own heading and say "paid" (Worldline's charter, rule 5). */
export function coveragePage({ campaign, customer, date, rows, coverage }) {
    const earned = coverage.filter((a) => !a.paid), paid = coverage.filter((a) => a.paid);
    const item = (a) => `    <bullet><a href={${lit(a.url)}}>{${lit(a.title)}}</a>{${lit(`, ${a.outlet}${a.byline ? `, by ${a.byline}` : ''}${a.published ? `, ${a.published}` : ''}${a.paid ? ' (paid placement)' : ''}`)}}</bullet>`;
    const sum = (k) => rows.reduce((n, r) => n + Number(r[k] || 0), 0);
    const p = (s) => `    <p>{${lit(s)}}</p>`;
    return [
        `// The coverage report of the campaign ${campaign.id} for ${customer}, ${date}. Coverage is what a person or agent`,
        '// read and listed; paid placements are listed apart and never counted as earned. Written once by outreach_report.',
        'export default () => (',
        `  <page title={${lit(`Coverage: ${campaign.goal}`)}}>`,
        `    <h1>{${lit(`Coverage: ${campaign.goal}`)}}</h1>`,
        p(`For ${customer}. Report of ${date}.`),
        '    <h2>Earned coverage</h2>',
        ...(earned.length ? earned.map(item) : [p('No earned coverage was found by the report date.')]),
        '    <h2>Paid placements</h2>',
        ...(paid.length ? paid.map(item) : [p('None.')]),
        '    <h2>What went out</h2>',
        p(`Contacts: ${rows.length}. Messages sent: ${sum('sent')}. Failed: ${sum('failed')}. Unknown (they may have left): ${sum('unknown')}. Refused before sending: ${sum('refused')}. Replies: ${sum('replies')}.`),
        p(`The distribution report beside this file lists each contact.`),
        '  </page>',
        ');',
        '',
    ].join('\n');
}

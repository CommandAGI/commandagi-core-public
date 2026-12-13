/**
 * A logistics plan (`<name>.logistics.tsx`, docs/formats.md § logistics, a logistics plan), read-only: its routes on
 * the shell's globe, the table of its legs, and the order's landed cost. The plan is code (the shared layer runs it);
 * an edit is an edit of its code. What it reads beside itself:
 *
 *   the suppliers   each `<route supplier>`'s `.supplier.tsx`, run as code: its name, location and lead time
 *   the BOM         each `<bom ref>`'s roll-up at the plan's quantity, priced by the drive (`designRollups`: a
 *                   host's long-lived 3D service, or the platform for a share and a cloud home; the function
 *                   `commandagi check` uses), so the goods are the check's numbers. Each BOM is asked on its own and
 *                   drawn when its price comes, so the view fills in while a large design is still being built
 *
 * A line of the BOM follows the route of each supplier its offers name (`logistics.js` `logisticsPlan`): a line split
 * between suppliers rides each of their routes with its share, which the routes table says. The orders table gives
 * each order (one offer of one line) its days before the build and, with the plan's `build` date, the day it must be
 * placed by; a late one is marked, and an offer bought through another supplier's service says which. What the offers
 * do not cover is listed with what would fill it, then the stock on hand each line uses and the units bought ahead
 * for a later plan. A route
 * chosen here, or a place clicked on the globe, says its lines on the tab's linked selection (docs/regions.md § linked
 * selection), so a 3D pane beside it outlines their bodies; a part picked there marks the route it ships by. A drive
 * that cannot price a design (none of its sources has `designRollups`) shows the routes and the shipping, and says the
 * goods are not priced. A leg's live quote is asked only of a drive that can quote (a host); elsewhere its stated cost
 * stands and the leg says why it was not quoted.
 */
import { h, button, notice, markLoading } from '../dom.js';
import { codeDocuments } from '../apps.js';
import { ensureEditorStyles } from './save.js';
import { l10n } from '../i18n.js';
import { mountGlobe } from './globe-view.js';
import { logisticsPlan, joinRef, legShipment, planReads } from '../../../domain/world/logistics.js';
import { samePart } from '../../../domain/world/part-identity.js';

const dec = new TextDecoder();
const dirOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const money = by => Object.entries(by ?? {}).map(([c, v]) => `${Number(v.toFixed(2))} ${c}`).join(' + ') || '—';
const days = d => (d === null || d === undefined ? '?' : l10n('workbench.ui.logistics-days', '{days} d', { days: d }));
/** A count of parts grouped in the viewer's locale (ICU's `#` of a plural is the locale's number). */
const count = n => l10n('workbench.ui.logistics-count', '{n, plural, other {#}}', { n: Number(n) });
/** A User Timing measure of the view's phase (a trace and `browser_bom_tab.mjs` read where a plan's seconds went). */
const measure = (name, start) => globalThis.performance?.measure?.(`logistics ${name}`, { start, end: performance.now() });

/**
 * The plan, as its code declares it, and a reader of what it reads beside itself: the supplier files its routes and
 * offers name and the earlier plans (`planReads`, what `commandagi check` reads), each read once.
 */
async function readPlan(file, ctx) {
    const m = await codeDocuments();
    const path = ctx.path ?? file.name;
    const plan = (await m.runCodeDocument(path, dec.decode(file.bytes))).doc;
    const here = dirOf(path);
    const asked = (plan.boms ?? []).map(b => ({ path: joinRef(here, b.ref), qty: b.qty ?? 1 }));
    const docs = new Map();
    // All at once: the globe waits for every route's supplier, and one at a time a plan of 15 suppliers through a share
    // took 15 round trips before anything was drawn.
    const readAll = async paths => {
        for (const at of paths)
            if (!docs.has(at))
                docs.set(at, ctx.source?.read?.(at).then(f => m.runCodeDocument(at, dec.decode(f.bytes))).then(x => x.doc, () => undefined) ?? Promise.resolve(undefined));
        const read = await Promise.all(paths.map(at => docs.get(at)));
        return Object.fromEntries(paths.flatMap((at, i) => (read[i] ? [[at, read[i]]] : [])));
    };
    /** The view's input for the BOMs as priced so far. */
    const inputFor = async boms => {
        const wanted = planReads(plan, path, boms);
        return { plan, path, boms, suppliers: await readAll(wanted.suppliers), plans: await readAll(wanted.plans) };
    };
    return { plan, path, quantity: plan.quantity ?? 1, asked, inputFor };
}

/**
 * Each BOM priced by the drive (`designRollups`: the host's long-lived 3D service, or the platform for a share and a
 * cloud home), one request each and all at once, so a BOM is drawn as soon as its price comes: a plan of six designs
 * shows its small ones in seconds while its large one is still being built. `onPriced(i, bom)` is told each answer.
 */
function priceBoms(read, ctx, onPriced, signal) {
    const pending = l10n('workbench.ui.logistics-pricing', 'Being priced…');
    if (typeof ctx.source?.designRollups !== 'function')
        return read.asked.map(b => ({ ...b, rollup: null, error: l10n('workbench.ui.logistics-no-host', 'This drive has no host to price the BOM') }));
    read.asked.forEach((b, i) => {
        const t0 = performance.now();
        ctx.source.designRollups([{ path: b.path, quantities: [read.quantity * b.qty] }], { signal })
            .finally(() => measure(`priced ${read.path} ${b.path}`, t0))
            .then(([answer]) => onPriced(i, { ...b, rollup: answer?.rollup ?? null, ...(answer?.error ? { error: answer.error } : !answer?.rollup ? { error: l10n('workbench.ui.no-roll-up', 'No roll-up') } : {}) }), e => onPriced(i, { ...b, rollup: null, error: e.message }));
    });
    return read.asked.map(b => ({ ...b, rollup: null, error: pending, pending: true }));
}

/** A quote's days in transit: one number, or the range a published table gives. */
const quoteDays = d => (d === null || d === undefined ? null : typeof d === 'number' ? d : d.min === d.max ? d.max : `${d.min}–${d.max}`);
/**
 * The legs that say "quote this" (`<leg quote>`), quoted live by the drive's host (docs/shipping.md): the quote the
 * leg's want picks, beside the plan's stated cost, with where it came from and when. An estimate from a published
 * table says so. A leg the host cannot quote says why (a postal code the plan lacks, no account of a carrier).
 */
async function quoteLegs(out, rows, ctx, quotes = new Map()) {
    for (const tr of rows) {
        const leg = out.legs.find(l => l.id === tr.dataset.leg);
        const cell = tr.querySelector('.logistics-quote');
        if (!leg?.quote) continue;
        const asked = legShipment(out, leg.id);
        // The cell's state is data (data-quote), for the journey and the styles; its children are the words.
        const show = (state, ...text) => { cell.dataset.quote = state; cell.replaceChildren(...text); };
        if (asked.refused) { show('refused', l10n('workbench.ui.logistics-quote-cannot', 'Not quoted: {reason}', { reason: asked.refused })); continue; }
        if (typeof ctx.source?.shippingQuote !== 'function') { show('refused', l10n('workbench.ui.logistics-quote-no-host', 'This drive has no host to quote the leg')); continue; }
        try {
            // One quote per leg for the view's life: a drawing after a BOM is priced shows the same answer.
            if (!quotes.has(leg.id))
                quotes.set(leg.id, ctx.source.shippingQuote(asked.shipment, { want: leg.quote }));
            const r = await quotes.get(leg.id);
            const q = r.chosen;
            if (!q) { show('refused', l10n('workbench.ui.logistics-quote-none', 'No quote: {reasons}', { reasons: [...new Set(r.refused.map(x => x.reason))].join('; ') || '—' })); continue; }
            const when = q.source?.effective ?? new Date().toISOString().slice(0, 10);
            show(q.estimate ? 'estimate' : 'live',
                h('strong', {}, money({ [q.cost.currency]: q.cost.amount })), ' ',
                l10n('workbench.ui.logistics-quote-service', '{service}, {days}', { service: q.serviceName, days: quoteDays(q.transitDays) === null ? '?' : days(quoteDays(q.transitDays)) }),
                h('div', { class: 'muted', 'data-quote-source': q.provider }, q.estimate
                    ? l10n('workbench.ui.logistics-quote-estimate', 'An estimate: {source}, prices of {date}', { source: q.source.name, date: when })
                    : l10n('workbench.ui.logistics-quote-live', '{source} through {account}, {date}', { source: q.source.name, account: q.account ?? q.provider, date: when })));
            cell.title = r.refused.map(x => `${x.provider}: ${x.reason}`).join('\n');
        }
        catch (e) {
            show('refused', l10n('workbench.ui.logistics-quote-failed', 'Not quoted: {message}', { message: e.message }));
        }
    }
}

async function mountLogistics(container, file, ctx) {
    ensureEditorStyles();
    const status = markLoading(l10n('workbench.ui.logistics-reading', 'Reading the suppliers and pricing the BOM…'), { 'data-logistics': 'reading' });
    const root = h('div', { class: 'ev-flow logistics-view' }, status);
    container.append(root);
    let read;
    const t0 = performance.now();
    try {
        read = await readPlan(file, ctx);
        measure(`read ${read.path}`, t0);
    }
    catch (e) {
        status.replaceWith(notice(l10n('workbench.ui.logistics-does-not-read', 'This logistics plan does not read: {message}', { message: e.message })));
        return;
    }
    const me = `${ctx.paneId ?? 'logistics'}#logistics`;
    const linked = ctx.linked ?? null;
    let chosen = null, out = null, routeRows = [], legRows = [];
    // One globe for every drawing: the places and legs are the plan's, and a BOM priced later only adds lines.
    const quotes = new Map();
    const canvas = h('canvas', { class: 'logistics-globe', 'data-testid': 'logistics-globe' });
    const globe = mountGlobe(canvas, {
        onPick: node => choose(node ? out.routes.filter(r => r.places.includes(node.id)).map(r => r.id) : []),
    });
    const draw = () => {
        const lit = new Set(chosen ?? []);
        globe.draw({
            nodes: out.places.map(p => ({ id: p.id, label: p.name, lat: p.lat, lon: p.lon })),
            edges: out.legs.map(leg => {
                const a = out.places.find(p => p.id === leg.from), b = out.places.find(p => p.id === leg.to);
                return { id: leg.id, from: [a.lat, a.lon], to: [b.lat, b.lon], value: !lit.size ? 1 : lit.has(leg.route) ? 2 : 0 };
            }),
            selected: out.places.find(p => p.roles.includes('builder'))?.id ?? null,
        });
        for (const tr of routeRows)
            tr.classList.toggle('picked', lit.has(tr.dataset.route));
        for (const tr of legRows)
            tr.classList.toggle('picked', lit.has(tr.dataset.routeOf));
    };
    /** Choose routes: they are drawn wide, and their lines are said on the tab's linked selection. */
    function choose(ids) {
        chosen = ids;
        draw();
        linked?.select(me, out.routes.filter(r => ids.includes(r.id)).flatMap(r => r.keys));
    }
    // A part picked in another pane of the tab marks the route it ships by.
    const unhear = linked?.subscribe(state => {
        if (!out || state.selected.from === me)
            return;
        chosen = out.routes.filter(r => samePart(r.keys, state.selected.keys)).map(r => r.id);
        draw();
    }) ?? (() => { });
    let boms;
    let drawing = Promise.resolve();
    /** Draw the plan with the BOMs as priced so far; one drawing after another, the newest last. */
    const show = () => (drawing = drawing.then(async () => {
        const t1 = performance.now(), input = await read.inputFor(boms.slice());
        measure(`suppliers ${read.path}`, t1);
        const t2 = performance.now();
        render(input);
        measure(`render ${read.path} ${input.boms.filter(b => b.pending).length ? 'pricing' : 'read'}`, t2);
    }).catch(e => console.warn('logistics', e)));
    // A view let go (its pane shows another file, or the file changed on disk) lets go of the roll-ups it waits for:
    // one still waiting for the page's turn is never sent (files.js inRollupTurn).
    const gone = new AbortController();
    boms = priceBoms(read, ctx, (i, bom) => {
        if (gone.signal.aborted)
            return;
        boms[i] = bom;
        show();
    }, gone.signal);
    await show();
    return () => { gone.abort(); unhear(); };

    function render(input) {
        out = logisticsPlan({ plan: input.plan, planPath: input.path, suppliers: input.suppliers, plans: input.plans, boms: input.boms });
        const waiting = input.boms.filter(b => b.pending).length;
        const placeName = id => out.places.find(p => p.id === id)?.name ?? id;
        const lineOf = id => out.lines.find(l => l.id === id);
        // A line the route carries part of says its share: "L004 1,984 of 14,620".
        const partial = r => r.lines.filter(id => (r.qty[id] ?? 0) < (lineOf(id)?.need ?? 0)).map(id => l10n('workbench.ui.logistics-part-of', '{line} {qty} of {need}', { line: id, qty: count(r.qty[id]), need: count(lineOf(id).need) }));
        routeRows = out.routes.map(r => h('tr', { 'data-route': r.id, tabindex: '0' },
            h('td', {}, r.name),
            h('td', { class: 'num', 'data-partial': partial(r).join('; '), title: partial(r).join('; ') || null }, partial(r).length ? l10n('workbench.ui.logistics-lines-partial', '{lines} ({partial} in part)', { lines: r.lines.length, partial: partial(r).length }) : String(r.lines.length)),
            h('td', { class: 'num' }, days(r.leadTimeDays)),
            h('td', { class: 'num' }, days(r.transitDays)),
            h('td', { class: 'num' }, days(r.arrivalDays)),
            h('td', { class: 'num' }, money(r.cost))));
        legRows = out.legs.map(leg => h('tr', { 'data-leg': leg.id, 'data-route-of': leg.route },
            h('td', {}, `${placeName(leg.from)} → ${placeName(leg.to)}`),
            h('td', {}, [leg.carrier, leg.service].filter(Boolean).join(' ')),
            h('td', { class: 'num' }, days(leg.transitDays)),
            h('td', { class: 'num' }, leg.cost === undefined ? '?' : money({ [leg.currency]: leg.cost })),
            h('td', { class: 'logistics-quote', 'data-quote': leg.quote ? 'asking' : 'none' }, leg.quote ? l10n('workbench.ui.logistics-quote-asking', 'Asking for quotes…') : '—')));
        const orderRows = out.orders.map(o => h('tr', { 'data-order': `${o.line}/${o.offer}${o.alternate ? `/${o.alternate}` : ''}`, class: o.late ? 'late' : null },
            h('td', {}, o.line),
            h('td', {}, o.via ? l10n('workbench.ui.logistics-offer-through', '{offer} through {via}', { offer: o.alternate ? `${o.offer} (${o.alternate})` : o.offer, via: o.via }) : o.alternate ? `${o.offer} (${o.alternate})` : o.offer),
            h('td', { class: 'num' }, count(o.qty)),
            h('td', { class: 'num', title: l10n('workbench.ui.logistics-order-days', 'Lead {lead}, service {service}, transit {transit}', { lead: days(o.leadTimeDays), service: days(o.serviceDays), transit: days(o.transitDays) }) }, days(o.days)),
            h('td', { class: 'num', 'data-order-by': o.orderBy ?? '' }, o.orderBy ? (o.late ? l10n('workbench.ui.logistics-order-late', '{date} (late)', { date: o.orderBy }) : o.orderBy) : '—')));
        const shortRows = out.short.map(sh => h('li', { 'data-short': sh.line },
            l10n('workbench.ui.logistics-short-line', '{name}: {covered} of {need} covered, {short} short', { name: sh.name, covered: count(sh.covered), need: count(sh.need), short: count(sh.short) }),
            '; ',
            sh.next.length ? l10n('workbench.ui.logistics-short-next', 'Next: {offers}', { offers: sh.next.map(n => `${n.offer}${n.alternate ? ` (${n.alternate})` : ''} ${count(n.fills)}${n.confidence === 'indication' ? ` (${l10n('workbench.ui.logistics-indication', 'an indication, not a price')})` : ''}`).join(', ') }) : l10n('workbench.ui.logistics-short-none', 'No other offer fills it')));
        // Stock this order already holds fills a line first; units bought past the need are for the later plan named.
        const stockRows = out.stock.filter(st => st.line).map(st => h('li', { 'data-stock': st.line },
            st.from
                ? l10n('workbench.ui.logistics-on-hand-from', '{line}: {used} of the {qty} on hand, bought ahead by {from}', { line: st.line, used: count(st.used), qty: count(st.qty), from: st.from })
                : l10n('workbench.ui.logistics-on-hand', '{line}: {used} of the {qty} on hand', { line: st.line, used: count(st.used), qty: count(st.qty) })));
        const aheadRows = out.ahead.map(a => h('li', { 'data-ahead': a.line },
            l10n('workbench.ui.logistics-ahead-line', '{line}: {qty} more than this order needs, for {plan}', { line: a.line, qty: count(a.qty), plan: a.for })));
        const cost = h('div', { class: 'logistics-cost', 'data-testid': 'logistics-cost' },
            h('div', {}, l10n('workbench.ui.logistics-goods', 'Goods for {quantity}: {total}', { quantity: out.quantity, total: money(out.goods) })),
            h('div', {}, l10n('workbench.ui.logistics-shipping', 'Shipping, each route once: {total}', { total: money(out.shipping) })),
            ...(Object.keys(out.services).length ? [h('div', {}, l10n('workbench.ui.logistics-services', 'Services (pre-order, sourcing, consignment): {total}', { total: money(out.services) }))] : []),
            h('div', { class: 'logistics-landed' }, l10n('workbench.ui.logistics-landed', 'Landed cost: {total} ({each} per product)', { total: money(out.landed), each: money(out.perProduct) })),
            h('div', {}, l10n('workbench.ui.logistics-arrival', 'Every part at the builder: {days} after order', { days: days(out.arrivalDays) })),
            ...(out.criticalPath.line ? [h('div', { 'data-testid': 'logistics-first-order' }, out.criticalPath.orderBy
                ? l10n('workbench.ui.logistics-first-order-by', 'Order first: {line} from {offer}, {days} before the build, by {date}', { line: out.criticalPath.line, offer: out.criticalPath.offer, days: days(out.criticalPath.days), date: out.criticalPath.orderBy })
                : l10n('workbench.ui.logistics-first-order', 'Order first: {line} from {offer}, {days} before the build', { line: out.criticalPath.line, offer: out.criticalPath.offer, days: days(out.criticalPath.days) }))] : []));
        const problems = [
            ...out.problems.map(p => p.message),
            ...(out.unrouted.length ? [l10n('workbench.ui.logistics-unrouted', '{count, plural, one {# line ships} other {# lines ship}} from a supplier no route names', { count: out.unrouted.length })] : []),
            ...(out.unsourced.length ? [l10n('workbench.ui.logistics-unsourced', '{count, plural, one {# bought line names} other {# bought lines name}} no supplier file', { count: out.unsourced.length })] : []),
        ];
        root.replaceChildren(
            h('h2', {}, input.plan.name ?? input.path),
            h('p', { class: 'muted' }, out.build
                ? l10n('workbench.ui.logistics-builder-on', 'Built at {place} by {date}, {quantity} products, from {boms}', { place: out.builder?.name ?? '—', date: out.build, quantity: out.quantity, boms: input.boms.map(b => b.path).join(', ') || '—' })
                : l10n('workbench.ui.logistics-builder', 'Built at {place}, {quantity} products, from {boms}', { place: out.builder?.name ?? '—', quantity: out.quantity, boms: input.boms.map(b => b.path).join(', ') || '—' })),
            ...(waiting ? [h('p', { class: 'muted', role: 'status', 'data-testid': 'logistics-pricing' }, l10n('workbench.ui.logistics-priced-of', 'BOMs priced: {done} of {all}', { done: input.boms.length - waiting, all: input.boms.length }))] : []),
            canvas,
            h('h3', {}, l10n('workbench.ui.logistics-routes', 'Routes')),
            h('table', { class: 'logistics-table', 'data-testid': 'logistics-routes' },
                h('thead', {}, h('tr', {}, h('th', {}, l10n('workbench.ui.logistics-supplier', 'Supplier')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-lines', 'Lines')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-lead', 'Lead')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-transit', 'Transit')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-arrives', 'Arrives')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-cost', 'Cost')))),
                h('tbody', {}, ...routeRows)),
            h('h3', {}, l10n('workbench.ui.logistics-legs', 'Legs')),
            h('table', { class: 'logistics-table', 'data-testid': 'logistics-legs' },
                h('thead', {}, h('tr', {}, h('th', {}, l10n('workbench.ui.logistics-from-to', 'From → to')), h('th', {}, l10n('workbench.ui.logistics-carrier', 'Carrier')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-transit', 'Transit')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-cost', 'Cost')), h('th', {}, l10n('workbench.ui.logistics-quote', 'Quoted now')))),
                h('tbody', {}, ...legRows)),
            ...(shortRows.length ? [h('h3', {}, l10n('workbench.ui.logistics-short', 'Short')), h('ul', { class: 'logistics-problems', 'data-testid': 'logistics-short' }, ...shortRows)] : []),
            ...(stockRows.length ? [h('h3', {}, l10n('workbench.ui.logistics-on-hand-head', 'On hand')), h('ul', { 'data-testid': 'logistics-stock' }, ...stockRows)] : []),
            ...(aheadRows.length ? [h('h3', {}, l10n('workbench.ui.logistics-ahead', 'Bought ahead')), h('ul', { 'data-testid': 'logistics-ahead' }, ...aheadRows)] : []),
            h('h3', {}, l10n('workbench.ui.logistics-orders', 'Orders')),
            h('table', { class: 'logistics-table', 'data-testid': 'logistics-orders' },
                h('thead', {}, h('tr', {}, h('th', {}, l10n('workbench.ui.logistics-line', 'Line')), h('th', {}, l10n('workbench.ui.logistics-offer', 'Offer')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-qty', 'Qty')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-before-build', 'Before the build')), h('th', { class: 'num' }, l10n('workbench.ui.logistics-order-by', 'Order by')))),
                h('tbody', {}, ...orderRows)),
            cost,
            ...(problems.length ? [h('ul', { class: 'logistics-problems', 'data-testid': 'logistics-problems' }, ...problems.map(p => h('li', {}, p)))] : []),
            h('p', {}, ...Object.keys(input.suppliers).map(p => button(p.split('/').pop(), () => (ctx.openFile ? ctx.openFile(p, undefined, { beside: true }) : ctx.onOpenPath?.(p)), { class: 'quiet', 'data-supplier': p }))));
        root.dataset.logistics = waiting ? 'pricing' : 'read';
        routeRows.forEach(tr => tr.addEventListener('click', () => choose(chosen?.length === 1 && chosen[0] === tr.dataset.route ? [] : [tr.dataset.route])));
        draw();
        quoteLegs(out, legRows, ctx, quotes);
    }
}

export default {
    // Kept across the shell's redraws (registry.js keepAlive): a remount read the plan and asked its roll-ups again, and
    // the exocortex dashboard's redraws mounted each plan three times, six roll-ups in the page's one turn (2026-11-07).
    id: 'logistics', name: 'Logistics plan', icon: 'globe', extensions: [], match: path => /\.logistics\.(?:[jt]sx|py|rs)$/i.test(String(path ?? '')), defaults: true, capabilities: { edit: false }, keepAlive: true,
    mount(container, file, ctx) { return mountLogistics(container, file, ctx); },
};

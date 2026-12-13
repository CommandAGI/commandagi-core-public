/**
 * Make Parts Now (makepartsnow.com/developers, read 2026-11-08; docs/procurement.md § Make Parts Now): SLS, FDM and
 * CNC parts made in the US from a mesh or a STEP file. It has two doors, and this module uses each for what it allows:
 *
 *   quote    its assistant MCP server (https://makepartsnow.com/mcp/assistant), which quotes with no account:
 *            create_upload_link → PUT the file to its signed put_url → quote_part (process, material in words,
 *            quantity). The answer prices every speed; the quote is the Economy speed's parts and its estimated
 *            shipping, with its price breaks and ship date.
 *   order    its agent REST API (https://makepartsnow.com/api/agent/v1, the account's Bearer agent key): POST /uploads,
 *            GET /parts/{id}?wait=20, POST /quotes (the ids from GET /capabilities), then POST /quotes/{id}/pay. Account
 *            credit is applied first: when it covers the total the answer is 409 CREDIT_CONFIRMATION_REQUIRED with a
 *            token, and POST /quotes/{id}/pay?confirm_credit=<token> places the order. When it does not, the answer is
 *            402 (USDC on Base, which this platform does not pay): the order is refused with nothing charged.
 *            Every POST carries an Idempotency-Key from the order's reference (Make Parts Now keeps it 7 days).
 *   status   the full MCP server's get_order (https://makepartsnow.com/mcp, the same key): the REST API has no order read.
 *
 * The account: `makepartsnow.API_KEY` (made by POST /accounts with the owner's acceptance of its agent terms). It ships
 * to the US only.
 */
import { bodyOf, ProviderRefused } from '../shipping.js';

const words = (b) => b?.message ?? b?.error?.message ?? (typeof b === 'string' ? b.slice(0, 200) : null);
const SPEED = 'economy';
const typeOf = (name) => (/\.stl$/i.test(name) ? 'model/stl' : /\.3mf$/i.test(name) ? 'model/3mf' : /\.(step|stp)$/i.test(name) ? 'model/step' : 'application/octet-stream');
const processOf = (need) => {
    const p = String(need.process ?? '').toLowerCase();
    return p.includes('sls') ? 'sls' : p.includes('cnc') || p.includes('mill') ? 'cnc' : 'fdm';
};

let rpc = 0;
/** One MCP tool call over Streamable HTTP (a JSON answer): the tool's structured content, or a refusal. */
async function tool(send, path, name, args, headers = {}) {
    const a = await send({ method: 'POST', path, headers: { accept: 'application/json, text/event-stream', ...headers }, json: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } });
    const b = bodyOf(a, 'Make Parts Now', words);
    if (b?.error) throw new ProviderRefused(`Make Parts Now: ${b.error.message ?? 'refused'}`, 422, b);
    const r = b?.result;
    if (r?.isError) throw new ProviderRefused(`Make Parts Now: ${r.content?.map((c) => c.text).join(' ') ?? 'refused'}`, 422, r);
    return r?.structuredContent ?? JSON.parse(r?.content?.[0]?.text ?? '{}');
}

/** The assistant's quote_part answer → the quote at the Economy speed (pure; tested against a real answer). */
export function quoteAnswer(q, need) {
    if (q.status !== 'ready') throw new ProviderRefused(`Make Parts Now did not price it: ${q.error ?? q.status}${q.review_reasons ? ` (${[].concat(q.review_reasons).join('; ')})` : ''}`, 422, q);
    if (q.currency && q.currency !== 'usd') throw new ProviderRefused(`Make Parts Now quoted in ${q.currency}`, 422, q);
    const o = (q.options ?? []).find((x) => x.service_level === SPEED) ?? (q.options ?? []).find((x) => x.service_level === 'standard');
    if (!o) throw new ProviderRefused('Make Parts Now gave no Economy or Standard price', 422, q);
    const parts = Math.round((o.total_price - o.shipping) * 100);
    const days = o.estimated_ship_date && q.readAt ? Math.max(1, Math.round((Date.parse(o.estimated_ship_date) - Date.parse(q.readAt)) / 86_400_000)) : null;
    return {
        sku: q.quote_id,
        qty: q.quantity ?? need.qty,
        unitCents: Math.round(o.unit_price * 100),
        cents: parts,
        orderCents: Math.round(o.shipping * 100),
        stock: null,
        leadDays: days ? [days + 2, days + 6] : null,
        door: 'api',
        url: q.quote_url,
        source: `Make Parts Now quote_part, ${q.summary} (${o.label}: parts ${o.parts_subtotal}, discount ${o.discount}, shipping ${o.shipping}${o.shipping_estimated ? ' estimated' : ''}), valid until ${String(q.price_valid_until ?? '').slice(0, 10)}`,
        detail: { quoteId: q.quote_id, partId: q.part_id, speed: o.service_level, shipDate: o.estimated_ship_date, dimensionsMm: q.dimensions_mm, priceBreaks: q.price_breaks, config: q.config },
    };
}

export async function quote(need, { send, files, now }) {
    const bytes = await files(need.file);
    if (!bytes) throw new ProviderRefused(`${need.file} could not be read`, 404);
    const name = need.file.split('/').pop();
    const up = await tool(send, '/mcp/assistant', 'create_upload_link', { file_name: name });
    const put = await send({ method: 'PUT', path: new URL(up.put_url).pathname, headers: { 'content-type': typeOf(name) }, raw: bytes });
    if (put.status >= 300) throw new ProviderRefused(`Make Parts Now refused the upload (${put.status})`, put.status, put.body);
    const args = { quantity: need.qty, process: processOf(need), material: need.material, units: 'mm', service_level: null };
    let q = await tool(send, '/mcp/assistant', 'quote_part', { ...args, upload_id: up.upload_id });
    for (let i = 0; i < 6 && q.status === 'processing'; i++) {
        await new Promise((r) => setTimeout(r, 4000));
        q = await tool(send, '/mcp/assistant', 'quote_part', { ...args, part_id: q.part_id });
    }
    return quoteAnswer({ ...q, readAt: new Date(now()).toISOString() }, need);
}

const auth = (f) => ({ authorization: `Bearer ${f.API_KEY}` });

/** The material's id for the process, from GET /capabilities, matched by its name as the design says it. */
export function materialId(caps, process, material) {
    const p = (caps.processes ?? []).find((x) => x.id === process);
    const want = String(material).toLowerCase().replace(/[^a-z0-9]/g, '');
    const m = (p?.materials ?? caps.materials ?? []).find((x) => [x.id, x.name].some((v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '') === want));
    if (!m) throw new ProviderRefused(`Make Parts Now offers no ${material} for ${process}`, 422, null);
    return m.id;
}

export async function order(o, { send, fields, files }) {
    const h = auth(fields);
    const caps = bodyOf(await send({ method: 'GET', path: '/api/agent/v1/capabilities', headers: h }), 'Make Parts Now', words);
    const items = [];
    for (const l of o.lines) {
        const need = o.needs.find((n) => n.id === l.need);
        const bytes = await files(need.file);
        if (!bytes) throw new ProviderRefused(`${need.file} could not be read`, 400);
        const name = need.file.split('/').pop();
        const form = new FormData();
        form.append('file', new Blob([bytes], { type: typeOf(name) }), name);
        form.append('no_controlled_data', 'true');
        const up = bodyOf(await send({ method: 'POST', path: '/api/agent/v1/uploads', headers: { ...h, 'Idempotency-Key': `${o.reference}:${l.need}:upload` }, raw: form }), 'Make Parts Now', words);
        const partId = up.part_id ?? up.id;
        const part = bodyOf(await send({ method: 'GET', path: `/api/agent/v1/parts/${encodeURIComponent(partId)}?wait=20`, headers: h }), 'Make Parts Now', words);
        if (part.status !== 'ready') throw new ProviderRefused(`Make Parts Now could not analyse ${name}: ${part.status}`, 422, part);
        const process = processOf(need);
        items.push({ part_id: partId, quantity: l.qty, config: { units: 'mm', process, material: materialId(caps, process, need.material) } });
    }
    const q = bodyOf(await send({ method: 'POST', path: '/api/agent/v1/quotes', headers: { ...h, 'Idempotency-Key': `${o.reference}:quote` }, json: { items, speed: SPEED } }), 'Make Parts Now', words);
    if (q.blocking) throw new ProviderRefused(`Make Parts Now: ${JSON.stringify(q.blocking).slice(0, 300)}`, 422, q);
    const quoteId = q.id ?? q.quote_id;
    const pay = await send({ method: 'POST', path: `/api/agent/v1/quotes/${encodeURIComponent(quoteId)}/pay`, headers: h });
    if (pay.status === 402) throw new ProviderRefused('Make Parts Now: the account credit does not cover this order (it asked for USDC, which this platform does not pay); nothing was charged. Add credit to the account', 402, pay.body);
    let placed = pay;
    if (pay.status === 409 && pay.body?.code === 'CREDIT_CONFIRMATION_REQUIRED') {
        const token = pay.body.credit_confirmation;
        placed = await send({ method: 'POST', path: `/api/agent/v1/quotes/${encodeURIComponent(quoteId)}/pay?confirm_credit=${encodeURIComponent(token)}`, headers: h });
    }
    const b = bodyOf(placed, 'Make Parts Now', words);
    const ord = b.order ?? b;
    const id = ord.order_number ?? ord.id ?? ord.order_id;
    if (!id) throw Object.assign(Error('Make Parts Now answered without an order'), { status: 502 });
    const total = Number(ord.total ?? ord.total_price ?? q.totals?.total);
    return { supplierOrderId: String(id), ...(Number.isFinite(total) ? { chargedCents: Math.round(total * 100) } : {}), detail: { quoteId, order: ord } };
}

const STATUS = { paid: 'confirmed', in_production: 'in_production', production: 'in_production', shipped: 'shipped', delivered: 'delivered', canceled: 'cancelled', cancelled: 'cancelled', refunded: 'cancelled' };
export async function status(o, { send, fields }) {
    const b = await tool(send, '/mcp', 'get_order', { order_id: o.supplierOrderId }, auth(fields));
    const ord = b.order ?? b;
    const s = String(ord.status ?? '').toLowerCase();
    const t = ord.tracking ?? ord.shipments ?? [];
    return { state: STATUS[s] ?? 'submitted', tracking: [].concat(t).map((x) => ({ carrier: x.carrier ?? null, number: x.tracking_number ?? x.number ?? null, url: x.tracking_url ?? x.url ?? null })).filter((x) => x.number), said: ord.status ?? null };
}

export default {
    service: 'makepartsnow',
    name: 'Make Parts Now',
    kinds: ['print'],
    access: 'makepartsnow.com: quotes need no account (its assistant MCP); orders need an agent account (POST /api/agent/v1/accounts, accepting its agent terms) with prepaid account credit',
    needs: { quote: [], order: ['API_KEY'], status: ['API_KEY'] },
    base: () => 'https://makepartsnow.com',
    quote,
    order,
    status,
};

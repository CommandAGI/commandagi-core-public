/**
 * PCBWay's partner API (api-partner.pcbway.com/Help, read 2026-11-08; docs/procurement.md § PCBWay). Every call is a
 * POST with the partner's key in the `api-key` header (the API answers 401 "need add api-key header" without it).
 *
 *   quote    api/Pcb/PcbQuotation: the board's spec (size, layers, thickness, quantity …) and where it ships → each
 *            build time's price and the shipping cost
 *   order    api/Pcb/PlaceOrder (the Gerber zip in base64, the spec, the build days of the quote) → an order number;
 *            then api/Pcb/ConfirmOrder with PayType AccountPay: paid from the partner's prepaid PCBWay balance
 *   status   api/Pcb/QueryOrderProcess: the processes the order needs and those done
 *
 * The account: `pcbway.API_KEY`, given by PCBWay to an approved partner (anson@pcbway.com). An assembled board (SMT)
 * is not ordered here: PCBWay's assembly API was "under construction" on its page.
 */
import { bodyOf, ProviderRefused } from '../shipping.js';

const words = (b) => b?.ErrorText || null;
function okBody(answer) {
    const b = bodyOf(answer, 'PCBWay', words);
    if (b?.Status !== 'ok') throw new ProviderRefused(`PCBWay: ${b?.ErrorText || 'refused'}`, 422, b);
    return b;
}
/** The quantities PCBWay quotes (its Qty takes a fixed list): the smallest at or above the need. */
export const QTY = [5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 125, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500, 7000, 7500, 8000, 9000, 10000];

/** The board's spec as PcbQuotation takes it: a standard FR-4 board, lead-free HASL, green mask, 1 oz copper. */
export function spec(need, to) {
    const qty = QTY.find((q) => q >= need.qty) ?? QTY.at(-1);
    return {
        BoardType: 'Single PCB', DesignInPanel: 1, Length: need.widthMm, Width: need.heightMm, Qty: qty, Layers: need.layers,
        Material: 'FR-4', FR4Tg: 'TG150', Thickness: need.thicknessMm ?? 1.6, MinTrackSpacing: '6/6mil', MinHoleSize: 0.3,
        SolderMask: 'Green', Silkscreen: 'White', SilkSides: 0, Goldfingers: 'No', SurfaceFinish: 'HASL lead free', AcceptHASLUp: 'Yes',
        ViaProcess: 'Tenting vias', FinishedCopper: '1 oz Cu', RemoveProductNo: 'No', ...(need.layers >= 4 ? { InsideThickness: '1' } : {}),
        ...(to ? { CountryCode: to.country, Postalcode: to.postal ?? '', City: to.city ?? '', ShipType: 1 } : {}),
    };
}

export async function quote(need, { send, shipTo }) {
    if (need.assembly) throw new ProviderRefused('PCBWay assembles no board by API (its SMT API was under construction)', 404);
    const s = spec(need, shipTo);
    const b = okBody(await send({ method: 'POST', path: '/api/Pcb/PcbQuotation', json: s }));
    const standard = (b.priceList ?? []).filter((p) => p.Standard !== false).sort((x, y) => x.Price - y.Price)[0];
    if (!standard) throw new ProviderRefused('PCBWay gave no price for this board', 404);
    const ship = b.Shipping?.ShipCost;
    const shipDays = (String(b.Shipping?.ShipDays ?? '').match(/\d+/g) ?? []).map(Number);
    return {
        sku: null,
        qty: s.Qty,
        cents: Math.round(standard.Price * 100),
        orderCents: Number.isFinite(ship) ? Math.round(ship * 100) : null,
        stock: null,
        leadDays: [standard.BuildDays + (shipDays[0] ?? 0), standard.BuildDays + (shipDays.at(-1) ?? shipDays[0] ?? 0)],
        door: 'api',
        source: `PCBWay partner API PcbQuotation, ${s.Layers} layers ${s.Length} x ${s.Width} mm, qty ${s.Qty}, ${standard.BuildDays} build days`,
        detail: { buildDays: standard.BuildDays, buildText: standard.BuildText, spec: s },
    };
}

const b64 = (bytes) => (typeof Buffer !== 'undefined' ? Buffer.from(bytes).toString('base64') : btoa(String.fromCharCode(...bytes)));

export async function order(o, { send, files }) {
    if (o.lines.length !== 1) throw new ProviderRefused('a PCBWay order is one board; place each board as its own order', 400);
    const line = o.lines[0], need = o.needs.find((n) => n.id === line.need);
    const zip = await files(need.files.gerbers);
    if (!zip) throw new ProviderRefused(`${need.files.gerbers} could not be read`, 400);
    const to = o.shipTo;
    const placed = okBody(await send({ method: 'POST', path: '/api/Pcb/PlaceOrder', json: { ...line.quote.detail.spec, BuildDays: line.quote.detail.buildDays, PcbFileName: need.files.gerbers.split('/').pop(), DataZipFile: b64(zip), PONumber: o.reference } }));
    // The order is in the cart now; ConfirmOrder pays it from the partner's balance. A refusal of the confirm leaves an
    // unpaid order at PCBWay, which the row's detail names.
    let paid;
    try {
        paid = okBody(await send({ method: 'POST', path: '/api/Pcb/ConfirmOrder', json: { OrderNo: placed.OrderNo, PayType: 'AccountPay', ShipType: 1, Country: to.countryName ?? to.country, CountryCode: to.country, State: to.region ?? '', Postalcode: to.postal ?? '', City: to.city, Addr: [to.line1, to.line2].filter(Boolean).join(', '), CompanyName: to.company ?? '', ContactName: to.name ?? '', Tel: to.phone ?? '', BuyerEmail: to.email ?? '' } }));
    } catch (e) {
        // Not a refusal: PCBWay holds order placed.OrderNo, unpaid. Only a person or a status read says what became of it.
        throw Object.assign(Error(`PCBWay placed order ${placed.OrderNo} but did not confirm its payment (${e.message})`), { status: 502 });
    }
    return { supplierOrderId: placed.OrderNo, chargedCents: Number.isFinite(paid.TotalAmount) ? Math.round(paid.TotalAmount * 100) : undefined, detail: { groupNo: paid.GroupNo, deliveryDate: paid.DeliveryDate, price: placed.Price } };
}

export async function status(o, { send }) {
    const b = okBody(await send({ method: 'POST', path: '/api/Pcb/QueryOrderProcess', json: { OrderNo: o.supplierOrderId } }));
    const done = (b.List ?? []).map((x) => x.Name);
    const all = b.AllProcess ?? [];
    return { state: all.length && done.length >= all.length ? 'shipped' : done.length ? 'in_production' : 'confirmed', tracking: [], said: done.at(-1) ?? null };
}

export default {
    service: 'pcbway',
    name: 'PCBWay',
    kinds: ['board'],
    access: 'PCBWay partner API: an approved partner\'s api-key (apply by email to anson@pcbway.com); orders are paid from the prepaid PCBWay balance',
    needs: { quote: ['API_KEY'], order: ['API_KEY'], status: ['API_KEY'] },
    base: () => 'https://api-partner.pcbway.com',
    headers: (f) => ({ 'api-key': f.API_KEY }),
    quote,
    order,
    status,
};

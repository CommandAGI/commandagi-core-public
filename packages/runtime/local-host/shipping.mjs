/**
 * Shipping on this computer (docs/shipping.md): quotes, address checks, labels, tracking, voids and pickups through the
 * one interface (packages/domain/world/shipping.js, its providers in ../../domain/world/shipping/), with this host's
 * service accounts (./secrets.mjs: `SVC__USPS__MAIN__CLIENT_ID` …, `commandagi secret set usps.CLIENT_ID`).
 *
 * A quote and a read need no grant: they spend nothing. A label and a pickup spend money, so each is an act of a
 * principal under a shipping grant (./grants.mjs authorizeShipping), recorded in a run before it is sent:
 *
 *   <folder>/runs/<id>/run.json                      of: the file the shipment is of (a logistics plan, an order), or none
 *   <folder>/runs/<id>/streams/shipment@<host>/      the act (command), the provider's answer (reply), then each
 *                                                    tracking event (event), never rewritten
 *
 * A label bought with a provider's test account is a simulated run; one bought for real is a physical run. A void is
 * safing (it only gives money back) and needs any shipping grant naming the provider. Nothing is retried: a refusal or a
 * lost answer is recorded as it is, and a second attempt is a new act its principal decides on.
 *
 *   POST /ship/quote     { shipment, providers?, want? } → { quotes, chosen, refused }
 *   POST /ship/validate  { provider, address }
 *   POST /ship/buy       { shipment, provider, service | quote, of?, folder? } → { run, label }
 *   POST /ship/track     { run } | { provider, number, carrier? }
 *   POST /ship/void      { run }
 *   POST /ship/pickup    { run, date, … }
 *   GET  /ship/providers → each provider, its operations and whether this host holds an account for it
 *   MCP  ship_quote, ship_validate, ship_buy, ship_track, ship_void, ship_pickup (./mcp.mjs); `commandagi ship …` (./cli.mjs)
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { RunWriter } from '../adapters/streams.js';
import { folderSink } from './control.mjs';
import { accountsHeld, secretsPath } from './secrets.mjs';
import { readGrants, authorizeShipping } from './grants.mjs';
import { createGrantHolds } from './grant-holds.mjs';
import { memoryMarks } from '../../domain/world/services.js';
import { SHIPMENT_CHANNEL, actRecord, actReply, labelOf, trackingRecords, validateAddress, validateShipment, parseWant, PROVIDER_IDS } from '../../domain/world/shipping.js';
import { PROVIDERS, quoteShipment, readWith, actWith, needsOf } from '../../domain/world/shipping/run.js';
import { parseRecords } from '../../domain/world/streams.js';

const refuse = (message, status = 422) => Object.assign(Error(message), { status });

/**
 * `here` (./here.mjs) is the folder a call is about and this host's id, `files` (./catalog.mjs) turns a name into an
 * address and says where a run of a file is written, `userDir` this computer's user level (its secrets and grants).
 */
export function createShipping({ here, files, userDir, grantsFile = path.join(userDir, 'grants.json'), env = process.env, fetchImpl = fetch, now = () => Date.now() }) {
    const marks = memoryMarks(), tokens = new Map(), holds = createGrantHolds(grantsFile);
    const secretsFile = secretsPath(userDir);
    const accounts = async () => accountsHeld(secretsFile, env).catch(() => ({}));
    const accountsFor = async () => { const held = await accounts(); return service => held[service] ?? []; };
    const common = async () => ({ accountsOf: await accountsFor(), marks, fetch: fetchImpl, now, tokens });

    /** The run a call names (an address, an absolute path or a path in the call's folder): its folder, run.json and shipment stream. */
    async function runAt(ref) {
        const at = files.addressFor(String(ref ?? ''), here.folder());
        const dir = here.pathOf(at);
        const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8').catch(() => { throw refuse(`${at} is not a run (no run.json)`, 404); }));
        const strands = (await readdir(path.join(dir, 'streams')).catch(() => [])).filter(n => n.startsWith(`${SHIPMENT_CHANNEL.id}@`));
        const records = [];
        for (const s of strands) records.push(...parseRecords(await readFile(path.join(dir, 'streams', s, 'records.jsonl'), 'utf8').catch(() => '')).records);
        records.sort((a, b) => (a.hlc < b.hlc ? -1 : 1));
        const meta = strands.includes(`${SHIPMENT_CHANNEL.id}@${here.hostId}`) ? JSON.parse(await readFile(path.join(dir, 'streams', `${SHIPMENT_CHANNEL.id}@${here.hostId}`, 'stream.json'), 'utf8')) : null;
        const buy = records.find(r => r.kind === 'command' && r.verb === 'buy');
        return { at, dir, root: path.dirname(path.dirname(dir)), rootAddress: at.split('/').slice(0, -2).join('/'), run, records, meta, buy, label: labelOf(records) };
    }
    /** Hold a run again to append to it: this host's own strand of it, as RunWriter.resume reads it. */
    async function writerOf(r) {
        const writer = await RunWriter.resume(folderSink(r.root), { run: r.run, strands: r.meta ? [{ meta: r.meta }] : [], replica: here.hostId });
        return { writer, stream: await writer.open(null, SHIPMENT_CHANNEL) };
    }

    /** The grant an act needs, held for its daily bound until the act is recorded. */
    async function grantFor(who, { at, op, provider, cost }) {
        const grants = await readGrants(grantsFile);
        const bounded = grants.filter(g => g.carriers && g.perDay && g.principal === who.principal);
        return holds.take(bounded, g => holds.spentUnder(g.id, now()), boughtToday => authorizeShipping(grants, { principal: who.principal, account: who.account ?? null, at, op, provider, cost, now: now(), boughtToday }));
    }

    const api = {
        /** Each provider: what it offers, the fields its account needs, and whether this host holds one. */
        async providers() {
            const held = await accounts();
            return PROVIDER_IDS.map(id => { const p = PROVIDERS[id]; return { id, name: p.name, carriers: p.carriers, operations: p.operations, estimate: !!p.estimate, ...(p.service ? { service: p.service, needs: needsOf(p, 'quote'), accounts: (held[p.service] ?? []).map(a => a.id) } : { accounts: [] }) }; });
        },
        async quote(who, body = {}) {
            const shipment = body.shipment ?? body;
            return quoteShipment(shipment, { ...await common(), providers: body.providers ?? null, want: body.want ?? null });
        },
        async validate(who, { provider, address } = {}) {
            return readWith(provider, 'validate', validateAddress(address), await common());
        },
        /**
         * Buy a label. `quote` (one of a quote call's quotes) or `service` names what is bought; the cost bound of the
         * grant is held to the quote's cost (a label with no quote under a cost bound is refused). The run is written,
         * the act recorded, then the act is sent once. → { run, state, label?, error? }.
         */
        async buy(who, { shipment: input, provider, service, quote = null, of = null, folder = null } = {}) {
            const s = validateShipment(input);
            if (!PROVIDER_IDS.includes(provider)) throw refuse(`provider is one of ${PROVIDER_IDS.join(', ')}`, 400);
            if (provider === 'usps-retail') throw refuse('usps-retail is USPS\'s published price table: its quotes are estimates, never bought. Buy through usps, or an aggregator', 400);
            const svc = quote?.service ?? service ?? (s.want ? parseWant(s.want).service : null);
            if (!svc) throw refuse('name the service to buy (service, or a quote from a quote call)', 400);
            if (quote && quote.provider !== provider) throw refuse(`the quote is ${quote.provider}'s, not ${provider}'s`, 400);
            const file = of ? await files.file(files.addressFor(of, folder ?? here.folder())) : null;
            const place = files.runRoot(file, folder ?? here.folder());
            const cost = quote?.cost ?? null;
            const hold = await grantFor(who, { at: place.root, op: 'buy', provider, cost });
            let run = null, stream = null;
            try {
                const out = await actWith(provider, 'buy', s, { ...await common(), options: { service: svc, carrier: quote?.carrier ?? null, quote }, before: async ({ account, environment }) => {
                    await hold.keep();
                    run = await RunWriter.start(folderSink(place.abs), { of: file, ofRef: place.ofRef, reality: environment === 'test' ? 'simulation' : 'physical', kind: 'recipe', replica: here.hostId, title: `${PROVIDERS[provider].name} label, ${s.from.postal ?? s.from.country} → ${s.to.postal ?? ''} ${s.to.country}`.slice(0, 300) });
                    stream = await run.open(null, SHIPMENT_CHANNEL);
                    stream.append(actRecord({ op: 'buy', by: who.principal, grant: hold.grant.id, provider, account, environment, quote: quote ?? { carrier: PROVIDERS[provider].carriers[0], service: svc }, cost, shipment: { from: s.from, to: s.to, parcels: s.parcels, ...(s.customs ? { customs: s.customs } : {}) } }));
                    await stream.flush();
                    await hold.spend(now());
                } });
                const src = run.run.reality === 'simulation' ? 'sim' : 'device';
                const label = out.state === 'done' ? { provider, carrier: out.value.carrier ?? quote?.carrier ?? PROVIDERS[provider].carriers[0], service: svc, trackingNumber: out.value.trackingNumber, ...(out.value.shipmentId ? { shipmentId: out.value.shipmentId } : {}), ...(out.value.trackerId ? { trackerId: out.value.trackerId } : {}), cost: out.value.cost, ...(out.value.url ? { url: out.value.url } : {}), ...(out.value.deliveryDate ? { deliveryDate: out.value.deliveryDate } : {}), international: s.from.country !== s.to.country } : null;
                stream.append(actReply({ op: 'buy', src, state: out.state === 'done' ? 'bought' : out.state, label, error: out.error ?? null, status: out.status ?? null }));
                await stream.flush();
                await run.close({ reason: out.state === 'done' ? 'label bought; tracking appends to this run' : `label ${out.state}` }).catch(() => { });
                return { run: `${place.root}/runs/${run.id}`, state: out.state === 'done' ? 'bought' : out.state, reality: run.run.reality, ...(label ? { label: { ...label, ...(out.value.image ? { image: out.value.image } : {}) } } : {}), ...(out.error ? { error: out.error } : {}) };
            }
            finally {
                await hold.release();
            }
        },
        /** Tracking: of a run (its label; the new events are appended to it), or of a number (read only). */
        async track(who, { run: ref = null, provider = null, number = null, carrier = null } = {}) {
            if (!ref) {
                if (!provider || !number) throw refuse('name a run, or a provider and a tracking number', 400);
                return readWith(provider, 'track', String(number), { ...await common(), options: { carrier } });
            }
            const r = await runAt(ref);
            if (!r.label) throw refuse(`${r.at} holds no bought label to track`, 409);
            const t = await readWith(r.label.provider, 'track', r.label.trackingNumber, { ...await common(), options: { carrier: r.label.carrier } });
            const fresh = trackingRecords(r.records, t.events, r.run.reality === 'simulation' ? 'sim' : 'device');
            if (fresh.length || !r.records.some(x => x.kind === 'state' && x.status === t.status)) {
                const { writer, stream } = await writerOf(r);
                for (const rec of fresh) stream.append(rec);
                stream.append({ kind: 'state', src: r.run.reality === 'simulation' ? 'sim' : 'device', status: t.status });
                await stream.flush();
                await writer.close({ reason: 'tracking read' }).catch(() => { });
            }
            return { run: r.at, ...t, added: fresh.length };
        },
        /** Void the run's label: recorded, then sent once. Safing: any shipping grant naming the provider covers it. */
        async void(who, { run: ref } = {}) {
            const r = await runAt(ref);
            if (!r.label) throw refuse(`${r.at} holds no bought label to void`, 409);
            const grants = await readGrants(grantsFile);
            const grant = authorizeShipping(grants, { principal: who.principal, account: who.account ?? null, at: r.rootAddress, op: 'void', provider: r.label.provider, now: now() });
            const { writer, stream } = await writerOf(r);
            const out = await actWith(r.label.provider, 'void', r.label, { ...await common(), before: async ({ account, environment }) => {
                stream.append(actRecord({ op: 'void', by: who.principal, grant: grant.id, provider: r.label.provider, account, environment, label: { trackingNumber: r.label.trackingNumber, ...(r.label.shipmentId ? { shipmentId: r.label.shipmentId } : {}) } }));
                await stream.flush();
            } });
            const state = out.state === 'done' ? out.value.state : out.state;
            stream.append(actReply({ op: 'void', src: r.run.reality === 'simulation' ? 'sim' : 'device', state, error: out.error ?? null, status: out.status ?? null }));
            await stream.flush();
            await writer.close({ reason: `void ${state}` }).catch(() => { });
            return { run: r.at, state, ...(out.error ? { error: out.error } : {}) };
        },
        /** A pickup of the run's label: an act under the grant (a carrier may charge for it), recorded, then sent once. */
        async pickup(who, { run: ref, date, address = null, ready, close, instructions } = {}) {
            const r = await runAt(ref);
            if (!r.label) throw refuse(`${r.at} holds no bought label to pick up`, 409);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) throw refuse('date is the day of the pickup, YYYY-MM-DD', 400);
            const from = validateAddress(address ?? r.buy?.shipment?.from, 'address');
            const hold = await grantFor(who, { at: r.rootAddress, op: 'pickup', provider: r.label.provider, cost: null });
            try {
                const { writer, stream } = await writerOf(r);
                const out = await actWith(r.label.provider, 'pickup', { address: from, date, ready, close, instructions, shipmentId: r.label.shipmentId, kg: r.buy?.shipment?.parcels?.reduce((t, p) => t + p.kg, 0) }, { ...await common(), before: async ({ account, environment }) => {
                    await hold.keep();
                    stream.append(actRecord({ op: 'pickup', by: who.principal, grant: hold.grant.id, provider: r.label.provider, account, environment, label: { trackingNumber: r.label.trackingNumber } }));
                    await stream.flush();
                } });
                stream.append(actReply({ op: 'pickup', src: r.run.reality === 'simulation' ? 'sim' : 'device', state: out.state === 'done' ? 'scheduled' : out.state, label: out.state === 'done' ? out.value : null, error: out.error ?? null, status: out.status ?? null }));
                await stream.flush();
                await writer.close({ reason: 'pickup' }).catch(() => { });
                return { run: r.at, state: out.state === 'done' ? 'scheduled' : out.state, ...(out.state === 'done' ? { pickup: out.value } : {}), ...(out.error ? { error: out.error } : {}) };
            }
            finally {
                await hold.release();
            }
        },
    };
    return api;
}

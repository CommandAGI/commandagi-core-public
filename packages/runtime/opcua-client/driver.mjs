/**
 * Host driver `opcua-tcp`: an OPC UA server (IEC 62541) over opc.tcp, through node-opcua. Format `opc-ua`; node ids,
 * the node-set mapping and the value checks in packages/domain/world/protocols/opcua.js (docs/devices.md § OPC UA).
 *
 * - Open connects once (no reconnection strategy), reads the server's BuildInfo and NamespaceArray, resolves the
 *   channel's nodes and methods, and subscribes to every node's Value. Each change is one state record with the
 *   server's source and server timestamps and the value's quality; a value whose quality is Bad is unknown.
 * - `read` and `browse` only read. `write` (`values` by node key) and `call` (a method by key, its inputs as `values`
 *   by argument name) change the machine: the session must be armed for the exact unit (./arming.mjs, by a principal
 *   holding a standing grant), the node must be declared `write: true`, the method declared on the channel, and each
 *   value must fit the node's or the argument's own type. Every write and call is recorded before it is sent, and sent
 *   once. The server's answer is an ack or a reply; neither says the machine reached the value (the subscription does).
 * - `stop` is never gated: it disarms and calls each method the channel declares `safing`, once each, recorded first.
 * - A lost link (the socket closes, the subscription ends, or no publish answer within its keep-alive) is recorded
 *   once as `state: unknown`; the client disconnects and nothing reconnects or resends. A write or a call in flight
 *   then is unknown: its record says so.
 */
import os from 'node:os';
import path from 'node:path';
import { OPCUAClient, OPCUACertificateManager, AttributeIds, ClientSubscription, ClientMonitoredItem, TimestampsToReturn, MessageSecurityMode, SecurityPolicy, BrowseDirection, NodeClass, Variant, UserTokenType } from 'node-opcua';
import { createArming } from '../local-host/drivers/arming.mjs';
import { resolveNodeId, portableNodeId, valueProblem, opcuaChannelProblems } from '../../domain/world/protocols/opcua.js';

const refuse = (message, extra = {}) => Object.assign(Error(message), { status: 422, safety: true, ...extra });
const SERVER_NAMESPACES = 'ns=0;i=2255', BUILD_INFO = 'ns=0;i=2260', OBJECTS = 'i=85';
const MODES = { None: MessageSecurityMode.None, Sign: MessageSecurityMode.Sign, SignAndEncrypt: MessageSecurityMode.SignAndEncrypt };
const POLICIES = { None: SecurityPolicy.None, Basic256Sha256: SecurityPolicy.Basic256Sha256, Aes128_Sha256_RsaOaep: SecurityPolicy.Aes128_Sha256_RsaOaep, Aes256_Sha256_RsaPss: SecurityPolicy.Aes256_Sha256_RsaPss };

/** A Variant's value as JSON: typed arrays as arrays, dates as ISO text, localized text and qualified names as text. */
function plain(v) {
    if (v === null || v === undefined)
        return null;
    if (ArrayBuffer.isView(v))
        return Array.from(v);
    if (Array.isArray(v))
        return v.map(plain);
    if (v instanceof Date)
        return v.toISOString();
    if (typeof v === 'bigint')
        return Number(v);
    if (typeof v === 'object')
        return v.text ?? v.name ?? String(v);
    return v;
}

function endpointOf(config) {
    const text = String(config.endpoint ?? '').trim();
    if (!/^opc\.tcp:\/\/[^\s/]+/.test(text))
        throw Error('the server\'s endpoint is required (opc.tcp://host:4840/path)');
    return text;
}

/** The client: one connection, never re-established by the library (a lost link is a fact to record, not to hide). */
async function connect(config, services) {
    const mode = MODES[config.securityMode || 'None'], policy = POLICIES[config.securityPolicy || 'None'];
    if (mode === undefined || policy === undefined)
        throw Error('security mode is None, Sign or SignAndEncrypt; policy None, Basic256Sha256, Aes128_Sha256_RsaOaep or Aes256_Sha256_RsaPss');
    const pki = config.pkiDir ?? services?.pkiDir;
    if (!pki)
        throw Error('the host keeps no folder for its OPC UA certificate');
    // The client's own certificate lives in the host's user folder, never node-opcua's default in the home folder.
    const clientCertificateManager = new OPCUACertificateManager({ rootFolder: path.join(pki, 'opcua'), automaticallyAcceptUnknownCertificate: config.trustServer === true });
    await clientCertificateManager.initialize();
    const client = OPCUAClient.create({
        applicationName: `CommandAGI host ${os.hostname()}`,
        applicationUri: `urn:commandagi:host:${os.hostname()}`,
        endpointMustExist: false,
        connectionStrategy: { maxRetry: 0, initialDelay: 100, maxDelay: 200 },
        keepSessionAlive: true,
        securityMode: mode,
        securityPolicy: policy,
        clientCertificateManager,
        transportTimeout: Number(config.timeoutMs ?? 10000)
    });
    await client.connect(endpointOf(config));
    const password = config.password ?? (config.passwordSecret && services?.secret ? await services.secret(config.passwordSecret) : undefined);
    const identity = config.username ? { type: UserTokenType.UserName, userName: String(config.username), password: String(password ?? '') } : { type: UserTokenType.Anonymous };
    try {
        return { client, session: await client.createSession(identity) };
    }
    catch (e) {
        await client.disconnect().catch(() => { });
        throw e;
    }
}

/** The server's name and version, from its BuildInfo. */
async function buildInfo(session) {
    const dv = await session.read({ nodeId: BUILD_INFO, attributeId: AttributeIds.Value });
    const b = dv.value?.value ?? {};
    return { product: b.productName ?? null, manufacturer: b.manufacturerName ?? null, version: b.softwareVersion ?? null, uri: b.productUri ?? null };
}

export async function identity({ config = {}, services = {} }) {
    const { client, session } = await connect(config, services);
    try {
        const b = await buildInfo(session);
        return { firmware: [b.manufacturer, b.product, b.version].filter(Boolean).join(' ') || undefined, ...(b.uri ? { serial: b.uri } : {}) };
    }
    finally {
        await session.close().catch(() => { });
        await client.disconnect().catch(() => { });
    }
}

export async function open({ channel = {}, unit = {}, config = {}, services = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onLink = () => { } }) {
    const problems = opcuaChannelProblems(channel);
    if (problems.length)
        throw Error(`channel ${channel.id}: ${problems.join('; ')}`);
    const { client, session } = await connect(config, services);
    let lost = null, closed = false, subscription = null, watchdog = null, lastHeard = Date.now();
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(lost ? 'link lost · state unknown' : s, busy), idleMs: config.idleMs, label: 'machine', minGapMs: 0, perMinute: Infinity });
    const teardown = () => {
        clearInterval(watchdog);
        subscription?.terminate().catch(() => { });
        session.close().catch(() => { });
        client.disconnect().catch(() => { });
    };
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        gate.disarm(`link lost (${reason})`);
        onRecord({ src: 'device', kind: 'state', status: 'unknown', reason });
        onLog(`! link lost: ${reason}; state unknown (reconnect to go on; nothing is resent)`);
        onStatus('link lost · state unknown', false);
        onLink('lost');
        teardown();
    }
    client.on('connection_lost', () => lose('the connection closed'));
    client.on('close', () => lose('the connection closed'));
    let namespaces, nodes, methods, server;
    try {
        server = await buildInfo(session);
        namespaces = (await session.read({ nodeId: SERVER_NAMESPACES, attributeId: AttributeIds.Value })).value.value;
        nodes = new Map();
        for (const n of channel.nodes ?? []) {
            const nodeId = resolveNodeId(n.node, namespaces);
            const t = await session.read({ nodeId, attributeId: AttributeIds.DataType });
            if (t.statusCode.isNotGood())
                throw Error(`node ${n.key} (${n.node}): ${t.statusCode.name}`);
            const dt = t.value.value;
            nodes.set(n.key, { ...n, nodeId, typeId: dt.namespace === 0 ? Number(dt.value) : null });
        }
        methods = new Map();
        for (const m of channel.methods ?? []) {
            const methodId = resolveNodeId(m.method, namespaces), objectId = resolveNodeId(m.object, namespaces);
            const { inputArguments = [] } = await session.getArgumentDefinition(methodId);
            methods.set(m.key, { ...m, methodId, objectId, inputs: inputArguments.map(a => ({ name: a.name, typeId: a.dataType.namespace === 0 ? Number(a.dataType.value) : null, rank: a.valueRank })) });
        }
    }
    catch (e) {
        closed = true;
        teardown();
        throw Error(`the server's channel ${channel.id} does not resolve: ${e.message}`);
    }
    onRecord({ src: 'device', kind: 'state', status: 'connected', server: [server.manufacturer, server.product, server.version].filter(Boolean).join(' ') });
    onLog(`connected to ${server.product ?? 'an OPC UA server'} at ${config.endpoint}: ${nodes.size} nodes, ${methods.size} methods · disarmed`);
    // Every number the channel holds now, so the newest state alone answers an interlock; a Bad value leaves it.
    const known = {};
    const record = (key, n, dv) => {
        lastHeard = Date.now();
        const good = dv.statusCode.isGood(), bad = dv.statusCode.isBad();
        const value = bad ? null : plain(dv.value?.value);
        if (!bad && typeof value === 'number' && Number.isFinite(value))
            known[key] = value;
        else
            delete known[key];
        onRecord({ src: 'device', kind: 'state', status: 'connected', node: key, quality: dv.statusCode.name, value, ...(dv.sourceTimestamp ? { sourceTimestamp: dv.sourceTimestamp.toISOString() } : {}), ...(dv.serverTimestamp ? { serverTimestamp: dv.serverTimestamp.toISOString() } : {}), ...(bad ? { unknown: true } : !good ? { uncertain: true } : {}), values: { ...known } });
    };
    // A subscription answers each publish within its keep-alive, even with no change; silence for three of them is a lost link.
    const publishingMs = Number(channel.publishingMs ?? 250), keepAlive = 10;
    if (nodes.size) {
        subscription = ClientSubscription.create(session, { requestedPublishingInterval: publishingMs, requestedLifetimeCount: keepAlive * 6, requestedMaxKeepAliveCount: keepAlive, maxNotificationsPerPublish: 1000, publishingEnabled: true, priority: 10 });
        subscription.on('keepalive', () => { lastHeard = Date.now(); });
        subscription.on('terminated', () => lose('the server ended the subscription'));
        for (const [key, n] of nodes) {
            const item = ClientMonitoredItem.create(subscription, { nodeId: n.nodeId, attributeId: AttributeIds.Value }, { samplingInterval: n.samplingMs ?? publishingMs, discardOldest: true, queueSize: 10 }, TimestampsToReturn.Both);
            item.on('changed', dv => record(key, n, dv));
        }
        const silence = Math.max(3 * publishingMs * keepAlive, Number(config.silenceMs ?? 5000));
        watchdog = setInterval(() => { if (Date.now() - lastHeard > silence) lose(`no publish answer for ${silence} ms`); }, Math.min(silence / 4, 1000));
        watchdog.unref?.();
    }
    const live = () => {
        if (lost)
            throw refuse(`link lost: ${lost}; reconnect to go on`, { status: 502 });
    };
    const strip = r => { const { t: _t, seq: _s, kind: _k, src: _src, ...rest } = r; return rest; };
    /** One request that changes the machine: recorded first, sent once; a link lost during it leaves it unknown. */
    async function once(command, request) {
        onRecord({ src: 'operator', kind: 'command', ...command });
        try {
            return await request();
        }
        catch (e) {
            onRecord({ src: 'operator', kind: 'note', unknown: { verb: command.verb }, text: `no answer to ${command.verb}: ${e.message}; whether the server acted is unknown, and nothing is resent` });
            lose(e.message);
            return { status: 'unknown', note: 'the request went out and no answer came; what the machine did is unknown' };
        }
    }
    function writeRequest(values) {
        if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length)
            throw refuse('write names its values: { values: { <node key>: value } }');
        return Object.entries(values).map(([key, value]) => {
            const n = nodes.get(key);
            if (!n)
                throw refuse(`${key} is not a node of this channel: nothing was sent`);
            if (n.write !== true)
                throw refuse(`${key} is not declared writable on this channel (write: true): nothing was sent`);
            const problem = valueProblem(value, n.typeId);
            if (problem)
                throw refuse(`${key}: ${problem}; nothing was sent`);
            return { key, nodeId: n.nodeId, attributeId: AttributeIds.Value, value: { value: new Variant({ dataType: n.typeId, value }) } };
        });
    }
    function callRequest(key, values = {}) {
        const m = methods.get(key);
        if (!m)
            throw refuse(`${String(key).slice(0, 40)} is not a method of this channel: nothing was sent`);
        const extra = Object.keys(values ?? {}).filter(k => !m.inputs.some(a => a.name === k));
        if (extra.length)
            throw refuse(`${key} takes no argument ${extra.join(', ')} (it takes ${m.inputs.map(a => a.name).join(', ') || 'none'}): nothing was sent`);
        const inputArguments = m.inputs.map(a => {
            if (!(a.name in (values ?? {})))
                throw refuse(`${key} needs ${a.name}: nothing was sent`);
            if (a.rank !== -1)
                throw refuse(`${key}'s ${a.name} is an array, which this channel does not send`);
            const problem = valueProblem(values[a.name], a.typeId);
            if (problem)
                throw refuse(`${key}'s ${a.name}: ${problem}; nothing was sent`);
            return new Variant({ dataType: a.typeId, value: values[a.name] });
        });
        return { m, request: { objectId: m.objectId, methodId: m.methodId, inputArguments } };
    }
    async function call(m, request, command) {
        const out = await once(command, () => session.call(request));
        if (out.status === 'unknown')
            return out;
        const quality = out.statusCode.name;
        if (out.statusCode.isGood()) {
            onRecord({ src: 'device', kind: 'ack', method: m.key, quality, ...(out.outputArguments?.length ? { outputs: out.outputArguments.map(v => plain(v.value)) } : {}) });
            return { status: 'called', quality, note: 'the server ran the method; its effect is what the subscription reads next' };
        }
        onRecord({ src: 'device', kind: 'reply', method: m.key, quality });
        return { status: 'refused', quality, note: `the server refused ${m.key}: ${quality}` };
    }
    async function browse(at) {
        const nodeId = at ? (nodes.get(at)?.nodeId ?? resolveNodeId(at, namespaces)) : OBJECTS;
        const r = await session.browse({ nodeId, browseDirection: BrowseDirection.Forward, includeSubtypes: true, nodeClassMask: 0, resultMask: 63 });
        if (r.statusCode.isNotGood())
            throw refuse(`browse ${at}: ${r.statusCode.name}`, { safety: false });
        return r.references.map(ref => ({ browseName: ref.browseName.toString(), node: portableNodeId(ref.nodeId.toString(), namespaces), nodeClass: NodeClass[ref.nodeClass], ...(ref.typeDefinition ? { typeDefinition: portableNodeId(ref.typeDefinition.toString(), namespaces) } : {}) }));
    }
    const session_ = {
        get status() { return lost ? 'link lost · state unknown' : gate.status; },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        server,
        async send(r) {
            const verb = r?.verb;
            if (verb === 'arm')
                return gate.arm(r);
            if (verb === 'disarm' || verb === 'stop')
                return session_.stop();
            if (verb === 'read') {
                live();
                const keys = r.node === undefined ? [...nodes.keys()] : [r.node];
                const list = keys.map(k => { const n = nodes.get(k); if (!n) throw refuse(`${String(k).slice(0, 40)} is not a node of this channel`, { safety: false }); return [k, n]; });
                onRecord({ src: 'operator', kind: 'command', ...strip(r) });
                const dvs = await session.read(list.map(([, n]) => ({ nodeId: n.nodeId, attributeId: AttributeIds.Value })));
                const read = Object.fromEntries(list.map(([k], i) => [k, { value: dvs[i].statusCode.isBad() ? null : plain(dvs[i].value?.value), quality: dvs[i].statusCode.name }]));
                onRecord({ src: 'device', kind: 'reply', read });
                return { status: 'answered', read };
            }
            if (verb === 'browse') {
                live();
                onRecord({ src: 'operator', kind: 'command', ...strip(r) });
                const references = await browse(r.node);
                onRecord({ src: 'device', kind: 'reply', references });
                return { status: 'answered', references };
            }
            if (verb === 'write') {
                live();
                const list = writeRequest(r.values);
                return gate.act(async () => {
                    const out = await once({ verb: 'write', values: r.values }, () => session.write(list.map(({ key: _k, ...w }) => w)));
                    if (out.status === 'unknown')
                        return out;
                    const results = Object.fromEntries(list.map(({ key }, i) => [key, out[i].name]));
                    for (const [i, { key }] of list.entries())
                        onRecord({ src: 'device', kind: out[i].isGood() ? 'ack' : 'reply', node: key, quality: out[i].name });
                    const good = out.every(s => s.isGood());
                    return { status: good ? 'written' : 'refused', results, note: good ? 'the server took the values; what the machine does with them is what the subscription reads next' : 'the server refused some values: see results' };
                });
            }
            if (verb === 'call') {
                live();
                const { m, request } = callRequest(r.method, r.values);
                const command = { verb: 'call', method: m.key, ...(r.values ? { values: r.values } : {}) };
                // A method declared safing only makes the machine safer: it needs no arming, like stop.
                return m.safing ? call(m, request, command) : gate.act(() => call(m, request, command));
            }
            throw refuse(`${String(verb).slice(0, 40)} is not a command of this channel (read, browse, write, call, arm, disarm, stop): nothing was sent`);
        },
        /** The safing action: never gated; each safing method once, recorded first. Never throws. */
        async stop() {
            onRecord({ src: 'operator', kind: 'command', verb: 'stop' });
            gate.disarm('stop');
            const safing = [...methods.values()].filter(m => m.safing);
            if (lost)
                return { stopped: false, reason: `link lost (${lost}); the machine's state is unknown — use its own stop` };
            if (!safing.length)
                return { stopped: true, note: 'disarmed: the channel declares no safing method, so nothing was sent to the machine' };
            const results = {};
            for (const m of safing) {
                const out = await call(m, { objectId: m.objectId, methodId: m.methodId, inputArguments: [] }, { verb: 'call', method: m.key, safing: true });
                results[m.key] = out.quality ?? out.status;
            }
            return { stopped: Object.values(results).every(q => q === 'Good'), results };
        },
        async close() {
            closed = true;
            gate.close();
            teardown();
        }
    };
    return session_;
}

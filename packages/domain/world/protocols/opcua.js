/**
 * OPC UA (IEC 62541) as data: node ids, a node set's variables and methods as a channel, and the checks a write or a call
 * passes before the client library sends it. Pure: the session is the local host's driver over node-opcua
 * (packages/runtime/opcua-client, docs/devices.md § OPC UA).
 *
 * A channel names nodes by namespace URI (`nsu=<uri>;s=Name`, Part 6 § 5.3.1.10), because a server numbers its
 * namespaces itself: the same node set loads as ns=1 on one server and ns=4 on another. The driver reads the server's
 * NamespaceArray and resolves each node once, at open.
 */
import { parseXml, kids, kid, attr, textOf } from '../xml.js';

const ID_KINDS = 'isgb';
/** `ns=<n>;<i|s|g|b>=<id>` or `nsu=<uri>;<i|s|g|b>=<id>`, or the bare `i=85` of namespace 0: `{ ns?, nsu?, kind, id }`. */
export function parseNodeId(text) {
    const s = String(text ?? '').trim();
    const m = /^(?:(ns|nsu)=([^;]+);)?([isgb])=(.+)$/s.exec(s);
    if (!m || !ID_KINDS.includes(m[3]))
        throw Error(`opc-ua: "${s.slice(0, 80)}" is not a node id (ns=1;s=Name, nsu=<uri>;i=1000, i=85)`);
    if (m[3] === 'i' && !/^\d+$/.test(m[4]))
        throw Error(`opc-ua: a numeric node id is a whole number (${s.slice(0, 80)})`);
    if (m[1] === 'ns' && !/^\d+$/.test(m[2]))
        throw Error(`opc-ua: a namespace index is a whole number (${s.slice(0, 80)})`);
    return { ...(m[1] === 'ns' ? { ns: Number(m[2]) } : m[1] === 'nsu' ? { nsu: m[2] } : { ns: 0 }), kind: m[3], id: m[4] };
}

/** A node id the server can read: a namespace URI becomes the server's index for it (its NamespaceArray). */
export function resolveNodeId(text, namespaces) {
    const n = parseNodeId(text);
    let ns = n.ns;
    if (n.nsu !== undefined) {
        ns = namespaces.indexOf(n.nsu);
        if (ns < 0)
            throw Error(`opc-ua: the server has no namespace ${n.nsu}`);
    }
    return `ns=${ns};${n.kind}=${n.id}`;
}

/** The other way: a node id of the server's numbering as the channel writes it (`nsu=`, except namespace 0). */
export function portableNodeId(text, namespaces) {
    const n = parseNodeId(text);
    if (n.nsu !== undefined || n.ns === 0)
        return n.ns === 0 ? `${n.kind}=${n.id}` : String(text);
    const uri = namespaces[n.ns];
    return uri ? `nsu=${uri};${n.kind}=${n.id}` : String(text);
}

/** The built-in types a write or a call argument may carry (Part 6 § 5.1.2, their ids), with the numbers each holds. */
export const BUILT_IN = Object.freeze({
    1: { name: 'Boolean' },
    2: { name: 'SByte', int: [-128, 127] },
    3: { name: 'Byte', int: [0, 255] },
    4: { name: 'Int16', int: [-32768, 32767] },
    5: { name: 'UInt16', int: [0, 65535] },
    6: { name: 'Int32', int: [-2147483648, 2147483647] },
    7: { name: 'UInt32', int: [0, 4294967295] },
    8: { name: 'Int64', int: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] },
    9: { name: 'UInt64', int: [0, Number.MAX_SAFE_INTEGER] },
    10: { name: 'Float', float: 3.4028234663852886e38 },
    11: { name: 'Double', float: Number.MAX_VALUE },
    12: { name: 'String' }
});
const BY_NAME = Object.fromEntries(Object.entries(BUILT_IN).map(([id, t]) => [t.name, Number(id)]));
/** A type named in a node set (`Double`, `i=11`, `ns=0;i=11`) as its built-in id, or null for any other type. */
export function builtInType(name) {
    if (name === undefined || name === null)
        return null;
    if (BY_NAME[name] !== undefined)
        return BY_NAME[name];
    try {
        const n = parseNodeId(name);
        return n.ns === 0 && n.kind === 'i' && BUILT_IN[n.id] ? Number(n.id) : null;
    }
    catch {
        return null;
    }
}

/** Why `value` cannot be sent as built-in type `typeId`, or null. Nothing is converted: a string is not a number. */
export function valueProblem(value, typeId) {
    const t = BUILT_IN[typeId];
    if (!t)
        return `the node's type (${typeId}) is not one this channel writes (Boolean, the integers, Float, Double, String)`;
    if (t.name === 'Boolean')
        return typeof value === 'boolean' ? null : `${t.name} takes true or false`;
    if (t.name === 'String')
        return typeof value === 'string' && value.length <= 4096 ? null : `${t.name} takes text of at most 4096 characters`;
    if (typeof value !== 'number' || !Number.isFinite(value))
        return `${t.name} takes a finite number`;
    if (t.int && (!Number.isInteger(value) || value < t.int[0] || value > t.int[1]))
        return `${t.name} takes a whole number from ${t.int[0]} to ${t.int[1]}`;
    if (t.float && Math.abs(value) > t.float)
        return `${t.name} cannot hold ${value}`;
    return null;
}

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const keyOf = browseName => {
    const name = String(browseName ?? '').replace(/^\d+:/, '').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^[^A-Za-z]+/, '');
    return (name.charAt(0).toLowerCase() + name.slice(1)).slice(0, 64) || 'node';
};

/**
 * A channel from a node set (the UANodeSet XML of Part 6 Annex F): each UAVariable under `root` (a node id, or every
 * object of the set) is a node the channel subscribes to, writable where its AccessLevel has CurrentWrite (bit 1), and
 * each UAMethod a method it may call. `safing` names the methods (by browse name) that only make the machine safer: stop
 * calls them, unarmed. What a person or an agent writes into definition.tsx; nothing reads the node set at run time.
 */
export function nodeSetChannel(xml, { id = 'opcua', root, safing = [] } = {}) {
    const doc = parseXml(xml);
    if (doc.local !== 'UANodeSet')
        throw Error(`opc-ua: <${doc.local}> is not a UANodeSet`);
    const uris = kids(kid(doc, 'NamespaceUris'), 'Uri').map(u => textOf(u).trim());
    const aliases = Object.fromEntries(kids(kid(doc, 'Aliases'), 'Alias').map(a => [attr(a, 'Alias'), textOf(a).trim()]));
    // A node set's ns=1 is its first Uri (Part 6 § F.2): written here with the URI, so any server's numbering resolves it.
    const portable = text => {
        const n = parseNodeId(text);
        if (n.ns === 0 || n.nsu !== undefined)
            return n.ns === 0 ? `${n.kind}=${n.id}` : text;
        const uri = uris[n.ns - 1];
        if (!uri)
            throw Error(`opc-ua: node ${text} names namespace ${n.ns}, which the node set does not list`);
        return `nsu=${uri};${n.kind}=${n.id}`;
    };
    const all = kids(doc).filter(e => e.local.startsWith('UA'));
    const byId = new Map(all.map(e => [attr(e, 'NodeId'), e]));
    const parentOf = e => attr(e, 'ParentNodeId') ?? kids(kid(e, 'References'), 'Reference').find(r => attr(r, 'IsForward') === 'false' && /HasComponent|Organizes|HasProperty/.test(attr(r, 'ReferenceType')))?.children.join('').trim();
    const under = e => {
        if (root === undefined)
            return true;
        for (let at = e, hops = 0; at && hops < 32; at = byId.get(parentOf(at)), hops++)
            if (portable(attr(at, 'NodeId')) === portable(root))
                return true;
        return false;
    };
    const nodes = [], methods = [], keys = new Set();
    const unique = k => {
        let u = k, n = 2;
        while (keys.has(u))
            u = `${k}_${n++}`;
        keys.add(u);
        return u;
    };
    for (const e of all) {
        if (!under(e) || attr(e, 'NodeId') === root)
            continue;
        const browse = attr(e, 'BrowseName');
        if (e.local === 'UAVariable') {
            // A method's InputArguments and OutputArguments are its own, not values of the machine.
            if (/^(\d+:)?(InputArguments|OutputArguments)$/.test(browse))
                continue;
            const type = aliases[attr(e, 'DataType')] ?? attr(e, 'DataType');
            const access = Number(attr(e, 'AccessLevel') ?? 1);
            nodes.push({ key: unique(keyOf(browse)), node: portable(attr(e, 'NodeId')), ...(builtInType(type) ? { type: BUILT_IN[builtInType(type)].name } : {}), ...(access & 2 ? { write: true } : {}) });
        }
        else if (e.local === 'UAMethod') {
            const parent = parentOf(e);
            if (!parent)
                throw Error(`opc-ua: method ${browse} names no object it belongs to`);
            const name = String(browse).replace(/^\d+:/, '');
            methods.push({ key: unique(keyOf(browse)), object: portable(parent), method: portable(attr(e, 'NodeId')), ...(safing.includes(name) ? { safing: true } : {}) });
        }
    }
    const missing = safing.filter(n => !all.some(e => e.local === 'UAMethod' && under(e) && String(attr(e, 'BrowseName')).replace(/^\d+:/, '') === n));
    if (missing.length)
        throw Error(`opc-ua: the node set has no method ${missing.join(', ')} to call as safing`);
    return { id, dir: 'duplex', medium: 'records', format: 'opc-ua', transport: 'opc-tcp', nodes, ...(methods.length ? { methods } : {}) };
}

/** What an `opc-ua` channel declares beyond the common fields (streams.js validateChannels). */
export function opcuaChannelProblems(c) {
    const problems = [], keys = new Set();
    const nodeId = (text, at) => {
        try {
            parseNodeId(text);
        }
        catch (e) {
            problems.push(`${at}: ${e.message}`);
        }
    };
    if (!Array.isArray(c.nodes) && !Array.isArray(c.methods))
        problems.push('an opc-ua channel lists its nodes, its methods or both');
    for (const [i, n] of (c.nodes ?? []).entries()) {
        const at = `node ${n?.key ?? i}`;
        if (!KEY.test(n?.key ?? ''))
            problems.push(`${at}: key is a name (a letter, then letters, digits or _)`);
        else if (keys.has(n.key))
            problems.push(`${at}: two nodes or methods have the key ${n.key}`);
        keys.add(n?.key);
        nodeId(n?.node, at);
        if (n?.write !== undefined && typeof n.write !== 'boolean')
            problems.push(`${at}: write is true or false`);
        if (n?.samplingMs !== undefined && !(Number.isFinite(n.samplingMs) && n.samplingMs >= 0))
            problems.push(`${at}: samplingMs is 0 or more`);
    }
    for (const [i, m] of (c.methods ?? []).entries()) {
        const at = `method ${m?.key ?? i}`;
        if (!KEY.test(m?.key ?? ''))
            problems.push(`${at}: key is a name (a letter, then letters, digits or _)`);
        else if (keys.has(m.key))
            problems.push(`${at}: two nodes or methods have the key ${m.key}`);
        keys.add(m?.key);
        nodeId(m?.object, `${at} object`);
        nodeId(m?.method, `${at} method`);
        if (m?.safing !== undefined && typeof m.safing !== 'boolean')
            problems.push(`${at}: safing is true or false`);
    }
    if (c.publishingMs !== undefined && !(Number.isFinite(c.publishingMs) && c.publishingMs >= 10))
        problems.push('publishingMs is 10 or more');
    return problems;
}

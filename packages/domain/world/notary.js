/**
 * The command notary on Solana (`deployments/platform/blockchain/solana-escrow/programs/command`), byte for byte, with
 * no dependency: what the contract's worker sends to authorize an intent, and what a host reads to check that the
 * authority behind an intent is live before it executes (docs/integrity.md § execution). A host checks the chain
 * itself; it never takes the worker's word that an intent was authorized. Pure: WebCrypto only.
 */
import { sha256, hex, unhex, verifySignature } from './seals.js';
import { base58Decode, base58Encode } from './anchors.js';
// The production ids, placeholders until the offline ceremony mints them (the programs' default build). The devnet
// deployment's ids (`--features devnet`) are named by config: `chain.registry` / `chain.command` on a host,
// CONTRACT_REGISTRY_PROGRAM_ID / CONTRACT_COMMAND_PROGRAM_ID on the worker (docs/integrity.md § execution).
export const COMMAND_PROGRAM_ID = 'DSn3UV8BGf4CnzvSqrp2VNYj3JQ8QMUEoCr1HUxM3fHC';
export const REGISTRY_PROGRAM_ID = 'GWtw5Ly4JRcghNL1kfAdQ59dv5PQ97XsRQYd58xELTBT';
export const ACCEPT_MAGIC = 'cagi-cmd-acc:v1';
export const RECORD_MAGIC = 'cagi-cmd-rec:v1';
export const COMMAND_MAGIC = 'cagi-cmnd:v2';
export const COMMAND_AUTHORITY_SIZE = 8 + 96 + 8 + 32 + 2 + 64 + 16 + 24 + 4 + 32 + 32 + 16;
export const COMMAND_TOMBSTONE_SIZE = 8 + 1 + 8;
export const COMMAND_STATUS = ['authorized', 'challengeable', 'challenged', 'finalized', 'revoked', 'expired'];
/** Why a command was closed (`CommandClosed.reason`, `CommandTombstone.reason`). */
export const CLOSE_REASONS = { 1: 'executed', 2: 'expired', 3: 'revoked' };
/** The program's `CLOSE_HOLD_SECS`: production's build, and the devnet build's. */
export const CLOSE_HOLD_SECS = { production: 90 * 86400, devnet: 600 };
const enc = new TextEncoder();
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) {
    out.set(p, i);
    i += p.length;
} return out; };
const le64 = (v, signed = false) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, signed ? BigInt.asUintN(64, BigInt(v)) : BigInt(v), true); return b; };
const b32 = (b, what) => { const x = typeof b === 'string' ? unhex(b) : b; if (x.length !== 32)
    throw Error(`${what} is 32 bytes`); return x; };
/** Anchor's instruction discriminator: sha256("global:<name>")[0..8]. */
export const discriminator = async (name) => (await sha256(`global:${name}`)).subarray(0, 8);
// Ed25519 point decoding (RFC 8032 § 5.1.3): a program address must NOT be a curve point.
const P = 2n ** 255n - 19n, D = (-121665n * inv(121666n)) % P;
function mod(a) { const r = a % P; return r < 0n ? r + P : r; }
function pow(b, e) { let r = 1n; b = mod(b); while (e > 0n) {
    if (e & 1n)
        r = r * b % P;
    b = b * b % P;
    e >>= 1n;
} return r; }
function inv(a) { return pow(a, P - 2n); }
export function onCurve(bytes) {
    let y = 0n;
    for (let i = 31; i >= 0; i--)
        y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
    const sign = bytes[31] >> 7;
    if (y >= P)
        return false;
    const u = mod(y * y - 1n), v = mod(D * y * y + 1n);
    let x = mod(u * pow(v, 3n) * pow(u * pow(v, 7n), (P - 5n) / 8n));
    const vx2 = mod(v * x * x);
    if (vx2 === u) { /* root found */ }
    else if (vx2 === mod(-u))
        x = mod(x * pow(2n, (P - 1n) / 4n));
    else
        return false;
    return !(x === 0n && sign === 1);
}
/** Solana's find_program_address: the first bump (255 down) whose hash is off the curve. */
export async function findProgramAddress(seeds, programId) {
    const program = base58Decode(programId);
    for (let bump = 255; bump >= 0; bump--) {
        const h = await sha256(join(...seeds, Uint8Array.of(bump), program, enc.encode('ProgramDerivedAddress')));
        if (!onCurve(h))
            return { address: base58Encode(h), bump };
    }
    throw Error('no viable bump');
}
export const commandPda = (cid, programId = COMMAND_PROGRAM_ID) => findProgramAddress([enc.encode('command'), b32(cid, 'command id hash')], programId);
export const registryPda = (programId = REGISTRY_PROGRAM_ID) => findProgramAddress([enc.encode('contract')], programId);
/** authorize_command(...): what the worker sends with the tier-3 seats' signatures over the 176-byte message. */
export async function authorizeCommandData(a) {
    return join(await discriminator('authorize_command'), b32(a.commandIdHash, 'command id hash'), b32(a.commandSpecHash, 'command spec hash'), b32(a.authorityRefHash, 'authority ref hash'), Uint8Array.of(a.finality & 0xff, a.depth & 0xff), le64(a.maxSpend), le64(a.sequenceNumber), le64(a.expiry, true), le64(a.registryVersion), b32(a.engineHash, 'engine hash'), le64(a.challengeWindowSecs, true));
}
export const acceptCommandData = async (cid, executor) => join(await discriminator('accept_command'), b32(cid, 'command id hash'), b32(executor, 'executor'));
export const recordExecutionRootData = async (cid, root) => join(await discriminator('record_execution_root'), b32(cid, 'command id hash'), b32(root, 'receipt root'));
export const closeCommandData = async (cid) => join(await discriminator('close_command'), b32(cid, 'command id hash'));
export const revokeCommandData = async (cid, registryVersion, engineHash) => join(await discriminator('revoke_command'), b32(cid, 'command id hash'), le64(registryVersion), b32(engineHash, 'engine hash'));
const ACTIONS = { authorize: 1, delegate: 2, revoke: 3 };
/** The 176-byte message the tier-3 seats sign (core `onchainCommandMessage`, the program's `command_message`). */
export function commandMessage(a, action = 'authorize') {
    return join(enc.encode(COMMAND_MAGIC), Uint8Array.of(2), b32(a.commandIdHash, 'command id hash'), b32(a.commandSpecHash, 'command spec hash'), b32(a.authorityRefHash, 'authority ref hash'), Uint8Array.of(ACTIONS[action], a.finality & 0xff, a.depth & 0xff), le64(a.maxSpend), le64(a.sequenceNumber), le64(a.expiry, true), le64(a.registryVersion), b32(a.engineHash, 'engine hash'));
}
/** What an executor signs to accept a command, and to commit its receipts (79 bytes each). */
export const acceptMessage = (cid, executor) => join(enc.encode(ACCEPT_MAGIC), b32(cid, 'command id hash'), b32(executor, 'executor'));
export const recordMessage = (cid, root) => join(enc.encode(RECORD_MAGIC), b32(cid, 'command id hash'), b32(root, 'receipt root'));
/** Decode a CommandAuthority account (an unknown status byte reads as revoked, as the program fails closed). */
export function decodeCommandAuthority(data) {
    if (!data || data.length < COMMAND_AUTHORITY_SIZE)
        return null;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let at = 8;
    const take = n => data.slice(at, at += n);
    const u64 = (signed = false) => { const v = signed ? dv.getBigInt64(at, true) : dv.getBigUint64(at, true); at += 8; return v; };
    const commandIdHash = hex(take(32)), commandSpecHash = hex(take(32)), authorityRefHash = hex(take(32));
    const registryVersion = u64(), engineHash = hex(take(32)), signersMask = dv.getUint16(at, true);
    at += 2;
    const parent = base58Encode(take(32)), executor = base58Encode(take(32));
    const maxSpend = u64(), sequenceNumber = u64(), expiry = u64(true), challengeEndsAt = u64(true), acceptedAt = u64(true);
    const finality = data[at], depth = data[at + 1], status = COMMAND_STATUS[data[at + 2]] ?? 'revoked', bump = data[at + 3];
    at += 4;
    const payer = base58Encode(take(32)), root = take(32), recordedAt = u64(true), endedAt = u64(true);
    const receiptRoot = root.some(b => b) ? hex(root) : null;
    return { commandIdHash, commandSpecHash, authorityRefHash, registryVersion, engineHash, signersMask, parent, executor, maxSpend, sequenceNumber, expiry, challengeEndsAt, acceptedAt, finality, depth, status, bump, payer, receiptRoot, recordedAt, endedAt };
}
const accountDiscriminator = async (name) => (await sha256(`account:${name}`)).subarray(0, 8);
/** What stays at a closed unbounded command's PDA: `{ reason, closedAt }`, or null when `data` is not a tombstone. */
export async function decodeCommandTombstone(data) {
    if (!data || data.length < COMMAND_TOMBSTONE_SIZE || hex(data.subarray(0, 8)) !== hex(await accountDiscriminator('CommandTombstone')))
        return null;
    return { reason: CLOSE_REASONS[data[8]] ?? 'unknown', closedAt: new DataView(data.buffer, data.byteOffset + 9, 8).getBigInt64(0, true) };
}
/** Whether an authority lets its executor act at `nowSec`: authorized or finalized, and not past its expiry. */
export const authorityLive = (a, nowSec) => (a.status === 'authorized' || a.status === 'finalized') && (a.expiry <= 0n || BigInt(nowSec) <= a.expiry);
const closedRefusal = (reason, address) => `closed: ${reason === 'executed' ? 'executed' : reason === 'revoked' ? 'revoked' : 'expired unexecuted'} and past its hold (${address})`;
/**
 * Check, from the chain alone, that an intent is authorized: the authority at its command PDA binds this intent's id
 * as its spec and is live. `account(address)` reads an account's data (a JSON-RPC getAccountInfo). A closed command
 * refuses as closed: a tombstone says so itself; a fully closed one says so through `history(address)` (its
 * transactions, `rpcHistory`), when given. → null, or why not.
 */
export async function authorityRefusal({ cid, intentId, nowSec, programId = COMMAND_PROGRAM_ID, account, history = null }) {
    const { address } = await commandPda(cid, programId);
    const data = await account(address).catch(() => null);
    const tomb = await decodeCommandTombstone(data);
    if (tomb)
        return closedRefusal(tomb.reason, address);
    const a = decodeCommandAuthority(data);
    if (!a) {
        const txs = history && !data ? await history(address).catch(() => []) : [];
        const facts = txs.length ? await commandFromTransactions(txs, { programId }).catch(() => null) : null;
        if (facts?.closed && facts.commandIdHash === hex(b32(cid, 'command id hash')))
            return closedRefusal(facts.closed.reason, address);
        return `no command authority on chain at ${address}`;
    }
    if (a.commandSpecHash !== intentId)
        return `the authority at ${address} binds another intent`;
    if (!authorityLive(a, nowSec))
        return `the authority at ${address} is ${a.status}${a.expiry > 0n && BigInt(nowSec) > a.expiry ? ' and past its expiry' : ''}`;
    return null;
}
/** A raw 32-byte Ed25519 public key from its SubjectPublicKeyInfo (the key is its last 32 bytes). */
export const rawEd25519 = spki => spki.subarray(spki.length - 32);
/** A Solana JSON-RPC account reader over `fetch`. → (address) → Uint8Array | null. */
export const rpcAccount = (url, fetchImpl = fetch) => async (address) => {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [address, { encoding: 'base64', commitment: 'confirmed' }] }) });
    const j = await r.json();
    const v = j?.result?.value;
    return v?.data?.[0] ? Uint8Array.from(atob(v.data[0]), c => c.charCodeAt(0)) : null;
};
export { hex };

// ─── a command from its transactions (what a verifier reads after the account is closed) ─────────────────────

const ED25519_PROGRAM = 'Ed25519SigVerify111111111111111111111111111';
const SPKI_ED25519 = unhex('302a300506032b6570032100');
const u16 = (d, i) => d[i] | (d[i + 1] << 8);
/** The signatures an Ed25519 precompile instruction carries: `[{ key, signature, message }]` (all bytes). */
export function ed25519Entries(data, instructions = []) {
    const out = [];
    const of = (ix, self) => (ix === 0xffff ? self : instructions[ix]?.data ?? null);
    for (let k = 0; k < data[0]; k++) {
        const o = 2 + 14 * k;
        const sig = of(u16(data, o + 2), data), pk = of(u16(data, o + 6), data), msg = of(u16(data, o + 12), data);
        if (!sig || !pk || !msg)
            continue;
        const so = u16(data, o), po = u16(data, o + 4), mo = u16(data, o + 8), ml = u16(data, o + 10);
        out.push({ signature: sig.subarray(so, so + 64), key: pk.subarray(po, po + 32), message: msg.subarray(mo, mo + ml) });
    }
    return out;
}
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
/** The keys whose valid signature over exactly `message` an instruction list's precompile instructions carry. */
async function signedBy(instructions, message) {
    const keys = [];
    for (const ix of instructions) {
        if (ix.program !== ED25519_PROGRAM)
            continue;
        for (const e of ed25519Entries(ix.data, instructions)) {
            if (!same(e.message, message) || keys.includes(hex(e.key)))
                continue;
            if (await verifySignature('ed25519', join(SPKI_ED25519, e.key), e.signature, message).catch(() => false))
                keys.push(hex(e.key));
        }
    }
    return keys;
}
const bytesOfData = d => (typeof d === 'string' ? base58Decode(d) : d);
/** Anchor's event log line (`Program data: <base64>`) for `name`, decoded to its bytes after the discriminator. */
async function eventData(logs, name) {
    const want = hex((await sha256(`event:${name}`)).subarray(0, 8));
    for (const l of logs ?? []) {
        const m = /^Program data: (.+)$/.exec(l);
        if (!m)
            continue;
        const b = Uint8Array.from(atob(m[1]), c => c.charCodeAt(0));
        if (b.length >= 8 && hex(b.subarray(0, 8)) === want)
            return b.subarray(8);
    }
    return null;
}
/**
 * Rebuild a command's facts from its successful transactions alone (`[{ signature, slot, time, instructions: [{
 * program, data (bytes or base58), accounts }], logs? }]`, in any order). Every signature is checked again here; an
 * RPC is trusted only for the transactions' content, slot and time. With `registry` (a decoded registry state), the
 * seats are also counted by group against its deliberative set when its version and engine are the ones the message
 * binds. → `{ commandIdHash, authority, authorized, accepted, recorded, revoked, expired, closed, problems }`.
 */
export async function commandFromTransactions(txs, { programId = COMMAND_PROGRAM_ID, registry = null } = {}) {
    const names = {};
    for (const n of ['authorize_command', 'accept_command', 'record_execution_root', 'revoke_command', 'expire_command', 'close_command'])
        names[hex(await discriminator(n))] = n;
    const f = { program: programId, commandIdHash: null, authority: null, authorized: null, accepted: null, recorded: null, revoked: null, expired: null, closed: null, problems: [] };
    for (const tx of [...txs].sort((a, b) => a.slot - b.slot)) {
        const ixs = tx.instructions.map(i => ({ ...i, data: bytesOfData(i.data) }));
        const at = { tx: tx.signature, slot: tx.slot, time: tx.time };
        for (const ix of ixs) {
            if (ix.program !== programId || ix.data.length < 40)
                continue;
            const name = names[hex(ix.data.subarray(0, 8))];
            if (!name)
                continue;
            const cid = hex(ix.data.subarray(8, 40));
            f.commandIdHash ??= cid;
            f.authority ??= ix.accounts[0];
            if (cid !== f.commandIdHash || ix.accounts[0] !== f.authority) {
                f.problems.push(`${tx.signature}: another command`);
                continue;
            }
            const dv = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
            if (name === 'authorize_command') {
                const a = { commandIdHash: cid, commandSpecHash: hex(ix.data.subarray(40, 72)), authorityRefHash: hex(ix.data.subarray(72, 104)), finality: ix.data[104], depth: ix.data[105], maxSpend: dv.getBigUint64(106, true), sequenceNumber: dv.getBigUint64(114, true), expiry: dv.getBigInt64(122, true), registryVersion: dv.getBigUint64(130, true), engineHash: hex(ix.data.subarray(138, 170)) };
                const seats = await signedBy(ixs, commandMessage(a));
                let quorum = null;
                if (registry && registry.version === a.registryVersion && hex(registry.engineHash) === a.engineHash) {
                    const groups = new Set(registry.deliberative.seats.filter(s => seats.includes(hex(s.key))).map(s => s.group));
                    quorum = groups.size >= registry.deliberative.quorum;
                }
                f.authorized = { ...at, ...a, payer: ix.accounts[2], seats, quorum };
                if (!seats.length)
                    f.problems.push(`${tx.signature}: no seat's signature over the authorize message verifies`);
            }
            else if (name === 'accept_command') {
                const executor = ix.data.subarray(40, 72);
                const ok = (await signedBy(ixs, acceptMessage(cid, executor))).includes(hex(executor));
                f.accepted = { ...at, executor: base58Encode(executor), signed: ok };
                if (!ok)
                    f.problems.push(`${tx.signature}: the executor's acceptance does not verify`);
            }
            else if (name === 'record_execution_root') {
                const root = ix.data.subarray(40, 72), executor = f.accepted ? base58Decode(f.accepted.executor) : null;
                const ok = !!executor && (await signedBy(ixs, recordMessage(cid, root))).includes(hex(executor));
                f.recorded = { ...at, receiptRoot: hex(root), executor: f.accepted?.executor ?? null, signed: ok };
                if (!ok)
                    f.problems.push(`${tx.signature}: the receipt root is not signed by the accepted executor`);
            }
            else if (name === 'revoke_command')
                f.revoked = { ...at, registryVersion: dv.getBigUint64(40, true), engineHash: hex(ix.data.subarray(48, 80)) };
            else if (name === 'expire_command')
                f.expired = at;
            else {
                // CommandClosed: authority(32) command_id_hash(32) payer(32) lamports(8) reason(1) tombstone(1) …
                const ev = await eventData(tx.logs, 'CommandClosed');
                const reason = ev ? CLOSE_REASONS[ev[104]] ?? 'unknown' : f.recorded ? 'executed' : f.revoked ? 'revoked' : 'expired';
                f.closed = { ...at, payer: ix.accounts[1], reason, lamports: ev ? new DataView(ev.buffer, ev.byteOffset, ev.byteLength).getBigUint64(96, true) : null, tombstone: ev ? ev[105] === 1 : null };
            }
        }
    }
    if (f.closed && f.authorized && f.closed.payer !== f.authorized.payer)
        f.problems.push('the close was signed by another key than the payer');
    return f;
}
const isoOf = (t) => new Date(t).toISOString();
const at = (a) => `${isoOf(Date.parse(a.time))} (slot ${a.slot}, transaction ${a.tx})`;
/**
 * A command's facts as plain text: what a case's seats read (docs/integrity.md § execution, § evidence). It states what
 * the transactions prove and what they do not. Every fact survives the command's close: the texts are read from the
 * transactions, never from the account, which the payer may have closed.
 */
export function commandFactsText(f) {
    const out = [];
    out.push(`Command ${f.commandIdHash ?? 'unnamed'} on ${f.program}.`);
    const a = f.authorized;
    if (!a)
        out.push('Authorized: no authorize_command transaction is in the record.');
    else {
        const q = a.quorum === true ? 'the deliberative groups met its quorum' : a.quorum === false ? 'the deliberative groups did NOT meet its quorum' : 'the registry the worker reads is not the version the message binds, so the groups are not counted here';
        out.push(`Authorized: ${a.seats.length} seat signature(s) over the command message verify under registry version ${a.registryVersion} and engine ${a.engineHash}; ${q}. Finality ${a.finality}, expiry ${isoOf(Number(a.expiry) * 1000)}, max spend ${a.maxSpend} lamports, at ${at(a)}.`);
    }
    if (f.accepted)
        out.push(f.accepted.signed ? `Accepted by executor ${f.accepted.executor}, whose acceptance signature verifies, at ${at(f.accepted)}.` : `Accepted by executor ${f.accepted.executor}, but no signature of its over the acceptance verifies: ${at(f.accepted)}.`);
    if (f.recorded)
        out.push(f.recorded.signed ? `Receipt root ${f.recorded.receiptRoot} recorded by the executor at ${at(f.recorded)}.` : `A receipt root ${f.recorded.receiptRoot} is recorded, but the executor's signature over it does not verify: ${at(f.recorded)}.`);
    if (f.revoked)
        out.push(`Revoked by the registry at ${at(f.revoked)} (version ${f.revoked.registryVersion}, engine ${f.revoked.engineHash}).`);
    if (f.expired)
        out.push(`Expired at ${at(f.expired)}.`);
    if (f.closed)
        out.push(`Closed as ${f.closed.reason} at ${at(f.closed)}${f.closed.lamports === null ? '' : `; its rent, ${f.closed.lamports} lamports, went to ${f.closed.payer}`}${f.closed.tombstone ? '; a tombstone remains' : '; the account is gone'}.`);
    else
        out.push('Not closed: the command\'s account may still be on chain.');
    out.push('These are the facts the transactions prove: which seats signed, what the executor accepted and recorded, and how the command ended. They do not prove what the device did; a sealed stream does.');
    out.push(f.problems.length ? `Problems: ${f.problems.join('; ')}.` : 'Problems: none.');
    return out.join('\n');
}
/** A Solana JSON-RPC reader of an address's transactions (the newest `limit`), in `commandFromTransactions`' shape. */
export const rpcHistory = (url, fetchImpl = fetch, limit = 20) => async (address) => {
    const call = async (method, params) => (await (await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json())?.result;
    const out = [];
    for (const s of (await call('getSignaturesForAddress', [address, { limit, commitment: 'confirmed' }])) ?? []) {
        if (s.err)
            continue;
        const t = await call('getTransaction', [s.signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
        if (!t || t.meta?.err)
            continue;
        const keys = [...t.transaction.message.accountKeys, ...(t.meta?.loadedAddresses?.writable ?? []), ...(t.meta?.loadedAddresses?.readonly ?? [])];
        out.push({ signature: s.signature, slot: t.slot, time: new Date((t.blockTime ?? 0) * 1000).toISOString(), logs: t.meta?.logMessages ?? [], instructions: t.transaction.message.instructions.map(i => ({ program: keys[i.programIdIndex], data: i.data, accounts: i.accounts.map(k => keys[k]) })) });
    }
    return out;
};

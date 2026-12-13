/**
 * Anchors (docs/integrity.md § not after): a seal's hash goes into a batch; the batch's Merkle root is one act of the
 * coordination contract's transparency log; the log's head is anchored on the registry program (`checkpoint(seq,
 * head)`). So a seal existed no later than the transaction that anchored a head after it. A proof carries the batch
 * path, the log entries from the batch's entry to the checkpoint's, and the checkpoint. Checking it needs no trust in
 * whoever served it: the hashes recompute, and the transaction is read from the chain. Pure: the chain is a callback.
 */
import { canonical, sha256, hex, unhex, leafHash, verifyMerklePath } from './seals.js';
/** The log's entry hash: `sha256("cc:log:v4\n" + canonical({ seq, prev, kind, subject, bodyDigest, at }))` (core transparency.ts). */
export const logEntryHash = async (e) => hex(await sha256(`cc:log:v4\n${canonical({ seq: e.seq, prev: e.prev, kind: e.kind, subject: e.subject, bodyDigest: e.bodyDigest, at: e.at })}`));
export const SEALS_ACT = 'seals';
/**
 * A beacon: once a minute the contract appends a recent block of its chain to its log (`{ chain, slot, hash }`). Every
 * later head hashes that entry, so a seal that names a head (`seal.log`) was made after that block. A device then
 * reads the head (no chain call) instead of a block.
 */
export const BEACON_ACT = 'beacon';
/** The digest a log entry commits for its body: `sha256("cc:log-body:v4\n" + canonical(body))` (the worker's appendLog). */
export const logBodyDigest = async (body) => hex(await sha256(`cc:log-body:v4\n${canonical(body)}`));
const BLOCK = /^[a-z0-9]+:[a-z0-9-]+$/;
/**
 * Check a beacon proof for a seal's `log` ({ seq, head }): `proof` is { block: { chain, slot, hash }, entries }, the log
 * entries from a beacon entry to the entry at `seq`. The entries must recompute and chain, the first must be a beacon
 * whose body is that block, and the last must be `head` at `seq`. Then `block(chain, slot)` → { hash, time } | null
 * looks the block up, as for a seal that names a block itself. Nothing is taken on the word of who served the proof.
 * → { chain, slot, time, checked, via: { seq }, problems }
 */
export async function verifyBeacon(proof, log, { block = null } = {}) {
    const b = proof?.block, entries = Array.isArray(proof?.entries) ? proof.entries : [];
    if (!b || !BLOCK.test(b.chain ?? '') || !Number.isInteger(b.slot) || typeof b.hash !== 'string' || !b.hash)
        return { problems: ['the beacon proof names no block'] };
    const problems = [];
    if (!entries.length || entries[0].kind !== BEACON_ACT)
        problems.push('the log entries do not start at a beacon');
    else if (entries[0].bodyDigest !== await logBodyDigest({ chain: b.chain, slot: b.slot, hash: b.hash }))
        problems.push(`the beacon at seq ${entries[0].seq} does not hold block ${b.chain} slot ${b.slot}`);
    for (const [i, e] of entries.entries()) {
        if (await logEntryHash(e) !== e.hash)
            problems.push(`log entry ${e.seq} does not recompute`);
        if (i > 0 && (e.prev !== entries[i - 1].hash || e.seq !== entries[i - 1].seq + 1))
            problems.push(`log entry ${e.seq} does not follow ${entries[i - 1].seq}`);
    }
    const last = entries.at(-1);
    if (!last || last.seq !== log?.seq || last.hash !== log?.head)
        problems.push(`the log entries do not reach head ${String(log?.head).slice(0, 12)}… at seq ${log?.seq}`);
    if (problems.length)
        return { problems };
    const found = block ? await block(b.chain, b.slot).catch(() => null) : null;
    if (found && found.hash !== b.hash)
        return { problems: [`the beacon names block ${b.slot} with a hash the chain does not have`] };
    return { chain: b.chain, slot: b.slot, time: found?.time ?? null, checked: !!found, via: { seq: log.seq }, problems: [] };
}
/** A batch's leaf for one seal hash (hex): the Merkle leaf over its 32 bytes. */
export const sealLeaf = sealHash => leafHash(unhex(sealHash));
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58Decode(s) {
    let n = 0n;
    for (const c of s) {
        const i = B58.indexOf(c);
        if (i < 0)
            throw Error('not base58');
        n = n * 58n + BigInt(i);
    }
    const bytes = [];
    while (n > 0n) {
        bytes.unshift(Number(n & 0xffn));
        n >>= 8n;
    }
    for (const c of s) {
        if (c !== '1')
            break;
        bytes.unshift(0);
    }
    return Uint8Array.from(bytes);
}
export function base58Encode(bytes) {
    let n = 0n;
    for (const b of bytes)
        n = n * 256n + BigInt(b);
    let s = '';
    while (n > 0n) {
        s = B58[Number(n % 58n)] + s;
        n /= 58n;
    }
    for (const b of bytes) {
        if (b !== 0)
            break;
        s = '1' + s;
    }
    return s;
}
/** The registry's `checkpoint(seq, head)` instruction data: Anchor's discriminator, u64 LE seq, the 32-byte head. */
export async function checkpointData(seq, headHex) {
    const disc = (await sha256('global:checkpoint')).subarray(0, 8);
    const out = new Uint8Array(48);
    out.set(disc);
    new DataView(out.buffer).setBigUint64(8, BigInt(seq), true);
    out.set(unhex(headHex), 16);
    return out;
}
/**
 * Check an anchor proof for a seal hash. `transaction(cluster, signature)` → { slot, time (ISO), instructions:
 * [{ program, data (base58), accounts }] } | null reads the anchoring transaction from the chain. `registry` is the
 * program id a verifier trusts; `submitters` the anchor keys it accepts (empty: any).
 * → { what, time, tx?, slot?, checked, problems }
 */
export async function verifyAnchor(proof, sealHash, { transaction = null, registry = null, submitters = [] } = {}) {
    const problems = [];
    const b = proof?.batch;
    if (!b || !await verifyMerklePath(await sealLeaf(sealHash), b.index, b.size, (b.path ?? []).map(unhex), unhex(b.root)))
        return { checked: true, problems: ['the seal is not in the batch'] };
    const entries = proof.log?.entries ?? [];
    if (!entries.length || entries[0].kind !== SEALS_ACT || entries[0].bodyDigest !== b.root)
        return { checked: true, problems: ['the batch is not the first log entry of the proof'] };
    for (const [i, e] of entries.entries()) {
        if (await logEntryHash(e) !== e.hash)
            problems.push(`log entry ${e.seq} does not recompute`);
        if (i > 0 && (e.prev !== entries[i - 1].hash || e.seq !== entries[i - 1].seq + 1))
            problems.push(`log entry ${e.seq} does not follow ${entries[i - 1].seq}`);
    }
    const logged = { what: 'in the contract log (not anchored on a chain)', time: new Date(entries[0].at).toISOString(), checked: true };
    const cp = proof.checkpoint;
    if (!cp)
        return { ...logged, problems };
    const last = entries.at(-1);
    if (cp.seq !== last.seq || cp.head !== last.hash)
        return { ...logged, problems: [...problems, 'the checkpoint is not the last entry of the proof'] };
    if (cp.status !== 'anchored' || !cp.tx)
        return { ...logged, problems };
    if (!transaction)
        return { what: `anchored on ${cp.cluster ?? 'a chain'} (not checked against it)`, time: new Date(cp.at).toISOString(), tx: cp.tx, checked: false, problems };
    const tx = await transaction(cp.cluster, cp.tx).catch(() => null);
    if (!tx)
        return { ...logged, problems: [...problems, `transaction ${cp.tx} is not on ${cp.cluster}`] };
    const want = await checkpointData(cp.seq, cp.head);
    const ix = tx.instructions?.find(i => (!registry || i.program === registry) && hex(base58Decode(i.data)) === hex(want));
    if (!ix)
        return { ...logged, problems: [...problems, `transaction ${cp.tx} does not checkpoint head ${cp.head.slice(0, 12)}… at ${cp.seq}${registry ? ` on ${registry}` : ''}`] };
    if (submitters.length && !submitters.includes(ix.accounts?.[1]))
        return { ...logged, problems: [...problems, `transaction ${cp.tx} was submitted by ${ix.accounts?.[1]}, not an anchor key this verifier accepts`] };
    return { what: `anchored on ${cp.cluster}`, time: tx.time, tx: cp.tx, slot: tx.slot, checked: true, problems };
}
/** The public JSON-RPC of a Solana cluster that `verifyAnchor` may read an anchoring transaction from. */
export const CLUSTER_RPC = Object.freeze({ devnet: 'https://api.devnet.solana.com', testnet: 'https://api.testnet.solana.com', 'mainnet-beta': 'https://api.mainnet-beta.solana.com' });
/**
 * `verifyAnchor`'s `transaction` from a Solana JSON-RPC: `rpc(cluster)` → the URL to ask (default: CLUSTER_RPC). A
 * transaction that failed, or that the cluster does not have, is null.
 */
export const rpcTransaction = ({ rpc = cluster => CLUSTER_RPC[cluster] ?? null, fetchImpl = fetch } = {}) => async (cluster, signature) => {
    const url = rpc(cluster);
    if (!url)
        return null;
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }] }) });
    const t = (await r.json())?.result;
    if (!t || t.meta?.err)
        return null;
    const keys = [...t.transaction.message.accountKeys, ...(t.meta?.loadedAddresses?.writable ?? []), ...(t.meta?.loadedAddresses?.readonly ?? [])];
    return { slot: t.slot, time: new Date((t.blockTime ?? 0) * 1000).toISOString(), instructions: t.transaction.message.instructions.map(i => ({ program: keys[i.programIdIndex], data: i.data, accounts: i.accounts.map(k => keys[k]) })) };
};

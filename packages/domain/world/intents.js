/**
 * Intents (docs/integrity.md § execution): what a contract may make happen in the world, named exactly before anyone
 * signs. An agreement lists its intents; the parties sign the agreement with them; on its verdict the contract
 * authorizes each intent by its id (the command notary on chain binds that id), and the host that holds the unit or the
 * file executes it, only under a standing grant to the contract, and signs a receipt. Pure.
 *
 *   command  { unit: '<world address>#<uid>', channel, verb: arm | run | send | stop | frame, program? | file? | record?,
 *              expedite? }                                   (frame: a sealed frame now, frame-requests.js)
 *   write    { file: <address>, sha256, size }                (the bytes travel beside the intent; the id binds their hash)
 *   message  { run: <address of a run folder>, text }         (into the run's conversation, streams/chat@<replica>/)
 *
 * Every intent has a nonce, and may have notBefore and deadline (ISO). An intent on a host (a `local://` target) names
 * its executor's key, `executor: 'sha256:<hex>'` (the key id of the host's seal key): the receipt must verify under that
 * key, so the key that goes on chain as the executor is one both parties signed, never one the answer carries
 * (executorProblem). A receipt says what happened, never more: an executor that sent a command says `sent`, not that the
 * device reached a state.
 */
import { canonical, sha256, hex, b64u, unb64, verifySignature, keyId, leafHash, merkleRoot, merklePath, verifyMerklePath, unhex } from './seals.js';
import { isAddress } from './addresses.js';
import { codeFile } from './catalogs.js';
import { parseUnitKey } from './streams.js';
export const INTENT_KINDS = ['command', 'write', 'message'];
export const COMMAND_VERBS = ['arm', 'run', 'send', 'stop', 'frame'];
export const OUTCOMES = ['sent', 'written', 'said', 'refused', 'failed', 'unknown'];
const INTENT_DOMAIN = 'commandagi.intent\n', RECEIPT_DOMAIN = 'commandagi.receipt\n';
const time = x => typeof x === 'string' && !Number.isNaN(Date.parse(x));
const ID = /^[a-z0-9][a-z0-9-]*$/;
const KEY_ID = /^sha256:[0-9a-f]{64}$/;
/** The address an intent acts on: a command's world, a write's file, a message's run. */
export const intentTarget = i => i.kind === 'command' ? parseUnitKey(i.unit).world : i.kind === 'write' ? i.file : i.run;
/**
 * Why an intent cannot be signed as it is, past its shape: an intent on a host names no executor key. The contract
 * checks every receipt against the key the intent names, so a host's answer cannot bring its own key. null when none.
 */
export function executorProblem(i) {
    if (!String(intentTarget(i) ?? '').startsWith('local://') || i.executor)
        return null;
    return 'an intent on a host names its executor key (executor: sha256:<the host\'s seal key id>): the receipt must verify under a key named before delivery';
}
export function validateIntent(i) {
    if (!i || typeof i !== 'object' || !INTENT_KINDS.includes(i.kind))
        throw Error(`an intent's kind is one of ${INTENT_KINDS.join(', ')}`);
    if (typeof i.nonce !== 'string' || !/^[0-9a-f]{16,64}$/.test(i.nonce))
        throw Error('an intent needs a nonce (16 to 64 hex)');
    if (i.notBefore !== undefined && !time(i.notBefore))
        throw Error('notBefore must be an ISO time');
    if (i.deadline !== undefined && !time(i.deadline))
        throw Error('deadline must be an ISO time');
    if (i.notBefore && i.deadline && Date.parse(i.deadline) <= Date.parse(i.notBefore))
        throw Error('deadline must be after notBefore');
    if (i.kind === 'command') {
        const { world, uid } = parseUnitKey(i.unit);
        if (!isAddress(world) || !codeFile('/world').test(world) || !ID.test(uid))
            throw Error('a command names its unit as <world file address>#<uid>');
        if (!ID.test(i.channel ?? ''))
            throw Error('a command names its channel');
        if (!COMMAND_VERBS.includes(i.verb))
            throw Error(`a command's verb is one of ${COMMAND_VERBS.join(', ')}`);
        if (i.verb === 'run' && (typeof i.program === 'string' && !!i.program.trim()) === isAddress(i.file ?? ''))
            throw Error('run takes a program (text) or a file (an address), one of them');
        if (i.verb === 'send' && (!i.record || typeof i.record !== 'object' || Array.isArray(i.record)))
            throw Error('send takes a record');
        if (i.expedite !== undefined && (i.verb !== 'frame' || typeof i.expedite !== 'boolean'))
            throw Error('expedite is a frame request\'s, true or false');
        if (i.verb === 'frame' && (i.program !== undefined || i.file !== undefined || i.record !== undefined))
            throw Error('a frame request takes no program, file or record');
    }
    if (i.kind === 'write' && (!isAddress(i.file ?? '') || !/^[0-9a-f]{64}$/.test(i.sha256 ?? '') || !(Number.isInteger(i.size) && i.size >= 0 && i.size <= 16 * 1024 * 1024)))
        throw Error('a write names its file (an address), the bytes\' sha256 and size (at most 16 MiB)');
    if (i.kind === 'message' && (!isAddress(i.run ?? '') || typeof i.text !== 'string' || !i.text.trim() || i.text.length > 20000))
        throw Error('a message names its run (an address) and its text');
    if (i.executor !== undefined && !KEY_ID.test(i.executor))
        throw Error('executor is a key id (sha256:<64 hex>)');
    const known = { command: ['unit', 'channel', 'verb', 'program', 'file', 'record', 'expedite'], write: ['file', 'sha256', 'size'], message: ['run', 'text'] }[i.kind];
    for (const k of Object.keys(i))
        if (!['kind', 'nonce', 'notBefore', 'deadline', 'executor', ...known].includes(k))
            throw Error(`an intent has no field ${k}`);
    return i;
}
/** The intent's id: sha256 over its canonical form (hex). What the chain's command spec hash binds. */
export const intentId = async (i) => hex(await sha256(INTENT_DOMAIN + canonical(validateIntent(i))));
/** Whether `now` (ms) is inside the intent's window. */
export function inWindow(i, now) {
    if (i.notBefore && now < Date.parse(i.notBefore))
        return `not before ${i.notBefore}`;
    if (i.deadline && now > Date.parse(i.deadline))
        return `past its deadline ${i.deadline}`;
    return null;
}
/**
 * What a standing grant must cover for a command intent: the verb a grant names. A frame request is `open`: it reads a
 * channel the grant lets its holder open and changes no physical state (frame-requests.js).
 */
export const grantVerb = i => i.verb === 'frame' ? 'open' : i.verb === 'stop' ? 'stop' : i.verb;
const receiptBody = r => { const { sig: _sig, ...body } = r; return RECEIPT_DOMAIN + canonical(body); };
export function validateReceipt(r) {
    if (!r || !/^[0-9a-f]{64}$/.test(r.intent ?? ''))
        throw Error('a receipt names its intent');
    if (!/^sha256:[0-9a-f]{64}$/.test(r.executor ?? ''))
        throw Error('a receipt names its executor key');
    if (!OUTCOMES.includes(r.outcome))
        throw Error(`a receipt's outcome is one of ${OUTCOMES.join(', ')}`);
    if (!time(r.t))
        throw Error('a receipt needs a time');
    if (r.record !== undefined && (!isAddress(r.record?.stream ?? '') || !Number.isInteger(r.record.seq)))
        throw Error('a receipt\'s record is { stream: <address>, seq }');
    if (r.command !== undefined && !/^[0-9a-f]{64}$/.test(r.command))
        throw Error('a receipt\'s command is the on-chain command id hash');
    if (r.reason !== undefined && typeof r.reason !== 'string')
        throw Error('a receipt\'s reason is text');
    return r;
}
/** Sign a receipt with an executor's Ed25519 key (`sign(bytes)` → 64 bytes). */
export async function signReceipt(body, { spki, sign }) {
    const r = validateReceipt({ ...body, executor: await keyId(spki) });
    return { ...r, sig: b64u(await sign(new TextEncoder().encode(receiptBody(r)))) };
}
export async function verifyReceipt(r, spki) {
    try {
        validateReceipt(r);
    }
    catch {
        return false;
    }
    if (await keyId(spki) !== r.executor)
        return false;
    return verifySignature('ed25519', spki, unb64(r.sig ?? ''), receiptBody(r));
}
/** The receipts' Merkle root (what record_execution_root commits on chain), and each receipt's inclusion path. */
export async function receiptRoot(receipts) {
    const leaves = await Promise.all(receipts.map(r => leafHash(canonical(r))));
    return { root: hex(await merkleRoot(leaves)), paths: await Promise.all(leaves.map(async (_, i) => (await merklePath(i, leaves)).map(hex))) };
}
export async function verifyReceiptPath(r, index, size, path, root) {
    return verifyMerklePath(await leafHash(canonical(r)), index, size, path.map(unhex), unhex(root));
}
/** The on-chain command id hash for an intent under an agreement: unique per agreement and intent. */
export const commandIdHash = async (agreement, id) => hex(await sha256(`cagi-intent:${agreement}:${id}`));
/** The principal a standing grant names to let the contract act: `contract:<registry program id>`. */
export const contractPrincipal = registry => `contract:${registry}`;
export const isContractPrincipal = p => /^contract:[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p ?? '');
export { unb64 };

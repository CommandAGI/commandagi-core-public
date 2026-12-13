/**
 * What the crypto adapters share (docs/sources.md § the crypto adapters): JSON-RPC requests and answers, token amounts
 * from base units, and the uncertainty of an amount held in a double.
 */
import { bodyOf, printedHalf } from './text.js';

/** A JSON-RPC 2.0 batch as one POST request. `calls` is `[[method, params], …]`; ids count from 1. */
export function rpcRequest(url, calls, extra = {}) {
    const body = JSON.stringify(calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: i + 1, method, params })));
    return { url, method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body, ...extra };
}

/**
 * The answers of a batch, by id: `{ result }` each. An HTTP refusal throws (`bodyOf`); an `error` member throws its
 * message, never a key (the node's words only).
 */
export function rpcResults(response, id) {
    const body = JSON.parse(bodyOf(response));
    const list = Array.isArray(body) ? body : [body];
    const out = new Map();
    for (const answer of list) {
        if (answer?.error) throw new Error(`${id}: the node refused a call: ${String(answer.error.message ?? answer.error.code ?? 'error').slice(0, 200)}`);
        out.set(answer?.id, answer?.result);
    }
    return out;
}

/** `raw` base units (a decimal or 0x string) over 10^decimals, as a double, and the exact integer as a decimal string. */
export function amountOf(raw, decimals) {
    const big = BigInt(raw);
    const scale = 10n ** BigInt(decimals);
    const whole = big / scale, frac = big % scale;
    return { value: Number(whole) + Number(frac) / Number(scale), raw: big.toString() };
}

/** Half the last bit of a double near `value`: what a double cannot tell apart. */
export function doubleHalf(value) {
    const v = Math.abs(value);
    if (!v || !Number.isFinite(v)) return 0;
    return 2 ** (Math.floor(Math.log2(v)) - 53);
}

/**
 * The `u` of an amount, or null when the source says nothing more than the schema's default. `printed` is its text as
 * the source wrote it: half its last digit, or half a double's last bit when the double could not keep every digit.
 * `raw` is a chain's exact base units: past 2^53 a double loses digits, and the `u` is half its last bit.
 */
export function amountU(value, { printed = null, raw = null } = {}) {
    if (raw !== null) return BigInt(raw) > 2n ** 53n ? { half: Number(doubleHalf(value).toPrecision(6)) } : null;
    if (printed === null) return null;
    const half = printedHalf(String(printed))?.half ?? 0;
    const digits = String(printed).replace(/^[+-]?0*/, '').replace('.', '').replace(/0+$/, '').length;
    const lost = digits > 15 ? doubleHalf(value) : 0;
    const u = Math.max(half, lost);
    return u ? { half: Number(u.toPrecision(6)) } : null;
}

/** `quality.u` of the named amounts ({ name: [value, { printed, raw }] }), the ones with nothing to say left out. */
export function amountsU(parts) {
    const u = {};
    for (const [name, [value, how]] of Object.entries(parts)) {
        if (typeof value !== 'number') continue;
        const x = amountU(value, how);
        if (x) u[name] = x;
    }
    return u;
}

/** A Unix time in seconds as an ISO time. */
export const unixTime = s => new Date(Number(s) * 1000).toISOString().replace('.000Z', 'Z');

/** A Unix time in seconds as its UTC day. */
export const unixDay = s => new Date(Number(s) * 1000).toISOString().slice(0, 10);

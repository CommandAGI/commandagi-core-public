/**
 * The outbound guard's checks that need this host: the settings, the suppression list, the DNS, the clock and the
 * opt-out links' key (docs/outreach.md § compliance; the rules are pure in packages/domain/world/outreach-compliance.js).
 *
 *   ~/.commandagi/settings.json                 `outreach.compliance` (the user level: a folder never sets it)
 *   <driveDir>/outreach/suppressions.jsonl      account-wide opt-outs when a Drive dir is configured (merged with the
 *                                               legacy local ~/.commandagi/outreach/suppressions.jsonl so none are lost)
 *   <driveDir>/outreach/consents.jsonl          account-wide consents when a Drive dir is configured (merged with the
 *                                               legacy local ~/.commandagi/outreach/consents.jsonl)
 *   ~/.commandagi/outreach/suppressions.jsonl   legacy local objections (read-merged with <driveDir>; write target when
 *                                               no Drive dir is configured), and opt-out page pulls
 *   ~/.commandagi/outreach/sent.jsonl           one line per message by email this host sent: the sending domain's
 *                                               daily count and interval, over every folder and campaign (stays per-host)
 *   ~/.commandagi/outreach/consents.jsonl       legacy local consents (read-merged with <driveDir>; write target when
 *                                               no Drive dir is configured)
 *   ~/.commandagi/outreach/domain-holds/<domain>/<id>  a place of the domain's day, held from the check to the count
 *                                               (./grant-holds.mjs lock; lapses as a grant's hold does)
 *
 * The files only grow. The guard fails closed: a list it cannot read, a domain whose records it cannot see, or a
 * missing key refuses the send.
 */
import { readFile, appendFile, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createHmac, randomBytes } from 'node:crypto';
import { resolveTxt as dnsTxt } from 'node:dns/promises';
import path from 'node:path';
import { parseJsonc, mergeSettings } from '../../domain/world/settings.js';
import { withFileLock } from './versions.mjs';
import { createGrantHolds, HOLD_LAPSES_MS } from './grant-holds.mjs';
import { grantsPath } from './grants.mjs';
import {
    complianceProblems, domainOf, dnsProblems, warmupCap, subjectProblem, jurisdictionRule, unsubscribeLink, complianceFooter,
    suppressionRecord, suppressedSet, consentRecord, consentsOf,
} from '../../domain/world/outreach-compliance.js';

const DAY = 86400000;
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const lines = text => String(text ?? '').split('\n').filter(l => l.trim()).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });

/** The signature of an opt-out link: HMAC-SHA256 of the lower-cased address, base64url. The opt-out page checks the same. */
export const optOutSignature = (secret, address) => createHmac('sha256', secret).update(String(address).toLowerCase()).digest('base64url');

const cleanDir = v => (typeof v === 'string' && v.trim() ? path.resolve(v.trim()) : null);

/**
 * `dirs.user`: the user level. `driveDir` (or `dirs.drive`, or `outreach.compliance.driveDir`): optional account Drive
 * root where `outreach/suppressions.jsonl` and `outreach/consents.jsonl` sync across hosts; reads merge both the Drive
 * file and the legacy local `~/.commandagi/outreach/` file. `resolveTxt(name)` → TXT records (string[][]), `fetchImpl`
 * for the opt-out page's list, `env` for the key, `now` → ms.
 */
export function createGuard({ dirs, driveDir = null, resolveTxt = dnsTxt, fetchImpl = fetch, env = process.env, now = () => Date.now() }) {
    const userRoot = path.resolve(dirs.user);
    const explicitDrive = cleanDir(driveDir ?? dirs?.drive);
    const file = name => path.join(dirs.user, 'outreach', name);
    const readAt = async target => readFile(target, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
    const read = name => readAt(file(name));
    const addAt = async (target, record) => {
        await mkdir(path.dirname(target), { recursive: true });
        await withFileLock(target, () => appendFile(target, JSON.stringify(record) + '\n'));
    };
    const add = (name, record) => addAt(file(name), record);
    async function policy() {
        const at = p => readFile(p, 'utf8').then(parseJsonc).catch(e => { if (e.code === 'ENOENT') return {}; throw e; });
        const merged = mergeSettings({ user: await at(path.join(dirs.user, 'settings.json')) }, { folders: [] });
        return merged.get('outreach.compliance');
    }
    const resolveSharedDir = async p => {
        const dir = explicitDrive ?? cleanDir((p !== undefined ? p : await policy())?.driveDir);
        return dir && dir !== userRoot ? dir : null;
    };
    const sharedFile = (dir, name) => path.join(dir, 'outreach', name);
    const readMerged = async (name, p) => {
        const dir = await resolveSharedDir(p);
        const local = lines(await read(name));
        if (!dir) return local;
        return [...local, ...lines(await readAt(sharedFile(dir, name)))];
    };
    const targetFor = async (name, p) => {
        const dir = await resolveSharedDir(p);
        return dir ? sharedFile(dir, name) : file(name);
    };
    const txt = async name => {
        try { return (await resolveTxt(name)).map(parts => parts.join('')); }
        catch (e) { if (['ENOTFOUND', 'ENODATA'].includes(e.code)) return []; throw refuse(`the DNS did not answer for ${name} (${e.code ?? e.message}): the sending domain cannot be checked`, 503); }
    };

    const holds = createGrantHolds(grantsPath(dirs.user));
    const holdDir = domain => file(path.join('domain-holds', domain));
    /** The places held now under a domain: how many, and when the latest was taken. A lapsed one is removed. */
    async function heldUnder(domain) {
        const dir = holdDir(domain);
        let n = 0, latest = 0;
        for (const name of await readdir(dir).catch(e => { if (e.code === 'ENOENT') return []; throw e; })) {
            const made = await stat(path.join(dir, name)).then(s => s.mtimeMs, () => null);
            if (made === null) continue;
            if (Date.now() - made > HOLD_LAPSES_MS) await rm(path.join(dir, name), { force: true });
            else { n++; latest = Math.max(latest, made); }
        }
        return { n, latest };
    }

    const api = {
        policy,
        /** Every suppressed address this host knows. With the opt-out page's list pulled first when the policy names one. */
        async suppressed({ pull = true } = {}) {
            const p = await policy();
            if (pull && p?.suppressionsUrl) await api.pull(p);
            return suppressedSet(await readMerged('suppressions.jsonl', p));
        },
        /** The first of `addresses` on the list, or null. */
        async objected(addresses, options) {
            const list = await api.suppressed(options);
            return addresses.find(a => list.has(String(a).toLowerCase())) ?? null;
        },
        /** Refuse a message to a person if any address of theirs objected, whichever address this message goes to. */
        async refuseObjected(addresses) {
            const hit = await api.objected(addresses);
            if (hit) throw refuse(`${hit} objected (the suppression list): no sender writes to them again`, 409);
        },
        /** Record an objection (an opt-out, a reply that objects, a person's note). Idempotent per address in the target file. */
        async suppress({ address, way, by, note }) {
            const r = suppressionRecord({ t: new Date(now()).toISOString(), address, way, by, note });
            const target = await targetFor('suppressions.jsonl');
            if (suppressedSet(lines(await readAt(target))).has(r.address)) return { address: r.address, already: true };
            await addAt(target, r);
            return { address: r.address, recorded: r };
        },
        /** Record a person's consent to news by email (the caller checked its evidence). One line per consent. */
        async consent({ address, by, campaign, run, evidence, note }) {
            const r = consentRecord({ t: new Date(now()).toISOString(), address, by, campaign, run, evidence, note });
            await addAt(await targetFor('consents.jsonl'), r);
            return r;
        },
        async consents() {
            const all = await readMerged('consents.jsonl');
            all.sort((a, b) => (Date.parse(a?.t) || 0) - (Date.parse(b?.t) || 0));
            return consentsOf(all);
        },
        /** Pull the opt-out page's list into the target list (shared Drive when configured, else this host's). Fails closed. */
        async pull(p) {
            const secret = env[p.secretEnv];
            if (!secret) throw refuse(`${p.secretEnv} is not set in this host's environment: the opt-out list cannot be read, so nothing is sent`, 424);
            let res;
            try { res = await fetchImpl(p.suppressionsUrl, { headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(15000) }); }
            catch (e) { throw refuse(`the opt-out list at ${p.suppressionsUrl} did not answer (${e?.cause?.code ?? e?.name}): nothing is sent until it does`, 503); }
            if (!res.ok) throw refuse(`the opt-out list at ${p.suppressionsUrl} answered ${res.status}: nothing is sent until it answers`, 503);
            const target = await targetFor('suppressions.jsonl', p);
            const known = suppressedSet(lines(await readAt(target)));
            for (const r of lines(await res.text())) {
                const a = String(r.address ?? '').toLowerCase();
                if (!a || known.has(a)) continue;
                await addAt(target, suppressionRecord({ t: r.t ?? new Date(now()).toISOString(), address: a, way: r.way ?? 'opt-out page', note: r.note }));
                known.add(a);
            }
        },
        /**
         * Every check of a message by email, in order; → { from, domain, footer, body, subject, rule, cap, sentToday }
         * or a refusal (status 422 / 409 / 424 / 503) whose message says which rule. `from` is the connection's From;
         * `addresses` is every address of the person, `to` the one this message goes to.
         */
        async check({ from, to, addresses = [to], data, subject, body, first = true, writtenBy, reserve = false }) {
            const p = await policy();
            const problems = complianceProblems(p);
            if (problems.length) throw refuse(problems.join('; '), 424);
            const domain = domainOf(from);
            if (!domain) throw refuse('the connection names no From address (`from` in its connection file): the sender cannot be shown to be accurate', 424);
            const d = p.domains[domain];
            if (!d) throw refuse(`${domain} is not a sending domain of outreach.compliance.domains: it has no warm-up and no checked records`, 424);
            await api.refuseObjected(addresses);
            const subj = subjectProblem(subject, { first });
            if (subj) throw refuse(`the subject deceives: ${subj}`);
            const rule = jurisdictionRule(to, data, { consent: (await api.consents()).get(String(to).toLowerCase()) ?? null });
            if (!rule.ok) throw refuse(`the ${rule.region === 'eu' ? 'EU' : rule.region === 'uk' ? 'UK' : rule.region === 'ca' ? 'Canadian' : 'jurisdiction'} rule: ${rule.reason}`);
            const dns = dnsProblems(domain, d.dkimSelector, { spf: await txt(domain), dkim: await txt(`${d.dkimSelector}._domainkey.${domain}`), dmarc: await txt(`_dmarc.${domain}`) });
            if (dns.length) throw refuse(`the sending domain is not aligned: ${dns.join('; ')}`, 424);
            // The count and the place are one step: sends at once would each read the same count before any is recorded.
            const placed = await holds.appending(file(path.join('domain-holds', `${domain}.lock`)), async () => {
                const t = now(), sent = lines(await read('sent.jsonl')).filter(r => r.domain === domain && t - Date.parse(r.t) < DAY);
                const held = await heldUnder(domain);
                const cap = warmupCap(d, t), used = sent.length + held.n;
                if (used >= cap) throw refuse(`${domain} has sent ${used} of today's ${cap} (warm-up day ${Math.floor((t - Date.parse(`${d.warmupStart}T00:00:00Z`)) / DAY) + 1}); the cap resets as messages age past 24 hours`, 429);
                const last = Math.max(0, ...sent.map(r => Date.parse(r.t)), held.latest);
                if (d.minIntervalSeconds && last && t - last < d.minIntervalSeconds * 1000) throw refuse(`${domain} sent ${Math.round((t - last) / 1000)} s ago; it waits ${d.minIntervalSeconds} s between messages`, 429);
                if (!reserve) return { cap, sentToday: sent.length, release: async () => { } };
                const place = path.join(holdDir(domain), `h-${randomBytes(8).toString('hex')}`);
                await mkdir(holdDir(domain), { recursive: true });
                await writeFile(place, '', { flag: 'wx' });
                return { cap, sentToday: sent.length, release: () => rm(place, { force: true }) };
            });
            try {
                const secret = env[p.secretEnv];
                if (!secret) throw refuse(`${p.secretEnv} is not set in this host's environment: no opt-out link can be made, so nothing is sent`, 424);
                const link = unsubscribeLink(p.unsubscribeUrl, to, optOutSignature(secret, to));
                const footer = complianceFooter({ policy: p, link, source: data?.email_page, writtenBy, consent: rule.consent ? (await api.consents()).get(String(to).toLowerCase()) : null });
                return { from, domain, subject: String(subject).trim(), body: `${String(body).trimEnd()}\n\n${footer}\n`, footer, rule, cap: placed.cap, sentToday: placed.sentToday, link, release: placed.release };
            } catch (e) { await placed.release(); throw e; }
        },
        /** After a message by email left (sent or unknown): it counts against its domain's cap. */
        async counted({ domain, action, folder, state }) {
            await add('sent.jsonl', { t: new Date(now()).toISOString(), domain, action, folder, state });
        },
    };
    return api;
}

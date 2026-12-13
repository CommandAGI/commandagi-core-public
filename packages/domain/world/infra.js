/**
 * Infrastructure as code: the plan that converges an account's declared machines (`infra/vpn/<name>/exit.tsx`,
 * docs/vpn.md § exits as code) with what a provider runs. Pure: the reconciler (`scripts/infra/infra.mjs`) reads the
 * declarations and the providers' live state and executes the plan; this module only compares them.
 *
 * Ownership rule: a live server is CommandAGI's only when its provider tag says so (`EXIT_TAG`, with the exit's name
 * in `EXIT_NAME_TAG`). The plan never updates or destroys a server without that tag, whatever its name.
 */

/** The tag every exit CommandAGI makes carries at its provider (a Hetzner label, a Vultr tag). */
export const EXIT_TAG = 'commandagi-vpn-exit';
/** The tag that names the declared exit a server is (`commandagi-exit=fsn-1`). */
export const EXIT_NAME_TAG = 'commandagi-exit';
/** The digest of the exit package a server was made from (its cloud-init runs once: a newer package means a new server). */
export const EXIT_PACKAGE_TAG = 'commandagi-exit-package';
/** The fields whose change replaces the server (destroy, then create with the same keys and node). */
export const REPLACING_FIELDS = ['region', 'size', 'image', 'package'];

/**
 * The plan: `declared` are exits as `exitWithDefaults` gives them (plus `folder`); `live` are the servers the
 * providers list with our tag: `{ provider, id, name, exit, region, size, image, ip, monthlyUsd? }` (`exit` is the
 * `EXIT_NAME_TAG` value). Providers whose state could not be read are named in `unread`: their declared exits are
 * planned as if nothing exists there, and none of their servers is destroyed.
 */
export function planExits(declared, live, { unread = [] } = {}) {
    const plan = { create: [], update: [], destroy: [], unchanged: [], disabled: [], refused: [] };
    const names = new Map();
    for (const d of declared) {
        if (names.has(d.name)) { plan.refused.push({ exit: d.name, reason: `declared twice (${names.get(d.name)} and ${d.folder})` }); continue; }
        names.set(d.name, d.folder);
    }
    const ours = live.filter(s => s.tagged !== false);
    const byName = new Map(ours.map(s => [`${s.provider}/${s.exit}`, s]));
    for (const d of declared) {
        if (plan.refused.some(r => r.exit === d.name)) continue;
        const now = byName.get(`${d.provider}/${d.name}`) ?? null;
        if (!d.enabled) {
            if (now) plan.destroy.push({ exit: d.name, provider: d.provider, server: now, reason: 'declared enabled={false}' });
            else plan.disabled.push({ exit: d.name, provider: d.provider });
            continue;
        }
        if (!now) { plan.create.push({ exit: d.name, provider: d.provider, want: d, unread: unread.includes(d.provider) }); continue; }
        const changes = REPLACING_FIELDS.filter(k => String(now[k]) !== String(d[k])).map(k => ({ field: k, from: now[k], to: d[k] }));
        if (changes.length) plan.update.push({ exit: d.name, provider: d.provider, server: now, want: d, changes, how: 'replace' });
        else plan.unchanged.push({ exit: d.name, provider: d.provider, server: now, want: d });
    }
    const wanted = new Set(declared.map(d => `${d.provider}/${d.name}`));
    for (const s of ours) {
        if (!wanted.has(`${s.provider}/${s.exit}`)) plan.destroy.push({ exit: s.exit, provider: s.provider, server: s, reason: 'no declaration names it' });
    }
    return plan;
}

/** Monthly cost in USD of the exits the plan leaves running, by the declared ceiling of each (`maxMonthlyUsd`). */
export function monthlyAfter(plan) {
    const running = [...plan.create, ...plan.update, ...plan.unchanged].map(e => e.want);
    const known = running.filter(w => typeof w.maxMonthlyUsd === 'number');
    const unknown = running.length - known.length;
    return { usd: Math.round(known.reduce((a, w) => a + w.maxMonthlyUsd, 0) * 100) / 100, unknown };
}

/** The plan as lines a person reads, in the monitors plan's words (create / update / destroy / unchanged). */
export function planLines(plan) {
    const n = k => plan[k].length;
    const cost = monthlyAfter(plan);
    const lines = [`create ${n('create')}, update ${n('update')}, destroy ${n('destroy')}, unchanged ${n('unchanged')}, disabled ${n('disabled')}` +
        `; at most $${cost.usd.toFixed(2)}/month after apply${cost.unknown ? ` (+${cost.unknown} without a declared price)` : ''}`];
    for (const e of plan.create) lines.push(`create  ${e.exit}  ${e.provider} ${e.want.region} ${e.want.size} ${e.want.image}  ${e.want.country}  ≤ $${fmt(e.want.maxMonthlyUsd)}/month${e.unread ? '  (live state not read)' : ''}`);
    for (const e of plan.update) lines.push(`update  ${e.exit}  ${e.provider} ${e.changes.map(c => `${c.field} ${c.from} → ${c.to}`).join(', ')}  (replace: destroy, then create)`);
    for (const e of plan.destroy) lines.push(`destroy ${e.exit}  ${e.provider} server ${e.server.id} ${e.server.ip ?? ''}  (${e.reason})`);
    for (const e of plan.unchanged) lines.push(`ok      ${e.exit}  ${e.provider} server ${e.server.id} ${e.server.ip ?? ''}`);
    for (const e of plan.disabled) lines.push(`off     ${e.exit}  ${e.provider}  (enabled={false}: not created)`);
    for (const r of plan.refused) lines.push(`refused ${r.exit}: ${r.reason}`);
    return lines;
}

const fmt = v => (typeof v === 'number' ? v.toFixed(2) : '?');

/** Whether the plan changes anything at a provider. */
export const planChanges = plan => plan.create.length + plan.update.length + plan.destroy.length > 0;

/**
 * The cloud-init user data that makes a server an exit (docs/vpn.md § exit nodes): the exit package's files, its
 * single-use claim token and its config, then `install.sh` and the service. No private key and no node token: the box
 * makes its key pair and claims its node, which is also where its token is answered (docs/vpn.md § credentials of an
 * exit). A provider's metadata service can read this data for the server's whole life, so it holds only a token that
 * is spent at the first boot. `files` maps a name in the package (`install.sh`, `exit-node.mjs`, `vpn.js`,
 * `commandagi-exit.service`) to its gzip+base64 text, which keeps the whole under Hetzner's 32 KiB limit.
 */
export function exitUserData({ api, node, claim, verifyKey, files }) {
    const file = (path, content, mode, encoding) => [
        `  - path: ${path}`,
        `    permissions: '${mode}'`,
        ...(encoding ? [`    encoding: ${encoding}`] : []),
        `    content: ${encoding ? content : JSON.stringify(content)}`,
    ].join('\n');
    return [
        '#cloud-config',
        '# A CommandAGI VPN exit, made by `make infra-apply` from infra/vpn/<name>/exit.tsx (docs/vpn.md § exits as code).',
        'package_update: true',
        'packages: [wireguard-tools, nftables, nodejs, procps, iproute2, curl]',
        'write_files:',
        ...Object.entries(files).map(([name, gz]) => file(`/root/vpn-exit/${name}`, gz, name.endsWith('.sh') ? '0755' : '0644', 'gz+b64')),
        file('/etc/commandagi-exit/claim-token', claim + '\n', '0600'),
        'runcmd:',
        `  - [sh, -c, "cd /root/vpn-exit && COMMANDAGI_VERIFY_KEY='${verifyKey}' ./install.sh '${api}' '${node}' \\"$(ip route show default | awk '{print $5; exit}')\\" && systemctl enable --now commandagi-exit"]`,
        '',
    ].join('\n');
}

/** WireGuard's key encoding: 32 raw bytes as standard base64 (from a JWK's base64url). */
export const wgKeyFromJwk = b64url => {
    const s = b64url.replace(/-/g, '+').replace(/_/g, '/');
    return s + '='.repeat((4 - (s.length % 4)) % 4);
};

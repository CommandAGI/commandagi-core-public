import { probeHost } from './service.mjs';

export async function screensCli(argv, { userDir }) {
    const [op = 'list', ...rest] = argv;
    if (!['add', 'list', 'remove'].includes(op)) throw Error('commandagi screens add|list|remove <unit> [--size 1920x1080] [--browser] [--desktop]');
    const found = await probeHost(userDir);
    if (!found) throw Error('nothing is hosting this machine — run `commandagi daemon start`');
    const sizeAt = rest.indexOf('--size');
    if (sizeAt >= 0 && !rest[sizeAt + 1]) throw Error('--size needs WIDTHxHEIGHT');
    const args = { op, ...(op === 'remove' ? { unit: rest[0] } : {}), ...(sizeAt >= 0 ? { size: rest[sizeAt + 1] } : {}), ...(rest.includes('--browser') ? { browser: true } : {}), ...(rest.includes('--desktop') ? { desktop: true } : {}) };
    if (op === 'remove' && !args.unit) throw Error('commandagi screens remove <unit>');
    const r = await fetch(`${found.record.url}/screens`, { method: 'POST', headers: { authorization: `Bearer ${found.record.token}`, 'content-type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(120000) });
    const body = await r.json();
    if (!r.ok) throw Error(body.error ?? `screens: HTTP ${r.status}`);
    console.log(JSON.stringify(body, null, 2));
    return body;
}

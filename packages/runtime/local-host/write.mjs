/**
 * A file written on this host, under a files grant (grants.mjs authorizeWrite): the MCP's write_file, a proposal's
 * copies, a PDF's or a world's save, a paired host's page editing a file here through the relay (relay.mjs `write`), and a
 * contract's write intent (integrity.mjs), which passes write_file's admission.
 * One path decides where a write lands (writeTarget) and one write checks the version it replaces and records the
 * action with the principal before the bytes change (writeExpectedFile): never a second way to replace a file.
 *
 * A write names the version it replaces (null: the file must not exist), so a file changed meanwhile is refused with
 * 412 and nothing is written. The record goes to the user level's writes.jsonl before the bytes are written (who, the
 * grant that covered it, the versions from → to, the size); nothing here retries.
 */
import path from 'node:path';
import { realpath, lstat, writeFile, mkdir, rename, appendFile } from 'node:fs/promises';
import { parseAddress } from '../../domain/world/addresses.js';
import { hiddenSegments } from './paths.mjs';
import { versionAt, versionOf, withFileLock } from './versions.mjs';
import { hostArtifactTriggers } from './artifact-triggers.mjs';
const refusal = (message, status = 422) => Object.assign(Error(message), { status });
/**
 * Where a write lands: the absolute path of the file at an address, after checking that neither the file (if it
 * exists) nor its nearest existing folder resolves outside its drive (also through a link), and that it is no folder.
 */
/** An env file (`.env`, `.env.<tier>`): the one dotfile keys_create writes, a key's line and nothing else (./keys.mjs). */
export const ENV_FILE = /^\.env(\.[A-Za-z0-9_-]+)*$/;
export async function writeTarget(here, addr, { envFile = false } = {}) {
    const l = here.locate(addr);
    const fence = here.fenced?.(addr);
    if (fence)
        throw refusal(`${addr}: ${fence.why}`, 403);
    if (!here.writable(addr))
        throw refusal(`${addr} is read-only on this host`, 403);
    const { path: p } = parseAddress(addr);
    // The user level is written only where it holds definitions, worlds and dashboards: never its settings, grants,
    // credentials or the host's own files (those change through their own doors: `grant`, the CLI).
    const inUser = l.kind === 'user' ? p.split('/').slice(1).join('/') : null;
    const name = p.split('/').pop() ?? '';
    const hidden = envFile && ENV_FILE.test(name) ? hiddenSegments(p.slice(0, -name.length)) : hiddenSegments(p);
    if (inUser !== null ? !/^(devices|worlds|dashboards)\//.test(inUser) || hiddenSegments(inUser) : !p || hidden)
        throw refusal(inUser !== null ? `${addr}: the user level is written only in its devices/, worlds/ and dashboards/` : `${addr}: dotfiles are not written`, 403);
    const realRoot = await realpath(l.root).catch(() => path.resolve(l.root)), target = path.resolve(l.abs);
    if (!target.startsWith(realRoot + path.sep) && !target.startsWith(path.resolve(l.root) + path.sep))
        throw refusal('outside its drive', 403);
    let probe = target;
    for (;;) {
        try {
            const real = await realpath(probe);
            if (real !== realRoot && !real.startsWith(realRoot + path.sep))
                throw refusal(`${addr} leads out of its drive`, 403);
            break;
        }
        catch (e) {
            if (e.code !== 'ENOENT')
                throw e;
            probe = path.dirname(probe);
        }
    }
    const st = await lstat(target).catch(() => null);
    if (st?.isDirectory())
        throw refusal(`${addr} is a folder`);
    return target;
}
/** Write `bytes` at `target` if it is the version `expect` names (null: it must not exist), recording first via `record(current, next)`. */
export async function writeExpectedFile(target, addr, expect, bytes, record = async () => { }) {
    return withFileLock(target, async () => {
        const current = await versionAt(target);
        if (current !== expect)
            throw refusal(`${addr} changed elsewhere since it was read (its version now: ${current ?? 'none — it does not exist'}); nothing was written`, 412);
        const next = versionOf(bytes);
        await record(current, next);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target + '.part', bytes);
        await rename(target + '.part', target);
        try {
            hostArtifactTriggers.onFileSaved({ path: addr || target, bytes, reason: 'interactive' });
        } catch { /* trigger dispatch never fails a committed write */ }
        return next;
    });
}
/** What a write records in the user level's writes.jsonl before it happens (who, the grant, the versions). */
export async function recordWrite(userDir, who, fields) {
    await mkdir(userDir, { recursive: true });
    await appendFile(path.join(userDir, 'writes.jsonl'), JSON.stringify({ t: new Date().toISOString(), by: who.principal, ...(who.account ? { account: who.account } : {}), ...fields }) + '\n');
}

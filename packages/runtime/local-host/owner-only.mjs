/**
 * Make a file the owner's alone. POSIX: mode 0600. Windows: a mode is not a permission model there, so the DACL keeps one
 * entry, the signed-in user (icacls: drop inherited entries, grant only that user). host.json (the account key) and the
 * other secret files of the host go through this one function, by `updateJsonFile` (versions.mjs).
 */
import { chmod } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { userInfo } from 'node:os';

const run = promisify(execFile);

/** The icacls arguments that leave `user` the only entry on `file`. */
export const ownerOnlyAcl = (file, user) => [file, '/inheritance:r', '/grant:r', `${user}:F`];

export async function ownerOnly(file, mode = 0o600) {
    await chmod(file, mode);
    if (process.platform !== 'win32') return;
    const user = process.env.USERDOMAIN && process.env.USERNAME ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : userInfo().username;
    await run('icacls', ownerOnlyAcl(file, user), { windowsHide: true });
}

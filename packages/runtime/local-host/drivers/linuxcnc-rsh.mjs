/**
 * LinuxCNC 2.9 through linuxcncrsh on TCP 5007 (packages/runtime/adapters/linuxcnc.js). linuxcncrsh has no upload
 * verb, so the driver writes a program as a new file into `programDir` and opens it there by path. `programDir` is a
 * directory this host and the LinuxCNC process both see (the host running on the LinuxCNC machine, or a shared mount).
 * Never an existing file. Passwords stay in this process's memory; the driver never records them. Reach linuxcncrsh
 * over loopback or a tunnel: it is cleartext and its `get` is unauthenticated.
 */
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connectLines } from './tcp.mjs';
import { LinuxCncDriver } from '../../adapters/linuxcnc.js';
import { sessionOf } from '../../adapters/gcode-drivers.js';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(5007);
export async function open({ channel, config = {}, onRecord, onLog, onStatus }) {
    const host = String(config.host || '127.0.0.1').trim(), port = config.port === undefined || config.port === '' ? 5007 : Number(config.port);
    const programDir = String(config.programDir ?? '').trim();
    if (!programDir || !path.isAbsolute(programDir) || /\s/.test(programDir))
        throw Error('programDir must be an absolute path without spaces that LinuxCNC can also read');
    if (!(await stat(programDir).catch(() => null))?.isDirectory())
        throw Error(`programDir ${programDir} is not a directory on this host`);
    const writeProgram = async (name, text) => {
        const file = path.join(programDir, name);
        await writeFile(file, text, { flag: 'wx' });
        return file;
    };
    const transport = await connectLines({ host, port });
    const driver = new LinuxCncDriver(transport, { channel, onRecord, onLog, onStatus, writeProgram, password: config.password || undefined, enablePassword: config.enablePassword || undefined, pollMs: config.pollMs, rotary: String(config.rotary ?? '').replace(/[^ABCabc]/g, ''), timeoutMs: config.timeoutMs });
    try {
        onLog?.(`identified: ${await driver.connect()}`);
    }
    catch (e) {
        driver.dispose();
        transport.close();
        throw e;
    }
    return sessionOf(driver, () => transport.close());
}

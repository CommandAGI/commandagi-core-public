/**
 * A USB HID device through Linux's hidraw node (`/dev/hidrawN`), with no package: one report written as the report
 * number and its bytes (0 for a device with one unnumbered report, as hidapi and PyLabRobot's io/hid.py write it), and
 * each read is one input report. The node is opened non-blocking and read every `pollMs`, so a close never waits on a
 * read that no report will end.
 *
 * - The person names the node (`config.path`): that is the act that binds it. Nothing scans for a device.
 * - What the node is comes from sysfs (`/sys/class/hidraw/<node>/device/uevent`: HID_ID bus:vendor:product, HID_NAME,
 *   HID_UNIQ), read with no write to the device.
 * - A read or write error, or a node that goes away, ends the link once (`onClose`); nothing reopens it.
 */
import { open as openFile, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename } from 'node:path';
/** What sysfs says the node at `path` is: { vendor, product, name, serial } (vendor and product as numbers). Throws when it says nothing. */
export async function hidrawIdentity(path, { read = readFile } = {}) {
    if (typeof path !== 'string' || !/^\/dev\/hidraw\d+$/.test(path.trim()))
        throw Error('name the HID node as /dev/hidrawN (Linux hidraw)');
    const text = await read(`/sys/class/hidraw/${basename(path.trim())}/device/uevent`, 'utf8');
    const field = k => new RegExp(`^${k}=(.*)$`, 'm').exec(text)?.[1]?.trim();
    const id = /^[0-9A-F]+:([0-9A-F]+):([0-9A-F]+)$/i.exec(field('HID_ID') ?? '');
    if (!id)
        throw Error(`sysfs names no HID id for ${path}`);
    return { vendor: parseInt(id[1], 16), product: parseInt(id[2], 16), name: field('HID_NAME') ?? null, serial: field('HID_UNIQ') || null };
}
/** → { write(report), onReport(f), onClose(f), close() }: a Uint8Array report in, each input report out. */
export async function openHidraw(path, { size = 64, pollMs = 5 } = {}) {
    const fh = await openFile(path, constants.O_RDWR | constants.O_NONBLOCK).catch(e => { throw Error(`cannot open ${path}: ${e.message}`); });
    const listeners = new Set(), closers = new Set();
    let ended = false, timer = null;
    const buf = Buffer.alloc(size + 1);
    const end = reason => {
        if (ended)
            return;
        ended = true;
        clearTimeout(timer);
        fh.close().catch(() => { });
        for (const f of closers)
            try { f(reason); }
            catch { }
    };
    const poll = async () => {
        for (;;) {
            if (ended)
                return;
            let n;
            try {
                ({ bytesRead: n } = await fh.read(buf, 0, buf.length, null));
            }
            catch (e) {
                if (e.code === 'EAGAIN' || e.code === 'EWOULDBLOCK')
                    break;
                return end(`hid read failed: ${e.message}`);
            }
            if (n === 0)
                return end('the HID node ended');
            const report = Uint8Array.from(buf.subarray(0, n));
            for (const f of listeners)
                try { f(report); }
                catch { }
        }
        timer = setTimeout(poll, pollMs);
        timer.unref?.();
    };
    void poll();
    return {
        onReport(f) { listeners.add(f); return () => listeners.delete(f); },
        onClose(f) { closers.add(f); return () => closers.delete(f); },
        async write(report) {
            if (ended)
                throw Error('the HID link is closed; the reader\'s state is unknown');
            try {
                await fh.write(Buffer.concat([Buffer.from([0]), Buffer.from(report)]));
            }
            catch (e) {
                end(`hid write failed: ${e.message}`);
                throw e;
            }
        },
        async close() { end('closed'); }
    };
}

/**
 * What is plugged into this computer, and what the bench runner needs on it (docs/commissioning.md § the fleet at the
 * bench). A listing for the person at the bench: it opens no device, sends nothing and binds nothing. The person names
 * the unit each attached device is; that answer is the configuration that binds it (docs/devices.md § drivers).
 *
 *   attachedDevices({ platform, exec, fs, interfaces }) → [{ kind: 'serial' | 'adb' | 'ios' | 'net', id, label }]
 *   benchTools({ platform, exec, load }) → [{ tool, for, ok, detail }]
 *
 * Serial ports on Linux are named by their physical USB path (/dev/serial/by-path/…): the 3018 routers and the
 * Ender-3 V3 SE printers carry CH340 bridges without serial numbers, so their /dev/serial/by-id names collide and only
 * the port they are plugged into tells them apart. Label each cable and hub port with the unit's uid.
 */
import { execFile } from 'node:child_process';
import { readdir, realpath } from 'node:fs/promises';
import os from 'node:os';

/** USB bridges seen on the fleet's machines (vendor:product → what it usually is). A hint, never a binding. */
export const USB_HINTS = Object.freeze({
    '1a86:7523': 'CH340 USB serial (3018 GRBL boards, Ender-3 V3 SE)',
    '1a86:55d4': 'CH9102 USB serial',
    '10c4:ea60': 'CP210x USB serial (ESP32 boards)',
    '0403:6001': 'FTDI USB serial',
    '0483:5740': 'STM32 virtual COM port (32-bit printer boards)',
    '16c0:0483': 'Teensy USB serial',
    '303a:1001': 'Espressif USB serial/JTAG (ESP32-S3, ESP32-C3): a BLE relay or a camera on its flashing port'
});

const run = (cmd, args, timeout = 5000) => new Promise(resolve => {
    execFile(cmd, args, { timeout, windowsHide: true }, (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error }));
});

const fsDefault = { readdir, realpath };

async function linuxSerial({ fs, exec }) {
    const links = async dir => {
        const names = await fs.readdir(dir).catch(() => []);
        return Promise.all(names.map(async n => ({ link: `${dir}/${n}`, name: n, dev: await fs.realpath(`${dir}/${n}`).catch(() => null) })));
    };
    const byPath = await links('/dev/serial/by-path'), byId = await links('/dev/serial/by-id');
    const devs = [...new Set([...byPath, ...byId].map(l => l.dev).filter(Boolean))].sort();
    const out = [];
    for (const dev of devs) {
        const props = Object.fromEntries((await exec('udevadm', ['info', '-q', 'property', '-n', dev])).stdout.split('\n').map(l => l.split('=')).filter(p => p.length === 2));
        const vidpid = props.ID_VENDOR_ID && props.ID_MODEL_ID ? `${props.ID_VENDOR_ID}:${props.ID_MODEL_ID}`.toLowerCase() : null;
        const id = byPath.find(l => l.dev === dev)?.link ?? byId.find(l => l.dev === dev)?.link ?? dev;
        const named = byId.find(l => l.dev === dev)?.name;
        out.push({ kind: 'serial', id, label: [dev, named, vidpid, vidpid && USB_HINTS[vidpid], props.ID_SERIAL_SHORT && `serial ${props.ID_SERIAL_SHORT}`].filter(Boolean).join(' · ') });
    }
    return out;
}

async function macSerial({ fs }) {
    const names = (await fs.readdir('/dev').catch(() => [])).filter(n => /^cu\.(usbserial|usbmodem|wchusbserial|SLAB_USBtoUART)/.test(n)).sort();
    return names.map(n => ({ kind: 'serial', id: `/dev/${n}`, label: n }));
}

async function windowsSerial({ exec }) {
    const r = await exec('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match "\\(COM\\d+\\)" } | ForEach-Object { $_.Name + "|" + $_.DeviceID }']);
    return r.stdout.split(/\r?\n/).filter(Boolean).map(l => {
        const [name, device = ''] = l.split('|'), com = /\((COM\d+)\)/.exec(name)?.[1];
        const m = /VID_([0-9A-F]{4})&PID_([0-9A-F]{4})/i.exec(device), vidpid = m ? `${m[1]}:${m[2]}`.toLowerCase() : null;
        return com ? { kind: 'serial', id: com, label: [name.trim(), vidpid, vidpid && USB_HINTS[vidpid]].filter(Boolean).join(' · ') } : null;
    }).filter(Boolean);
}

/** `adb devices -l`: one line per device; only those in the `device` state (authorized) can be driven. */
export function parseAdbDevices(text) {
    return text.split(/\r?\n/).slice(1).map(l => l.trim()).filter(Boolean).map(l => {
        const [serial, state, ...rest] = l.split(/\s+/), props = Object.fromEntries(rest.map(p => p.split(':')).filter(p => p.length === 2));
        return { kind: 'adb', id: serial, state, label: [props.model?.replace(/_/g, ' '), state !== 'device' && `${state}: accept this computer's key on the phone`].filter(Boolean).join(' · ') || serial };
    });
}

/** go-ios `ios list`: {"deviceList":["<udid>", …]}. */
export function parseIosList(text) {
    try {
        return (JSON.parse(text).deviceList ?? []).map(udid => ({ kind: 'ios', id: udid, label: `iPhone or iPad ${udid}: forward its WebDriverAgent first (ios forward --udid ${udid} 8100 8100; 8101 for a second phone)` }));
    }
    catch {
        return [];
    }
}

/**
 * A phone's tether: Android's RNDIS gives 192.168.42.x (or an interface named usb0 / rndis0), an iPhone's Personal
 * Hotspot over USB 172.20.10.x. The address is shown so the person can tell it from this computer's own network.
 */
export function tetherInterfaces(interfaces) {
    const out = [];
    for (const [name, addrs] of Object.entries(interfaces ?? {})) {
        const v4 = (addrs ?? []).find(a => a.family === 'IPv4' || a.family === 4);
        if (!v4 || v4.internal)
            continue;
        const phone = /^192\.168\.42\./.test(v4.address) ? 'Android tether' : /^172\.20\.10\./.test(v4.address) ? 'iPhone Personal Hotspot' : /^(usb\d+|rndis\d+)$/.test(name) ? 'USB network' : null;
        if (phone)
            out.push({ kind: 'net', id: name, label: `${phone} · ${v4.address}` });
    }
    return out;
}

export async function attachedDevices({ platform = process.platform, exec = run, fs = fsDefault, interfaces = os.networkInterfaces() } = {}) {
    const serial = platform === 'linux' ? await linuxSerial({ fs, exec }) : platform === 'darwin' ? await macSerial({ fs }) : platform === 'win32' ? await windowsSerial({ exec }) : [];
    const adb = await exec('adb', ['devices', '-l']);
    const ios = await exec('ios', ['list']);
    return [...serial, ...(adb.ok ? parseAdbDevices(adb.stdout) : []), ...(ios.ok ? parseIosList(ios.stdout) : []), ...tetherInterfaces(interfaces)];
}

const firstLine = s => s.split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? '';

/** The software the runner needs on this computer, per family, and the exact fix when it is missing. */
export async function benchTools({ platform = process.platform, exec = run, load = name => import(name) } = {}) {
    const tools = [];
    const check = async (tool, use, cmd, args, fix) => {
        const r = await exec(cmd, args);
        tools.push({ tool, for: use, ok: r.ok, detail: r.ok ? firstLine(r.stdout || r.stderr) : fix });
    };
    const serialport = await load(['serial', 'port'].join('')).then(m => !!m?.SerialPort).catch(() => false);
    tools.push({ tool: 'serialport', for: 'printers and routers over USB (marlin-serial, grbl-serial)', ok: serialport, detail: serialport ? 'installed' : 'pnpm add -w serialport (in the repository), then run again' });
    await check('adb', 'Android phones (android-adb)', 'adb', ['version'], 'install Android platform-tools (apt install adb, or the SDK platform-tools), then accept this computer on each phone');
    await check('go-ios', 'iPhones (ios-wda)', 'ios', ['version'], 'install go-ios (npm install -g go-ios, or its release binary as `ios`) and run `ios forward 8100 8100` per phone');
    await check('python3', 'notebook kernel (python-kernel), a real terminal (pty-shell)', platform === 'win32' ? 'python' : 'python3', ['--version'], 'install Python 3');
    if (platform === 'linux') {
        const wayland = !!process.env.WAYLAND_DISPLAY;
        await check(wayland ? 'ydotool' : 'xdotool', 'screen and input (computer)', wayland ? 'ydotool' : 'xdotool', wayland ? ['help'] : ['version'], `install ${wayland ? 'ydotool' : 'xdotool'}`);
    }
    return tools;
}

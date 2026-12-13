/**
 * A FIRMWARE'S PINS FROM ITS SCHEMATIC (docs/eda-authoring.md § a firmware's pins from the schematic).
 *
 *   commandagi pins <schematic> --part U1 [--c FILE] [--rust FILE]
 *        the part's pins with their nets (the schematic's `sch_pin_map`); --c writes the C/C++ header, --rust the Rust
 *        module
 *   commandagi pins --ini <platformio.ini> --env E [--c FILE] [--rust FILE]
 *        the same for one firmware target: the env names its schematic and part (`custom_pins_schematic`,
 *        `custom_pins_part`). Its pin tables are checked first (below); a mismatch writes nothing and exits 1. A
 *        firmware build runs this (scripts/firmware/pins.py) and includes the header it writes.
 *   commandagi check <platformio.ini> [--env E]
 *        every firmware target of the file that names a schematic, its pin tables against the schematic, both ways
 *
 * A firmware's pin tables, each checked against the part's nets:
 *   its code    `CAGI_PIN_IS(MY_PIN, NET);` beside its own table: MY_PIN is read as the build would (the env's -D
 *               flags, the #if branches, `#define`, `const`/`constexpr`, `GPIO_NUM_<n>`) and must be the GPIO the
 *               schematic puts NET on. The build checks the same line with the generated header.
 *   its docs    `custom_pins_tables = <file.md>#<heading>`: the first table under that heading; its column of the
 *               part's pin names and its column of net names must agree with the schematic, row by row.
 * And the other way: a GPIO of the part with a net that no binding or table row names is a warning.
 *
 * The C reader is not a compiler: it reads object-like macros, `#include "…"`, and the conditions of `#if`, `#ifdef`,
 * `#ifndef`, `#elif`, `#else`; a value it cannot read is an error, never a pass.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { circuitTools } from './circuit-tools.mjs';
import { namedFile, onePath } from './paths.mjs';

const USAGE = 'commandagi pins <schematic> --part REF [--folder F] [--c FILE] [--rust FILE] | commandagi pins --ini <platformio.ini> --env ENV [--folder F] [--c FILE] [--rust FILE] | commandagi pins --hook | commandagi pins --install-hook [DIR]';
/** The PlatformIO pre-script of this installation (a checkout's, or the npm package's): `extra_scripts = pre:<it>`. */
export const PINS_HOOK = fileURLToPath(new URL('../../../scripts/hardware/firmware-pins.py', import.meta.url));
/** The shim a project commits (`commandagi pins --install-hook`): `extra_scripts = pre:cagi_pins.py` on every machine. */
const PINS_SHIM = 'cagi_pins.py';
const PINS_SHIM_TEXT = `# CommandAGI's firmware pin hook, by a name that is the same on every machine (commandagi pins --install-hook).
# PlatformIO runs it as a pre-script (extra_scripts = pre:${PINS_SHIM}); it runs the hook of the CommandAGI installed
# here (\`commandagi pins --hook\` prints its path; COMMANDAGI names the command when it is not on PATH).
Import("env")  # noqa: F821 (SCons)

import os
import shlex
import subprocess

command = shlex.split(os.environ.get("COMMANDAGI", "commandagi")) + ["pins", "--hook"]
try:
    hook = subprocess.check_output(command, text=True).strip()
except (OSError, subprocess.CalledProcessError) as e:
    raise SystemExit(f"pins: {' '.join(command)} failed ({e}): install @commandagi/host, or set COMMANDAGI to the command")
with open(hook) as f:
    exec(compile(f.read(), hook, "exec"), globals())
`;
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const print = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n');

// ── PlatformIO's configuration ───────────────────────────────────────────────────────────────────────────────────

/** The sections of a `platformio.ini` and the files its `extra_configs` name (the main file's values win). */
export function readIni(file) {
    const load = f => {
        const sections = new Map();
        let section = null, key = null;
        for (const raw of readFileSync(f, 'utf8').split(/\r?\n/)) {
            if (/^\s*[;#]/.test(raw)) continue;
            if (!raw.trim()) { key = null; continue; }
            const line = raw.replace(/\s;.*$/, '');
            const head = /^\[([^\]]+)\]\s*$/.exec(line);
            if (head) {
                section = head[1].trim();
                if (!sections.has(section)) sections.set(section, new Map());
                key = null;
            } else if (/^\s/.test(line) && key && section) {
                const s = sections.get(section);
                s.set(key, `${s.get(key)}\n${line.trim()}`.trim());
            } else {
                const kv = /^([^=]+?)\s*=\s*(.*)$/.exec(line);
                if (!kv || !section) continue;
                key = kv[1].trim();
                sections.get(section).set(key, kv[2].trim());
            }
        }
        return sections;
    };
    const main = load(file);
    const sections = new Map();
    const merge = from => { for (const [name, s] of from) sections.set(name, new Map([...(sections.get(name) ?? []), ...s])); };
    for (const f of (main.get('platformio')?.get('extra_configs') ?? '').split(/[\n,]/).map(s => s.trim()).filter(Boolean))
        merge(load(path.resolve(path.dirname(file), f)));
    merge(main);
    return { file, dir: path.dirname(file), sections };
}

/** An option of env `name` (its own, then each `extends`, then `[env]`), with `${section.key}` filled in. */
export function envOption(ini, name, key, seen = new Set()) {
    const raw = rawOption(ini, `env:${name}`, key, new Set());
    return raw === undefined ? undefined : interpolate(ini, name, raw, seen);
}
function rawOption(ini, section, key, seen) {
    if (seen.has(section)) return undefined;
    seen.add(section);
    const s = ini.sections.get(section);
    if (s?.has(key)) return s.get(key);
    for (const parent of (s?.get('extends') ?? '').split(',').map(x => x.trim()).filter(Boolean)) {
        const v = rawOption(ini, parent.startsWith('env:') ? parent : `env:${parent}`, key, seen);
        if (v !== undefined) return v;
    }
    return section.startsWith('env:') ? ini.sections.get('env')?.get(key) : undefined;
}
function interpolate(ini, env, text, seen) {
    return text.replace(/\$\{([^}.]+)\.([^}]+)\}/g, (all, section, key) => {
        const id = `${section}.${key}`;
        if (seen.has(id)) throw Error(`${ini.file}: \${${id}} refers to itself`);
        const next = new Set(seen).add(id);
        if (section === 'this') return envOption(ini, env, key, next) ?? '';
        if (section === 'env') return interpolate(ini, env, ini.sections.get('env')?.get(key) ?? '', next);
        if (section.startsWith('env:')) return envOption(ini, section.slice(4), key, next) ?? '';
        if (section === 'sysenv') return process.env[key] ?? '';
        const v = ini.sections.get(section)?.get(key);
        return v === undefined ? all : interpolate(ini, env, v, next);
    });
}

/** The `-D` macros of a build_flags value: NAME → its text ("1" when it has none). */
export function definesOf(flags) {
    const out = new Map();
    for (const raw of (flags ?? '').match(/'[^']*'|"[^"]*"|\S+/g) ?? []) {
        const t = raw.replace(/^'(.*)'$/, '$1');
        const m = /^-D\s*([A-Za-z_]\w*)(?:=(.*))?$/.exec(t);
        if (m) out.set(m[1], m[2] ?? '1');
    }
    return out;
}

/** The firmware targets of a `platformio.ini`: the envs that name a schematic (`custom_pins_schematic`). */
export function firmwareTargets(iniFile, only) {
    const ini = readIni(path.resolve(iniFile));
    const envs = [...ini.sections.keys()].filter(s => s.startsWith('env:')).map(s => s.slice(4)).filter(e => !only || e === only);
    if (only && !envs.length) throw Error(`${iniFile} has no [env:${only}]`);
    return envs.flatMap(env => {
        const schematic = envOption(ini, env, 'custom_pins_schematic');
        if (!schematic) return [];
        const part = envOption(ini, env, 'custom_pins_part');
        if (!part) throw Error(`${iniFile} [env:${env}] names a schematic and no part (custom_pins_part = U1)`);
        const srcDir = path.resolve(ini.dir, ini.sections.get('platformio')?.get('src_dir') ?? 'src');
        const includeDir = path.resolve(ini.dir, ini.sections.get('platformio')?.get('include_dir') ?? 'include');
        return [{
            env, ini: ini.file, schematic: path.resolve(ini.dir, schematic), part,
            tables: (envOption(ini, env, 'custom_pins_tables') ?? '').split('\n').map(s => s.trim()).filter(Boolean).map(t => {
                const [file, heading] = t.split('#');
                return { file: path.resolve(ini.dir, file.trim()), heading: (heading ?? '').trim() };
            }),
            defines: definesOf(envOption(ini, env, 'build_flags')),
            sources: [srcDir, includeDir].filter(d => existsSync(d)),
        }];
    });
}

// ── reading a firmware's own pins ────────────────────────────────────────────────────────────────────────────────

const SOURCE = /\.(?:h|hh|hpp|c|cc|cpp|ino)$/i;
function sourceFiles(dirs) {
    const out = [];
    const walk = d => {
        for (const e of readdirSync(d).sort()) {
            if (e.startsWith('.') || e === 'third_party') continue;
            const p = path.join(d, e);
            if (statSync(p).isDirectory()) walk(p);
            else if (SOURCE.test(e)) out.push(p);
        }
    };
    dirs.forEach(walk);
    return out;
}

/** A C file's text with its comments blanked (line numbers kept) and its continued lines joined. */
function codeText(text) {
    let out = '', i = 0, inStr = null;
    while (i < text.length) {
        const c = text[i], n = text[i + 1];
        if (inStr) {
            out += c;
            if (c === '\\') { out += n ?? ''; i += 2; continue; }
            if (c === inStr) inStr = null;
            i++;
        } else if (c === '"' || c === "'") { inStr = c; out += c; i++; }
        else if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; }
        else if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) { if (text[i] === '\n') out += '\n'; i++; } i += 2; }
        else { out += c; i++; }
    }
    return out.replace(/\\\n/g, ' \n');
}

/** The `const` and `constexpr` numbers and arrays the files declare, by their last name. */
function constantsOf(files) {
    const out = new Map();
    for (const f of files) {
        const text = codeText(readFileSync(f, 'utf8'));
        // Each declaration (`const uint8_t a = 1, b = 2;`), then each of its declarators that has a value.
        for (const statement of text.matchAll(/\b(?:const|constexpr)\b([^;(){}]*(?:\{[^}]*\}[^;(){}]*)*);/g))
            for (const m of statement[1].matchAll(/\b([A-Za-z_]\w*)\s*(\[\s*\w*\s*\])?\s*=\s*(\{[^}]*\}|[^,;]+)/g)) {
                const value = m[3].trim();
                out.set(m[1], m[2] ? value.replace(/[{}]/g, '').split(',').map(s => s.trim()) : value);
            }
    }
    return out;
}

/** An expression's integer value, or null. */
function valueOf(expr, defines, constants, depth = 0) {
    const e = String(expr).trim().replace(/^\((.*)\)$/, '$1').trim();
    if (depth > 20 || !e) return null;
    if (/^-?(?:0x[0-9a-f]+|\d+)[uUlL]*$/i.test(e)) return Number(e.replace(/[uUlL]+$/, ''));
    const gpio = /^(?:\(gpio_num_t\)\s*)?GPIO_NUM_(\d+|NC)$/.exec(e);
    if (gpio) return gpio[1] === 'NC' ? -1 : Number(gpio[1]);
    const item = /^(?:[A-Za-z_]\w*::)*([A-Za-z_]\w*)\s*\[\s*(\d+)\s*\]$/.exec(e);
    if (item) {
        const arr = constants.get(item[1]);
        return Array.isArray(arr) ? valueOf(arr[Number(item[2])] ?? '', defines, constants, depth + 1) : null;
    }
    const name = /^(?:[A-Za-z_]\w*::)*([A-Za-z_]\w*)$/.exec(e);
    if (name) {
        if (defines.has(e)) return valueOf(defines.get(e), defines, constants, depth + 1);
        const c = constants.get(name[1]);
        return typeof c === 'string' ? valueOf(c, defines, constants, depth + 1) : null;
    }
    return null;
}

/** A `#if` condition's truth, with the macros defined so far (an unknown name is 0, as the preprocessor says). */
function truth(cond, defines) {
    let s = cond.replace(/\bdefined\s*\(\s*(\w+)\s*\)|\bdefined\s+(\w+)/g, (_, a, b) => (defines.has(a ?? b) ? '1' : '0'));
    for (let i = 0; i < 20 && /[A-Za-z_]/.test(s); i++)
        s = s.replace(/\b[A-Za-z_]\w*\b/g, w => (defines.has(w) ? `(${defines.get(w) || '0'})` : '0'));
    s = s.replace(/\b(0x[0-9a-f]+|\d+)[uUlL]+\b/gi, '$1');
    if (!/^[\d\sxa-fA-F()!&|=<>+\-*/%~^?:.]*$/.test(s)) return false;
    try { return Boolean(Function(`"use strict"; return (${s.replace(/!(?!=)/g, '!+')});`)()); } catch { return false; }
}

/**
 * The `CAGI_PIN_IS(value, NET)` lines a build of these defines compiles, each with its value read: walk each source
 * file as the preprocessor would, following `#include "…"`.
 */
export function readBindings(target) {
    const files = sourceFiles(target.sources);
    const constants = constantsOf(files);
    const found = new Map();
    const walk = (file, defines, depth) => {
        if (depth > 16) return;
        const lines = codeText(readFileSync(file, 'utf8')).split('\n');
        const stack = [];
        const active = () => stack.every(s => s.on);
        lines.forEach((line, i) => {
            const d = /^\s*#\s*(\w+)\s*(.*)$/.exec(line);
            if (d) {
                const [, kw, rest] = d;
                const outer = () => stack.slice(0, -1).every(s => s.on);
                if (kw === 'if' || kw === 'ifdef' || kw === 'ifndef') {
                    const on = active() && (kw === 'if' ? truth(rest, defines) : kw === 'ifdef' ? defines.has(rest.trim()) : !defines.has(rest.trim()));
                    stack.push({ on, taken: on });
                } else if (kw === 'elif' && stack.length) {
                    const top = stack.at(-1);
                    top.on = !top.taken && outer() && truth(rest, defines);
                    top.taken ||= top.on;
                } else if (kw === 'else' && stack.length) {
                    const top = stack.at(-1);
                    top.on = !top.taken && outer();
                    top.taken = true;
                } else if (kw === 'endif') stack.pop();
                else if (active() && kw === 'define') {
                    const m = /^([A-Za-z_]\w*)(\()?\s*(.*)$/.exec(rest);
                    if (m && !m[2]) defines.set(m[1], m[3].trim());
                } else if (active() && kw === 'undef') defines.delete(rest.trim());
                else if (active() && kw === 'include') {
                    const inc = /^"([^"]+)"/.exec(rest.trim());
                    const at = inc && [path.dirname(file), ...target.sources].map(d => path.join(d, inc[1])).find(p => existsSync(p));
                    if (at) walk(at, defines, depth + 1);
                }
                return;
            }
            if (!active()) return;
            for (const m of line.matchAll(/\bCAGI_PIN_IS\s*\(\s*([^,()]+(?:\([^()]*\))?[^,()]*)\s*,\s*([A-Za-z_]\w*)\s*\)/g)) {
                const where = `${file}:${i + 1}`;
                if (!found.has(where)) found.set(where, { symbol: m[1].trim(), net: m[2], value: valueOf(m[1], defines, constants), where });
            }
        });
    };
    for (const f of files.filter(f => /CAGI_PIN_IS\s*\(/.test(readFileSync(f, 'utf8'))))
        walk(f, new Map([...target.defines, ['CAGI_PINS_HEADER', '"cagi_pins.h"']]), 0);
    return [...found.values()];
}

/** The first table under `heading` of a Markdown file, as rows of cells. */
export function tableUnder(file, heading) {
    const lines = readFileSync(file, 'utf8').split('\n');
    const at = lines.findIndex(l => { const m = /^#{1,6}\s+(.*?)\s*$/.exec(l); return m && m[1].toLowerCase() === heading.toLowerCase(); });
    if (at < 0) return null;
    const rows = [];
    for (let i = at + 1; i < lines.length && !/^#{1,6}\s/.test(lines[i]); i++) {
        const l = lines[i].trim();
        if (!l.startsWith('|')) { if (rows.length) break; continue; }
        const cells = l.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
        if (cells.every(c => /^:?-{3,}:?$/.test(c))) continue;
        rows.push({ cells, line: i + 1 });
    }
    return rows.length ? rows : null;
}

const clean = c => c.replace(/`|\*\*/g, '').trim();

// ── the check ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The part's pin map from the schematic (the `sch_pin_map` tool), and its header or module when `language` is given.
 * The schematic's files are read inside the folder `commandagi check` reads them in (`namedFile`: --folder, else the
 * current folder when it holds the schematic, else the schematic's own), so both read one file alike (microfab EDA-01).
 */
export async function schematicPins(schematic, part, language, folder) {
    const { base, rel } = namedFile(schematic, folder);
    const run = await circuitTools({ base, rel });
    const out = await run('sch_pin_map', { part, ...(language ? { language } : {}) });
    if (out.error) throw Error(`${schematic}: ${typeof out.error === 'string' ? out.error : JSON.stringify(out.error)}`);
    return out;
}
/** The envs of one file often share a schematic (EEG-Acquisition-001's twenty): one check reads each once. */
const pinMaps = folder => {
    const maps = new Map();
    return (schematic, part) => {
        const key = `${path.resolve(schematic)}\0${part}`;
        if (!maps.has(key)) maps.set(key, schematicPins(schematic, part, undefined, folder));
        return maps.get(key);
    };
};

/** One firmware target's pin tables against its schematic → { …, findings, errors, warnings }. */
export async function checkTarget(target, rel = p => p, pinMapOf = pinMaps()) {
    const map = await pinMapOf(target.schematic, target.part);
    const findings = [];
    const gpioOfNet = net => map.pins.filter(p => p.net === net && p.gpio !== null);
    const named = new Set();
    const bindings = readBindings(target).map(b => {
        const pins = gpioOfNet(b.net);
        named.add(b.net);
        const where = rel(b.where);
        if (!map.pins.some(p => p.net === b.net))
            findings.push({ rule: 'net_absent', severity: 'error', where, message: `${b.symbol} is bound to ${b.net}, and ${map.ref} has no pin on a net ${b.net}` });
        else if (b.value === null)
            findings.push({ rule: 'value_unread', severity: 'error', where, message: `the value of ${b.symbol} cannot be read for [env:${target.env}]` });
        else if (!pins.some(p => p.gpio === b.value))
            findings.push({ rule: 'pin_mismatch', severity: 'error', where, message: `${b.symbol} is GPIO ${b.value}; the schematic puts ${b.net} on ${pins.map(p => `${p.name} (GPIO ${p.gpio})`).join(', ') || 'a pin with no GPIO'} of ${map.ref}` });
        return { ...b, where, schematic: pins.map(p => p.gpio) };
    });
    const tables = target.tables.map(t => {
        const at = `${rel(t.file)}#${t.heading}`;
        const rows = existsSync(t.file) ? tableUnder(t.file, t.heading) : null;
        if (!rows) {
            findings.push({ rule: 'table_absent', severity: 'error', where: at, message: `no table under the heading "${t.heading}"` });
            return { table: at, rows: 0 };
        }
        const byName = new Map(map.pins.map(p => [p.name.toLowerCase(), p]));
        const nets = new Set(map.pins.map(p => p.net).filter(Boolean));
        const width = Math.max(...rows.map(r => r.cells.length));
        // A column headed "GPIO" names each pin by its GPIO number (a datasheet's pin map: `| 39 | 32 | LAMP_WARM_OFF |`);
        // a cell there that is no number (EN) is a pin name.
        const gpioCol = rows[0].cells.findIndex(c => clean(c).toLowerCase() === 'gpio');
        const byGpio = new Map(map.pins.filter(p => p.gpio !== null).map(p => [String(p.gpio), p]));
        const pinOf = (cell, c) => (c === gpioCol && /^\d+$/.test(cell) ? byGpio.get(cell) : byName.get(cell.toLowerCase()));
        const score = test => Array.from({ length: width }, (_, c) => rows.filter(r => test(clean(r.cells[c] ?? ''), c)).length);
        const pinScore = score((cell, c) => !!pinOf(cell, c)), netScore = score(c => nets.has(c));
        const pinCol = gpioCol >= 0 ? gpioCol : pinScore.indexOf(Math.max(...pinScore)), netCol = netScore.indexOf(Math.max(...netScore));
        if (!pinScore[pinCol] || !netScore[netCol]) {
            findings.push({ rule: 'table_unread', severity: 'error', where: at, message: `the table has no column of ${map.ref}'s pin names and nets` });
            return { table: at, rows: 0 };
        }
        let checked = 0;
        for (const r of rows.slice(1)) {
            const pinCell = clean(r.cells[pinCol] ?? ''), netCell = clean(r.cells[netCol] ?? '');
            const pin = pinOf(pinCell, pinCol);
            const where = `${rel(t.file)}:${r.line}`;
            if (!pin) { findings.push({ rule: 'table_pin_absent', severity: 'error', where, message: `the table names ${pinCell}, and ${map.ref} has no such pin` }); continue; }
            checked++;
            named.add(pin.net);
            if (pin.net !== netCell) findings.push({ rule: 'table_mismatch', severity: 'error', where, message: `the table puts ${netCell || 'no net'} on ${pin.name}; the schematic puts ${pin.net ?? 'no net'} there` });
        }
        return { table: at, rows: checked };
    });
    for (const p of map.pins)
        if (p.net && p.gpio !== null && !named.has(p.net))
            findings.push({ rule: 'pin_unnamed', severity: 'warning', where: rel(target.schematic), message: `${map.ref} ${p.name} (GPIO ${p.gpio}) is on ${p.net}, and no pin table of the firmware names it` });
    const errors = findings.filter(f => f.severity === 'error').length;
    return { env: target.env, schematic: rel(target.schematic), part: target.part, pins: map.pins.filter(p => p.net).length, bindings, tables, errors, warnings: findings.length - errors, findings };
}

/** `commandagi check <platformio.ini>`: every firmware target's pins → { report, problems }. */
export async function checkFirmware(iniFile, argv = []) {
    const cwd = process.cwd();
    const rel = p => path.relative(cwd, p).split(path.sep).join('/');
    const targets = firmwareTargets(iniFile, flag(argv, 'env'));
    if (!targets.length) throw Error(`${iniFile} has no env that names its schematic (custom_pins_schematic, custom_pins_part)`);
    const report = { file: rel(path.resolve(iniFile)), kind: 'firmware', targets: [] };
    const maps = pinMaps(flag(argv, 'folder'));
    for (const t of targets) report.targets.push(await checkTarget(t, rel, maps));
    return { report, problems: report.targets.reduce((n, t) => n + t.errors, 0) };
}

/** `commandagi pins …` */
export async function pinsCli(argv, write = print, say = line => process.stderr.write(line + '\n')) {
    if (argv.includes('--install-hook')) {
        // A shim with a stable name, committed beside platformio.ini: it asks `commandagi pins --hook` for the hook of
        // whatever CommandAGI is installed where the build runs, so no path of one machine is in the project (EDA-26).
        const at = argv[argv.indexOf('--install-hook') + 1];
        const dir = path.resolve(at && !at.startsWith('--') ? at : '.');
        const file = path.join(dir, PINS_SHIM);
        const was = existsSync(file) ? readFileSync(file, 'utf8') : null;
        if (was !== null && was !== PINS_SHIM_TEXT)
            throw Error(`${file} is there and is not CommandAGI's pin hook shim: move it, or name another folder`);
        mkdirSync(dir, { recursive: true });
        if (was === null) writeFileSync(file, PINS_SHIM_TEXT);
        say(`pins: ${file}; in platformio.ini: extra_scripts = pre:${path.relative(process.cwd(), file).split(path.sep).join('/') || PINS_SHIM}`);
        write({ hook: file });
        return file;
    }
    if (argv.includes('--hook')) {
        // The path alone, so `extra_scripts = pre:$(commandagi pins --hook)` can take it.
        if (!existsSync(PINS_HOOK))
            throw Error(`this installation has no firmware pin hook (${PINS_HOOK})`);
        process.stdout.write(`${PINS_HOOK}\n`);
        return PINS_HOOK;
    }
    const ini = flag(argv, 'ini');
    let schematic, part, check = null;
    if (ini) {
        const [target] = firmwareTargets(ini, flag(argv, 'env') ?? (() => { throw Error(USAGE); })());
        if (!target) throw Error(`${ini} [env:${flag(argv, 'env')}] names no schematic (custom_pins_schematic, custom_pins_part)`);
        ({ schematic, part } = target);
        check = await checkTarget(target, p => path.relative(process.cwd(), p).split(path.sep).join('/'), pinMaps(flag(argv, 'folder')));
        for (const f of check.findings) say(`pins ${f.severity}: ${f.where}: ${f.message}`);
        if (check.errors) {
            process.exitCode = 1;
            write(check);
            return check;
        }
    } else {
        schematic = onePath(argv, 'pins', { noun: 'schematic' });
        part = flag(argv, 'part');
        if (!schematic || !part) throw Error(USAGE);
    }
    const map = await schematicPins(schematic, part, undefined, flag(argv, 'folder'));
    for (const [language, file] of [['c', flag(argv, 'c')], ['rust', flag(argv, 'rust')]]) {
        if (!file) continue;
        const { text } = await schematicPins(schematic, part, language, flag(argv, 'folder'));
        mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
        const was = existsSync(file) ? readFileSync(file, 'utf8') : null;
        if (was !== text) writeFileSync(file, text);
        say(`pins: ${part} of ${path.relative(process.cwd(), schematic)} → ${file}`);
    }
    const out = { ...map, ...(check ? { check } : {}) };
    write(out);
    return out;
}

/**
 * Duet / RepRapFirmware 3.1+ (world/protocols/rrf.js), from the local host, in either of its two HTTP shapes:
 *
 * - standalone (`rr_*`, the board's own web server): a 401 means the board dropped our session (8 s idle timeout);
 *   the driver reconnects once and re-sends that request, which the board had not accepted.
 * - SBC (DuetSoftwareFramework on a Raspberry Pi, `machine/*`): one object-model read per poll. DSF answers G-code
 *   with its reply text. The driver checks uploads by size (DSF takes no checksum).
 *
 * `config.mode` is `standalone`, `sbc` or blank (auto: `rr_connect` first; a server that does not answer it like a
 * board, but answers `/machine/*`, is an SBC). The driver logs the mode and never assumes it silently.
 */
import { crc32Hex, rrfTime, rrfConnect, rrfState, rrfGcode, rrfGcodeAnswer, dsfConnect, dsfFilePath, dsfCodeAnswer } from '../../../domain/world/protocols/rrf.js';
import { programLines, motionProblems } from '../../../domain/world/protocols/gcode-lines.js';
import { baseUrl, httpClient, printJobSession, httpError } from './print-job.mjs';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(80);
const wait = ms => new Promise(r => setTimeout(r, ms));
/** The board's own `rr_*` web server. */
async function standalone(base, password, onLog) {
    let sessionKey = null;
    const raw = httpClient(base, { headers: () => sessionKey != null ? { 'X-Session-Key': String(sessionKey) } : {} });
    async function connect() {
        // The password is in this query string: the http client never logs queries.
        const r = await raw('GET', `/rr_connect?password=${encodeURIComponent(password)}&sessionKey=yes&time=${encodeURIComponent(rrfTime())}`);
        if (!r.ok && r.status !== 401 && r.status !== 403)
            throw Object.assign(Error(`rr_connect answered ${r.status}: not a standalone RepRapFirmware board`), { notBoard: true });
        const c = rrfConnect(r.json);
        if (!c.ok)
            throw Object.assign(Error(c.reason), { notBoard: r.json === null });
        sessionKey = c.sessionKey;
        return c;
    }
    async function request(method, path, init) {
        const first = await raw(method, path, init);
        if (first.status !== 401)
            return first;
        await connect();
        return raw(method, path, init);
    }
    const c = await connect();
    onLog(`connected: RepRapFirmware, standalone (API level ${c.apiLevel}${c.boardType ? ', ' + c.boardType : ''})`);
    const model = async (key) => {
        const r = await request('GET', `/rr_model?key=${encodeURIComponent(key)}`);
        if (!r.ok)
            throw Error(`rr_model ${key} answered ${r.status}`);
        return r.json?.result ?? null;
    };
    return {
        mode: 'standalone',
        async read(fileKnown) {
            const state = await model('state');
            if (!state)
                throw Error('rr_model state was empty');
            const job = await model('job').catch(() => null);
            const file = typeof job?.filePosition === 'number' ? fileKnown ?? await model('job.file').catch(() => null) : null;
            const move = await model('move').catch(() => null);
            const heat = state.machineMode === 'FFF' ? await model('heat').catch(() => null) : null;
            const tools = await model('tools').catch(() => null);
            const spindles = state.machineMode === 'CNC' ? await model('spindles').catch(() => null) : null;
            // Drain the one reply RRF buffers for this client: a G-code error arrives here, not on rr_gcode.
            const reply = await request('GET', '/rr_reply').catch(() => null);
            return { model: { state, job, file, move, heat, tools, spindles }, reply: reply?.ok ? reply.text.trim() : '' };
        },
        state: () => model('state'),
        async gcode(line) {
            const r = await request('GET', `/rr_gcode?gcode=${encodeURIComponent(line)}`);
            if (!r.ok)
                throw httpError(`${line}: HTTP ${r.status}`, r.status);
            const a = rrfGcodeAnswer(r.json);
            if (!a.ok)
                throw httpError(`${line}: ${a.text}`, r.status);
            return { text: `${line}: ${a.text}`, http: r.status };
        },
        async upload(file, program) {
            const path = `/gcodes/${file}`;
            const up = await request('POST', `/rr_upload?name=${encodeURIComponent(path)}&time=${encodeURIComponent(rrfTime())}&crc32=${crc32Hex(program)}`, { headers: { 'content-type': 'application/octet-stream' }, body: program, timeoutMs: 120000 });
            // err 1 covers a CRC mismatch: the bytes on the card are not the bytes sent, so the driver starts nothing.
            if (!up.ok || up.json?.err !== 0)
                throw httpError(`upload refused (${up.ok ? 'err ' + (up.json?.err ?? '?') : 'HTTP ' + up.status}); nothing started`, up.status);
            return { path, checked: 'crc32 checked' };
        },
        close: () => raw('GET', '/rr_disconnect').catch(() => { })
    };
}
/** DuetSoftwareFramework's web server on the SBC. */
async function sbc(base, password, onLog) {
    let sessionKey = null, modelPath = '/machine/model';
    const raw = httpClient(base, { headers: () => sessionKey ? { 'X-Session-Key': sessionKey } : {} });
    async function connect() {
        const r = await raw('GET', `/machine/connect?password=${encodeURIComponent(password)}`);
        const c = dsfConnect(r.status, r.json);
        if (!c.ok)
            throw Error(c.reason);
        sessionKey = c.sessionKey;
    }
    async function request(method, path, init) {
        const first = await raw(method, path, init);
        if (first.status !== 401 && first.status !== 403)
            return first;
        await connect();
        return raw(method, path, init);
    }
    await connect();
    let probe = await request('GET', modelPath);
    if (probe.status === 404) {
        modelPath = '/machine/status'; // DSF before 3.5
        probe = await request('GET', modelPath);
    }
    if (!probe.ok || !probe.json?.state)
        throw Error(`GET ${modelPath} answered ${probe.status}: not a DuetSoftwareFramework server`);
    const dsf = probe.json.sbc?.dsf?.version ?? probe.json.state?.dsfVersion;
    onLog(`connected: RepRapFirmware, SBC (DuetSoftwareFramework${dsf ? ' ' + dsf : ''}${probe.json.boards?.[0]?.firmwareVersion ? ', firmware ' + probe.json.boards[0].firmwareVersion : ''})`);
    const whole = async () => {
        const r = await request('GET', modelPath);
        if (!r.ok || !r.json?.state)
            throw Error(`GET ${modelPath} answered ${r.status}`);
        return r.json;
    };
    return {
        mode: 'sbc',
        async read() {
            const m = await whole();
            return { model: { state: m.state, job: m.job, file: m.job?.file ?? null, move: m.move, heat: m.heat, tools: m.tools, spindles: m.spindles }, reply: '' };
        },
        state: async () => (await whole()).state,
        async gcode(line, timeoutMs = 180000) {
            // The answer is the code's own reply, sent when the code has run (G28 holds it for the whole move).
            const r = await request('POST', '/machine/code', { headers: { 'content-type': 'text/plain' }, body: line, timeoutMs });
            const a = dsfCodeAnswer(r.status, r.text);
            if (!a.ok)
                throw httpError(`${line}: ${a.text}`, r.status);
            return { text: `${line}: ${a.text}`, http: r.status };
        },
        async upload(file, program) {
            const path = dsfFilePath(file), bytes = new TextEncoder().encode(program);
            const up = await request('PUT', `/machine/file/${encodeURIComponent(path)}`, { headers: { 'content-type': 'application/octet-stream' }, body: bytes, timeoutMs: 120000 });
            if (!up.ok)
                throw httpError(`upload refused (HTTP ${up.status}); nothing started`, up.status);
            // DSF takes no checksum: the stored size must be the size sent, or the driver starts nothing.
            const info = await request('GET', `/machine/fileinfo/${encodeURIComponent(path)}`);
            if (!info.ok || info.json?.size !== bytes.length)
                throw httpError(`upload not confirmed (stored ${info.json?.size ?? 'unknown'} bytes of ${bytes.length}); nothing started`, info.status);
            return { path, checked: 'size checked' };
        },
        close: () => raw('GET', '/machine/disconnect').catch(() => { })
    };
}
export async function open({ unit, config = {}, onRecord, onLog, onStatus }) {
    const password = String(config.password || 'reprap'); // RRF's factory default
    const laserMaxS = Number(config.laserMaxS) > 0 ? Number(config.laserMaxS) : 255;
    const want = String(config.mode ?? '').trim().toLowerCase();
    if (want && want !== 'standalone' && want !== 'sbc')
        throw Error('mode is standalone, sbc or blank (detect)');
    const base = baseUrl(config, 80);
    let board;
    if (want === 'sbc')
        board = await sbc(base, password, onLog);
    else {
        try {
            board = await standalone(base, password, onLog);
        }
        catch (e) {
            if (want === 'standalone' || !e.notBoard)
                throw e;
            onLog(`rr_connect: ${e.message}; trying DuetSoftwareFramework (SBC mode)`);
            board = await sbc(base, password, onLog);
        }
    }
    let mode = null, fileInfo = null, axes = '';
    const driver = {
        name: `RepRapFirmware (${board.mode})`,
        async poll() {
            const { model, reply } = await board.read(fileInfo);
            mode = ['FFF', 'CNC', 'Laser'].includes(model.state?.machineMode) ? model.state.machineMode : null;
            axes = (model.move?.axes ?? []).map(a => a.letter).filter(a => typeof a === 'string' && /^[A-Z]$/.test(a)).join('');
            // The file does not change while it runs, so standalone reads it once per job.
            fileInfo = typeof model.job?.filePosition === 'number' ? model.file ?? fileInfo : null;
            if (reply)
                onRecord({ src: 'device', kind: 'reply', text: reply.slice(0, 500) });
            return rrfState({ ...model, file: fileInfo, heat: mode === 'FFF' ? model.heat : null });
        },
        async start(program, file) {
            const { lines, problems } = programLines(program, { maxLine: Infinity });
            problems.push(...motionProblems(lines, { axes, dialect: 'RepRapFirmware' }));
            if (problems.length)
                throw Object.assign(Error(problems.join('\n')), { status: 422 });
            const { path, checked } = await board.upload(file, program);
            fileInfo = null;
            const g = await board.gcode(`M32 "${path}"`);
            return { text: `uploaded ${path} (${checked}); ${g.text}`, http: g.http };
        },
        supports(cmd) {
            if (['pause', 'resume', 'cancel'].includes(cmd.verb))
                return null;
            return rrfGcode(cmd, mode, { laserMaxS }).reason ?? null;
        },
        async verb(cmd) {
            if (cmd.verb === 'pause')
                return board.gcode('M25');
            if (cmd.verb === 'resume')
                return board.gcode('M24');
            if (cmd.verb === 'cancel') {
                // M0 runs cancel.g only from a paused print (stop.g otherwise). Pause, then wait for the board to say paused.
                await board.gcode('M25');
                let paused = false;
                for (const end = Date.now() + 8000; Date.now() < end;) {
                    const st = await board.state().catch(() => null);
                    if (st?.status === 'paused') {
                        paused = true;
                        break;
                    }
                    await wait(200);
                }
                if (!paused)
                    onLog('! the board did not report paused within 8 s; sending M0 anyway (stop.g will run, not cancel.g)');
                const m0 = await board.gcode('M0');
                return { text: `M25 then ${m0.text}${paused ? '' : ' (not paused first)'}`, http: m0.http };
            }
            return board.gcode(rrfGcode(cmd, mode, { laserMaxS }).gcode);
        },
        close: () => board.close()
    };
    return printJobSession({ driver, unit, pollMs: config.pollMs ?? 2000, onRecord, onLog, onStatus });
}

/** An eval owns its Pulse server, socket and null sink. No hardware-discovery module is loaded. */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function audioProblem(env = process.env) {
    for (const tool of ['pulseaudio', 'pactl', 'pacat', 'parec']) {
        try { execFileSync('which', [tool], { env, stdio: 'ignore' }); }
        catch { return `${tool} is not installed`; }
    }
    return null;
}
const stop = proc => new Promise(resolve => {
    if (proc.exitCode !== null || proc.signalCode) return resolve();
    proc.once('exit', resolve);
    proc.kill();
});

export async function startPrivateAudio(baseEnv = process.env, { channels = 1 } = {}) {
    const problem = audioProblem(baseEnv);
    if (problem) throw Error(problem);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cua-audio-'));
    const socket = path.join(dir, 'native');
    const env = { ...baseEnv, HOME: dir, XDG_RUNTIME_DIR: dir, PULSE_SERVER: `unix:${socket}`,
        PULSE_SINK: 'eval', PULSE_SOURCE: 'eval.monitor', PULSE_COOKIE: path.join(dir, 'cookie'), COMMANDAGI_EVAL_AUDIO: '1',
        DBUS_SESSION_BUS_ADDRESS: `unix:path=${dir}/no-session-bus`, DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${dir}/no-system-bus` };
    const config = path.join(dir, 'pulse.conf');
    await writeFile(config, `load-module module-native-protocol-unix socket=${socket} auth-anonymous=1\nload-module module-null-sink sink_name=eval rate=24000 channels=${channels}\nset-default-sink eval\nset-default-source eval.monitor\n`);
    const args = ['-n', `--file=${config}`, '--daemonize=no', '--use-pid-file=no', '--exit-idle-time=-1', '--log-target=stderr'];
    if (env.COMMANDAGI_PULSE_MODULES) args.push(`--dl-search-path=${env.COMMANDAGI_PULSE_MODULES}`);
    const proc = spawn('pulseaudio', args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    proc.stderr.on('data', data => { error = (error + data).slice(-2000); });
    const children = new Set();
    const close = async () => {
        await Promise.all([...children].map(stop));
        await stop(proc);
        await rm(dir, { recursive: true, force: true });
    };
    try {
        for (let n = 0; ; n++) {
            try {
                const sinks = JSON.parse(execFileSync('pactl', ['--format=json', 'list', 'sinks'], { env, timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }));
                if (sinks.length !== 1 || sinks[0].name !== 'eval' || sinks[0].driver !== 'module-null-sink.c') throw Error('private audio server exposed an unexpected sink');
                break;
            }
            catch (e) {
                if (e.message.includes('unexpected sink')) throw e;
                if (n >= 50 || proc.exitCode !== null) throw Error(`private Pulse server did not start: ${error}`);
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }
        const launch = (tool, args, stdin = 'ignore') => {
            const child = spawn(tool, args, { env, stdio: [stdin, 'pipe', 'ignore'] });
            children.add(child);
            child.once('exit', () => children.delete(child));
            return child;
        };
        return { env, close,
            record(file) {
                const child = launch('parec', ['--device=eval.monitor', '--raw', '--rate=24000', '--channels=1', '--format=s16le', '--latency-msec=20']);
                const stream = createWriteStream(file);
                child.stdout.pipe(stream);
                const ended = new Promise((resolve, reject) => { stream.once('finish', resolve); stream.once('error', reject); });
                return { close: async () => { await stop(child); await ended; } };
            },
            /** Live 10 ms blocks (s16le, `channels` interleaved) of what the sink plays → onBlock(buffer, arrivedAt). */
            listen(onBlock) {
                const child = launch('parec', ['--device=eval.monitor', '--raw', '--rate=24000', `--channels=${channels}`, '--format=s16le', '--latency-msec=10']);
                const size = 240 * 2 * channels;
                let pending = Buffer.alloc(0);
                child.stdout.on('data', data => {
                    pending = Buffer.concat([pending, data]);
                    while (pending.length >= size) { onBlock(pending.subarray(0, size), Date.now()); pending = pending.subarray(size); }
                });
                return { close: () => stop(child) };
            },
            play(pcm) {
                const child = launch('pacat', ['--device=eval', '--playback', '--raw', '--rate=24000', '--channels=1', '--format=s16le', '--latency-msec=20'], 'pipe');
                const ended = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(Error(`private playback exited ${code}`))); });
                child.stdin.on('error', () => {});
                child.stdin.end(pcm);
                return ended;
            },
        };
    }
    catch (e) { await close(); throw e; }
}

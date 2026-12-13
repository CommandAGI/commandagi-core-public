/** Read-only acquisition link. The hardware switch starts/stops capture; this driver never sends commands. */
import net from 'node:net';
import { decoder, sequenceCheck } from '../../../domain/world/protocols/eeg.js';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(9750);
export async function open({ channel = {}, config = {}, onRecord = () => {}, onStatus = () => {}, onLink = () => {} }) {
    const host = String(config.host ?? '').trim(), port = Number(config.port ?? 9750);
    if (!/^[A-Za-z0-9.\-:[\]]{1,253}$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535)
        throw Error('EEG address and port required');
    const timeout = Number(config.timeoutMs ?? 5000);
    if (!Number.isFinite(timeout) || timeout < 50 || timeout > 60000) throw Error('EEG timeout must be 50..60000 ms');
    const frames = decoder(), check = sequenceCheck();
    let socket, closed = false, lost = false, terminal = false, connected = false, state = 'connecting';
    const lose = reason => {
        if (closed || lost) return;
        lost = true; state = 'unknown';
        onRecord({ src: 'device', kind: 'state', state: 'unknown', reason });
        onStatus('link lost · state unknown', false); onLink('lost'); socket.destroy();
    };
    await new Promise((resolve, reject) => {
        socket = net.createConnection({ host, port });
        socket.setTimeout(timeout);
        socket.once('connect', () => {
            connected = true; state = 'waiting'; socket.setNoDelay(true); socket.setKeepAlive(true, 10000);
            onStatus('waiting for EEG capture', false); resolve();
        });
        socket.on('timeout', () => {
            if (!connected) { socket.destroy(); reject(Error('EEG connection timed out')); }
            else lose('no acquisition frames before timeout');
        });
        socket.on('error', error => {
            if (!connected) reject(Error(`EEG connection failed: ${error.code ?? 'network error'}`));
            else lose('network error');
        });
        socket.on('data', bytes => {
            if (closed || lost) return;
            try {
                for (const record of frames.push(bytes)) {
                    if ((channel.channels !== undefined && record.channels !== channel.channels) ||
                        (channel.pad !== undefined && record.pad !== channel.pad)) throw Error('headset configuration differs from its definition');
                    check(record); onRecord(record);
                    state = record.kind === 'samples' ? 'recording' : record.state;
                    if (record.kind === 'end' || record.state === 'fault') {
                        terminal = true; socket.setTimeout(0);
                    }
                }
                onStatus(state, state === 'recording');
                if (terminal) { frames.finish(); socket.end(); }
            } catch (error) { lose(error.message); }
        });
        socket.on('end', () => {
            try { frames.finish(); } catch (error) { lose(error.message); }
            if (!terminal) lose('recording interrupted without an end');
        });
        socket.on('close', () => { if (connected && !terminal) lose('connection closed'); });
    });
    return {
        get status() { return state; }, get busy() { return state === 'recording'; },
        close() { closed = true; socket.destroy(); },
        stop() { closed = true; socket.destroy(); },
    };
}

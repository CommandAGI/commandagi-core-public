#!/usr/bin/env node
/**
 * `commandagi replay` — JSON-first CLI for thread context replay packets
 * (`thread_context_replay`).
 *
 * Zero external dependencies: wraps `buildReplayPacket` and
 * `renderReplayMarkdown` (`core/packages/domain/world/thread-replay.js`).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildReplayPacket, renderReplayMarkdown } from '../../domain/world/thread-replay.js';

export const REPLAY_USAGE = `commandagi replay --from <sourceThreadId> --to <targetThreadId> --file <path|-> [--operator <name>] [--note <text>] [--json]
                                                 build a validated thread context replay packet and provenance markdown
                                                 from a JSON array of messages or { messages, operator?, note? } object
                                                 (exit 2 on invalid args, JSON, or replay validation error)`;

const BOOLEAN_FLAGS = new Set(['json', 'help']);
const VALUED_FLAGS = new Set(['from', 'to', 'file', 'operator', 'note']);

function usageError(message) {
    return Object.assign(new Error(message), { exitCode: 2 });
}

function defaultWrite(text) {
    process.stdout.write(text);
}

function defaultSetExitCode(code) {
    process.exitCode = code;
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseCliArgs(argv) {
    const positionals = [];
    const flags = {};
    let endOfFlags = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = String(argv[i]);
        if (endOfFlags || !arg.startsWith('-') || arg === '-') {
            positionals.push(arg);
            continue;
        }
        if (arg === '--') {
            endOfFlags = true;
            continue;
        }
        if (arg === '-h') {
            flags.help = true;
            continue;
        }
        if (!arg.startsWith('--'))
            throw usageError(`unknown option: ${arg}\n${REPLAY_USAGE}`);
        const eq = arg.indexOf('=');
        const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
        const inlineVal = eq >= 0 ? arg.slice(eq + 1) : undefined;
        if (BOOLEAN_FLAGS.has(name)) {
            flags[name] = inlineVal === undefined ? true : inlineVal !== 'false' && inlineVal !== '0';
            continue;
        }
        if (VALUED_FLAGS.has(name)) {
            if (inlineVal !== undefined)
                flags[name] = inlineVal;
            else if (i + 1 < argv.length)
                flags[name] = String(argv[++i]);
            else
                throw usageError(`option --${name} requires a value\n${REPLAY_USAGE}`);
            continue;
        }
        throw usageError(`unknown option: --${name}\n${REPLAY_USAGE}`);
    }
    return { positionals, flags };
}

async function readStreamText(stream) {
    const chunks = [];
    for await (const chunk of stream)
        chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    return chunks.join('');
}

function formatHumanError(out) {
    return `Failed to build replay (${out.code ?? 'error'}): ${out.error ?? 'unknown error'}\n`;
}

function emit(write, asJson, payload, formatHuman) {
    if (asJson)
        write(`${JSON.stringify(payload, null, 2)}\n`);
    else
        write(formatHuman(payload));
    return payload;
}

/**
 * `commandagi replay` CLI handler.
 *
 * Supports `--from <sourceThreadId> --to <targetThreadId> --file <path|-> [--operator <name>] [--note <text>] [--json]`
 * with deterministic dependency injection via `opts` (`write`, `setExitCode`, `stdin`, `now`).
 */
export async function replayCli(argv = [], opts = {}) {
    const {
        write = defaultWrite,
        setExitCode = defaultSetExitCode,
        stdin = process.stdin,
        now,
    } = opts;

    const { positionals, flags } = parseCliArgs(argv);
    const asJson = Boolean(flags.json);

    if (flags.help || positionals[0] === 'help') {
        const out = { ok: true, usage: REPLAY_USAGE };
        return emit(write, asJson, out, () => `${REPLAY_USAGE}\n`);
    }

    if (positionals.length > 0)
        throw usageError(`unexpected argument "${positionals[0]}"\n${REPLAY_USAGE}`);

    if (typeof flags.from !== 'string' || !flags.from.trim())
        throw usageError(`replay requires --from <sourceThreadId>\n${REPLAY_USAGE}`);

    if (typeof flags.to !== 'string' || !flags.to.trim())
        throw usageError(`replay requires --to <targetThreadId>\n${REPLAY_USAGE}`);

    if (typeof flags.file !== 'string' || !flags.file.trim())
        throw usageError(`replay requires --file <path|->\n${REPLAY_USAGE}`);

    const fail = (code, error) => {
        setExitCode(2);
        return emit(write, asJson, { ok: false, code, error }, formatHumanError);
    };

    const fileArg = flags.file.trim();
    let rawText;
    try {
        rawText = fileArg === '-'
            ? await readStreamText(stdin)
            : await readFile(path.resolve(fileArg), 'utf8');
    }
    catch (err) {
        return fail('read_error', err?.message ?? `failed to read "${fileArg}"`);
    }

    let parsed;
    try {
        parsed = JSON.parse(rawText);
    }
    catch (err) {
        return fail('invalid_json', `invalid JSON input: ${err?.message ?? String(err)}`);
    }

    let messages;
    let fileOperator;
    let fileNote;
    if (Array.isArray(parsed)) {
        messages = parsed;
    }
    else if (isPlainObject(parsed)) {
        messages = parsed.messages;
        fileOperator = parsed.operator;
        fileNote = parsed.note;
    }
    else {
        return fail('invalid_replay_input', 'replay input JSON must be an array of messages or an object with a "messages" array');
    }

    const operator = flags.operator !== undefined ? flags.operator : fileOperator;
    const note = flags.note !== undefined ? flags.note : fileNote;

    let packet;
    let markdown;
    try {
        packet = buildReplayPacket({
            sourceThreadId: flags.from,
            targetThreadId: flags.to,
            messages,
            ...(operator !== undefined ? { operator } : {}),
            ...(note !== undefined ? { note } : {}),
            ...(now !== undefined ? { now } : {}),
        });
        markdown = renderReplayMarkdown(packet);
    }
    catch (err) {
        return fail(err?.code ?? 'invalid_replay_input', err?.message ?? String(err));
    }

    const out = { ok: true, packet, markdown };
    return emit(write, asJson, out, payload => `${payload.markdown}\n`);
}

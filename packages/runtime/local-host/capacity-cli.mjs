#!/usr/bin/env node
/**
 * `commandagi capacity` — JSON-first CLI for perishable-first capacity planning
 * and 4-tier hierarchical org dispatch.
 *
 * Zero external dependencies: wraps `planFourTierDispatch` (`workloads.js`) and
 * `selectCapacityPool` (`agent-routing.js`).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { selectCapacityPool } from '../../domain/world/agent-routing.js';
import { planFourTierDispatch } from '../../domain/world/workloads.js';

export const CAPACITY_USAGE = `commandagi capacity plan --file <path|-> [--remaining-grant-usd <n>] [--json]
                                                 plan capacity assignment from JSON ({ pools, org?, task?, remainingGrantUsd?, reserveMarginalForCritical? });
                                                 runs 4-tier dispatch when org is present, else single-task pool selection (exit 2 on invalid input/org)`;

const BOOLEAN_FLAGS = new Set(['json', 'help']);
const VALUED_FLAGS = new Set(['file', 'remaining-grant-usd']);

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
            throw usageError(`unknown option: ${arg}\n${CAPACITY_USAGE}`);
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
                throw usageError(`option --${name} requires a value\n${CAPACITY_USAGE}`);
            continue;
        }
        throw usageError(`unknown option: --${name}\n${CAPACITY_USAGE}`);
    }
    return { positionals, flags };
}

function parseNonNegativeNumber(raw, label) {
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw) || raw < 0)
            throw usageError(`${label} must be a finite number >= 0 (got ${JSON.stringify(raw)})`);
        return raw;
    }
    const trimmed = String(raw ?? '').trim();
    if (!trimmed)
        throw usageError(`${label} must be a finite number >= 0`);
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0)
        throw usageError(`${label} must be a finite number >= 0 (got ${JSON.stringify(raw)})`);
    return n;
}

async function readStreamText(stream) {
    const chunks = [];
    for await (const chunk of stream)
        chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    return chunks.join('');
}

function fmtUsd(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return 'n/a';
    return value === 0 ? '$0.00' : `$${value.toFixed(value < 0.01 ? 4 : 2)}`;
}

function fmtNum(value, digits = 2) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return 'n/a';
    return value.toFixed(digits);
}

function formatTable(headers, rows) {
    const widths = headers.map((h, i) =>
        Math.max(h.length, ...rows.map(row => String(row[i] ?? '').length)),
    );
    const render = cols => cols.map((col, i) => String(col ?? '').padEnd(widths[i])).join('  ').trimEnd();
    return [render(headers), render(widths.map(w => '-'.repeat(w))), ...rows.map(render)];
}

function formatHumanError(out) {
    const lines = [`Failed to plan capacity (${out.code ?? 'error'}): ${out.error ?? 'unknown error'}`];
    if (Array.isArray(out.errors) && out.errors.length > 0) {
        for (const err of out.errors) {
            const loc = err.path ? ` (${err.path})` : '';
            lines.push(`  - [${err.code ?? 'error'}]${loc}: ${err.message}`);
        }
    }
    return lines.join('\n') + '\n';
}

function formatHumanFourTier(out) {
    const s = out.summary;
    const lines = [
        `Capacity plan (four_tier): ${s.total} assignments (${s.perishableAssignedCount} perishable, ${s.marginalAssignedCount} marginal, ${s.unassignedCount} unassigned)`,
    ];
    if (out.initialGrantUsd !== null) {
        lines.push(
            `Grant: ${fmtUsd(out.marginalSpendUsd)} spent / ${fmtUsd(out.initialGrantUsd)} initial (${fmtUsd(out.remainingGrantUsd)} remaining)`,
        );
    }
    else {
        lines.push(`Grant: uncapped (${fmtUsd(out.marginalSpendUsd)} marginal spend)`);
    }
    if (out.assignments.length > 0) {
        lines.push('');
        const rows = out.assignments.map(a => [
            `T${a.tier}`,
            a.role,
            a.id,
            a.poolId ?? '-',
            a.capacityClass ?? '-',
            fmtUsd(a.estimatedCostUsd),
            a.reason,
        ]);
        lines.push(...formatTable(['TIER', 'ROLE', 'ID', 'POOL', 'CLASS', 'EST_USD', 'REASON'], rows));
    }
    if (Array.isArray(out.warnings) && out.warnings.length > 0) {
        lines.push('');
        lines.push(`Warnings (${out.warnings.length}):`);
        for (const w of out.warnings)
            lines.push(`  - [${w.code}] ${w.message}`);
    }
    return lines.join('\n') + '\n';
}

function formatHumanSingleTask(out) {
    const lines = [];
    if (out.selected) {
        lines.push(`Capacity plan (single_task): selected=${out.selected.id} [${out.capacityClass}] reason=${out.reason}`);
    }
    else {
        lines.push(`Capacity plan (single_task): none selected reason=${out.reason}`);
    }
    if (out.remainingGrantUsd !== null)
        lines.push(`Grant cap: ${fmtUsd(out.remainingGrantUsd)}`);
    if (Array.isArray(out.candidates) && out.candidates.length > 0) {
        lines.push('');
        const rows = out.candidates.map(c => [
            c.id,
            c.capacityClass,
            c.eligible ? 'yes' : 'no',
            fmtNum(c.score),
            fmtNum(c.capabilityPerDollar),
            fmtNum(c.urgency),
            fmtUsd(c.estimatedCostUsd),
            c.ineligibleReason ?? (c.meetsMinCapability ? 'ok' : 'below_min_capability'),
        ]);
        lines.push(...formatTable(['POOL', 'CLASS', 'ELIGIBLE', 'SCORE', 'CAP/$', 'URGENCY', 'EST_USD', 'NOTE'], rows));
    }
    return lines.join('\n') + '\n';
}

function emit(write, asJson, payload, formatHuman) {
    if (asJson)
        write(`${JSON.stringify(payload, null, 2)}\n`);
    else
        write(formatHuman(payload));
    return payload;
}

/**
 * `commandagi capacity` CLI handler.
 *
 * Supports `plan --file <path|-> [--remaining-grant-usd <n>] [--json]` with
 * deterministic dependency injection via `opts` (`write`, `setExitCode`, `stdin`, `nowMs`).
 */
export async function capacityCli(argv = [], opts = {}) {
    const {
        write = defaultWrite,
        setExitCode = defaultSetExitCode,
        stdin = process.stdin,
        nowMs,
    } = opts;

    const { positionals, flags } = parseCliArgs(argv);
    const asJson = Boolean(flags.json);
    const sub = positionals[0];

    if (flags.help || !sub || sub === 'help') {
        const out = { ok: true, usage: CAPACITY_USAGE };
        return emit(write, asJson, out, () => `${CAPACITY_USAGE}\n`);
    }

    if (sub !== 'plan')
        throw usageError(`unknown capacity command "${sub}" (expected: plan)\n${CAPACITY_USAGE}`);

    if (positionals.length > 1)
        throw usageError(`unexpected argument "${positionals[1]}"\n${CAPACITY_USAGE}`);

    if (typeof flags.file !== 'string' || !flags.file.trim())
        throw usageError(`capacity plan requires --file <path|->\n${CAPACITY_USAGE}`);

    const cliGrantUsd = flags['remaining-grant-usd'] !== undefined
        ? parseNonNegativeNumber(flags['remaining-grant-usd'], 'option --remaining-grant-usd')
        : undefined;

    const fail = (code, error, extra = {}) => {
        setExitCode(2);
        return emit(write, asJson, { ok: false, code, error, ...extra }, formatHumanError);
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

    let input;
    try {
        input = JSON.parse(rawText);
    }
    catch (err) {
        return fail('invalid_json', `invalid JSON input: ${err?.message ?? String(err)}`);
    }

    if (!isPlainObject(input))
        return fail('invalid_input', 'capacity input JSON must be an object');

    if (input.pools !== undefined && !Array.isArray(input.pools))
        return fail('invalid_pools', 'input field "pools" must be an array');

    const pools = input.pools ?? [];

    let remainingGrantUsd = cliGrantUsd;
    if (remainingGrantUsd === undefined && input.remainingGrantUsd !== undefined && input.remainingGrantUsd !== null) {
        try {
            remainingGrantUsd = parseNonNegativeNumber(input.remainingGrantUsd, 'input field "remainingGrantUsd"');
        }
        catch (err) {
            return fail('invalid_grant', err.message);
        }
    }

    if (input.reserveMarginalForCritical !== undefined && typeof input.reserveMarginalForCritical !== 'boolean')
        return fail('invalid_input', 'input field "reserveMarginalForCritical" must be a boolean');

    const commonOpts = {
        ...(nowMs !== undefined ? { nowMs } : {}),
        ...(remainingGrantUsd !== undefined ? { remainingGrantUsd } : {}),
    };

    if (input.org !== undefined && input.org !== null) {
        const dispatchOpts = {
            ...commonOpts,
            ...(input.reserveMarginalForCritical !== undefined
                ? { reserveMarginalForCritical: input.reserveMarginalForCritical }
                : {}),
        };
        try {
            const plan = planFourTierDispatch(input.org, pools, dispatchOpts);
            const out = {
                ok: true,
                mode: 'four_tier',
                ...plan,
            };
            return emit(write, asJson, out, formatHumanFourTier);
        }
        catch (err) {
            return fail(
                err?.code ?? 'invalid_org',
                err?.message ?? String(err),
                {
                    mode: 'four_tier',
                    ...(Array.isArray(err?.errors) ? { errors: err.errors } : {}),
                },
            );
        }
    }

    if (input.task !== undefined && input.task !== null && !isPlainObject(input.task))
        return fail('invalid_task', 'input field "task" must be an object', { mode: 'single_task' });

    const result = selectCapacityPool(pools, input.task ?? {}, commonOpts);
    const out = {
        ok: true,
        mode: 'single_task',
        selected: result.selected,
        reason: result.reason,
        capacityClass: result.capacityClass,
        candidates: result.candidates,
        remainingGrantUsd: remainingGrantUsd !== undefined ? remainingGrantUsd : null,
    };
    return emit(write, asJson, out, formatHumanSingleTask);
}

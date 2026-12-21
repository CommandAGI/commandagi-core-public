/**
 * Autonomous business pulse evaluator and CLI (zero external dependencies).
 *
 * Reads optional Drive state (`objectives.json`, `objectives.events.jsonl`,
 * `allowances.csv`, `usage.jsonl`), lists validated profiles and playbooks, and
 * evaluates the unified governance pulse via `evaluateBusinessPulse` (plus
 * optional per-thread cost-driver attribution via `attributeThreadCostDrivers`).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { attributeThreadCostDrivers, evaluateBusinessPulse } from '../../domain/world/business-runtime.js';
import { listPlaybooks } from './playbooks.mjs';
import { listProfiles } from './profiles.mjs';

export const PULSE_USAGE = 'commandagi pulse [--dir <driveDir>] [--json]';

const BOOLEAN_FLAGS = new Set(['json', 'help']);
const VALUED_FLAGS = new Set(['dir']);

function usageError(message, code = 'usage_error') {
    return Object.assign(new Error(message), { exitCode: 2, code });
}

function defaultWrite(value) {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function defaultSetExitCode(code) {
    process.exitCode = code;
}

async function readOptionalFile(filePath) {
    try {
        return await readFile(filePath, 'utf8');
    }
    catch (err) {
        if (err && err.code === 'ENOENT')
            return null;
        throw err;
    }
}

async function readFirstOptional(paths) {
    for (const filePath of paths) {
        const text = await readOptionalFile(filePath);
        if (text !== null)
            return { path: filePath, text };
    }
    return null;
}

function parseJsonlEvents(text, filePath) {
    const events = [];
    const lines = String(text ?? '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line)
            continue;
        let parsed;
        try {
            parsed = JSON.parse(line);
        }
        catch (err) {
            throw new Error(`${filePath}: line ${i + 1} is not valid JSON: ${err?.message ?? String(err)}`);
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
            throw new Error(`${filePath}: line ${i + 1} must be a JSON object`);
        events.push(parsed);
    }
    return events;
}

function parseCsvRows(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    const input = String(text ?? '').replace(/^\uFEFF/, '');

    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (inQuotes) {
            if (ch === '"') {
                if (input[i + 1] === '"') {
                    field += '"';
                    i++;
                }
                else {
                    inQuotes = false;
                }
            }
            else {
                field += ch;
            }
            continue;
        }
        if (ch === '"') {
            inQuotes = true;
        }
        else if (ch === ',') {
            row.push(field);
            field = '';
        }
        else if (ch === '\r') {
            if (input[i + 1] === '\n')
                i++;
            row.push(field);
            field = '';
            if (row.some(cell => cell.trim() !== ''))
                rows.push(row);
            row = [];
        }
        else if (ch === '\n') {
            row.push(field);
            field = '';
            if (row.some(cell => cell.trim() !== ''))
                rows.push(row);
            row = [];
        }
        else {
            field += ch;
        }
    }

    if (field.length > 0 || row.length > 0) {
        row.push(field);
        if (row.some(cell => cell.trim() !== ''))
            rows.push(row);
    }

    if (rows.length === 0)
        return [];

    const headers = rows[0].map(h => h.trim());
    return rows.slice(1).map(cells => {
        const obj = {};
        for (let i = 0; i < headers.length; i++) {
            const key = headers[i];
            if (key)
                obj[key] = (cells[i] ?? '').trim();
        }
        return obj;
    });
}

function parseAllowancesCsv(text) {
    const rawRows = parseCsvRows(text);
    const allowances = [];
    for (const row of rawRows) {
        const id = (row.allowance || row.id || '').trim();
        if (!id)
            continue;
        const rawAmount = row.usd_per_month ?? row.usdPerMonth ?? '';
        const usdPerMonth = Number(rawAmount);
        if (!Number.isFinite(usdPerMonth) || usdPerMonth <= 0)
            continue;
        const rawState = (row.state ?? 'active').trim().toLowerCase() || 'active';
        if (rawState !== 'active' && rawState !== 'paused')
            continue;
        const entry = {
            id,
            usdPerMonth,
            state: rawState,
            owner: (row.owner || row.thread || '').trim() || null,
            label: (row.label || row.thread || '').trim() || null,
        };
        const rawSpent = row.spent_usd ?? row.spentUsd;
        if (rawSpent !== undefined && rawSpent !== '') {
            const spentUsd = Number(rawSpent);
            if (Number.isFinite(spentUsd) && spentUsd >= 0)
                entry.spentUsd = spentUsd;
        }
        allowances.push(entry);
    }
    return allowances;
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
            throw usageError(`unknown option: ${arg}\n${PULSE_USAGE}`);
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
                throw usageError(`option --${name} requires a value\n${PULSE_USAGE}`);
            continue;
        }
        throw usageError(`unknown option: --${name}\n${PULSE_USAGE}`);
    }
    return { positionals, flags };
}

/**
 * Evaluate the autonomous business pulse for a Drive directory.
 *
 * Reads optional `objectives.json` (and `objectives.events.jsonl` if present),
 * optional `allowances.csv` (parsing active/paused rows with `usd_per_month`),
 * `listProfiles(driveDir)`, and `listPlaybooks(driveDir)`.
 */
export async function evaluateDrivePulse(driveDir, {
    turns = null,
    threads = [],
    spendByAllowance = {},
    agentEconomics = [],
    now = Date.now(),
    thresholds = {},
    costDriverOptions = {},
} = {}) {
    if (typeof driveDir !== 'string' || !driveDir.trim())
        throw new Error('driveDir must be a non-empty string');
    const resolvedDir = path.resolve(driveDir);

    const [objectivesFile, eventsFile, allowancesText, usageFile, profilesRes, playbooksRes] = await Promise.all([
        readFirstOptional([
            path.join(resolvedDir, 'objectives.json'),
            path.join(resolvedDir, 'objectives', 'objectives.json'),
        ]),
        readFirstOptional([
            path.join(resolvedDir, 'objectives.events.jsonl'),
            path.join(resolvedDir, 'objectives', 'objectives.events.jsonl'),
        ]),
        readOptionalFile(path.join(resolvedDir, 'allowances.csv')),
        readFirstOptional([
            path.join(resolvedDir, 'usage.jsonl'),
            path.join(resolvedDir, 'usage', 'usage.jsonl'),
            path.join(resolvedDir, 'turns.jsonl'),
        ]),
        listProfiles(resolvedDir),
        listPlaybooks(resolvedDir),
    ]);

    let objectivesDoc = null;
    if (objectivesFile !== null) {
        try {
            objectivesDoc = JSON.parse(objectivesFile.text);
        }
        catch (err) {
            throw new Error(`${objectivesFile.path} is not valid JSON: ${err?.message ?? String(err)}`);
        }
    }

    const objectiveEvents = eventsFile !== null
        ? parseJsonlEvents(eventsFile.text, eventsFile.path)
        : [];
    const parsedAllowances = allowancesText !== null
        ? parseAllowancesCsv(allowancesText)
        : [];
    const activeAllowances = parsedAllowances.filter(row => row.state !== 'paused');
    const hasTurnsOverride = Array.isArray(turns);
    const usageTurns = hasTurnsOverride
        ? turns
        : (usageFile !== null ? parseJsonlEvents(usageFile.text, usageFile.path) : null);
    const costDrivers = usageTurns !== null
        ? attributeThreadCostDrivers(usageTurns, costDriverOptions)
        : undefined;

    const pulse = evaluateBusinessPulse({
        objectivesDoc,
        objectiveEvents,
        threads,
        allowances: activeAllowances,
        spendByAllowance,
        agentEconomics,
        now,
        thresholds,
    });

    const profileIds = profilesRes.profiles.map(p => p.id);
    const playbookNames = playbooksRes.playbooks.map(p => p.name);

    return {
        ok: true,
        driveDir: resolvedDir,
        sourcesFound: {
            allowances: allowancesText !== null,
            objectives: objectivesFile !== null,
            objectiveEvents: eventsFile !== null,
            usage: usageFile !== null,
            profiles: profileIds.length,
            playbooks: playbookNames.length,
        },
        pulse,
        ...(costDrivers !== undefined ? { costDrivers } : {}),
        profiles: { count: profileIds.length, ids: profileIds },
        playbooks: { count: playbookNames.length, names: playbookNames },
    };
}

/**
 * `commandagi pulse [--dir <driveDir>] [--json]` CLI handler.
 */
export async function pulseCli(argv = [], opts = {}) {
    const {
        driveDir: defaultDriveDir = process.cwd(),
        write = defaultWrite,
        setExitCode = defaultSetExitCode,
        turns,
        threads,
        spendByAllowance,
        agentEconomics,
        now,
        thresholds,
        costDriverOptions,
    } = opts;

    const { positionals, flags } = parseCliArgs(argv);
    if (flags.help || positionals[0] === 'help') {
        const out = { ok: true, usage: PULSE_USAGE };
        write(out);
        return out;
    }
    if (positionals.length > 0)
        throw usageError(`unexpected argument "${positionals[0]}"\n${PULSE_USAGE}`);

    const driveDir = path.resolve(flags.dir ?? defaultDriveDir);
    const out = await evaluateDrivePulse(driveDir, {
        ...(turns !== undefined ? { turns } : {}),
        ...(threads !== undefined ? { threads } : {}),
        ...(spendByAllowance !== undefined ? { spendByAllowance } : {}),
        ...(agentEconomics !== undefined ? { agentEconomics } : {}),
        ...(now !== undefined ? { now } : {}),
        ...(thresholds !== undefined ? { thresholds } : {}),
        ...(costDriverOptions !== undefined ? { costDriverOptions } : {}),
    });
    write(out);
    if (!out.ok)
        setExitCode(1);
    return out;
}

/**
 * `commandagi spice <circuit> [--kind dc|ac|transient] [--start Hz] [--stop Hz] [--points N] [--duration s] [--step s]
 * [--folder F]`: the circuit analysis of a schematic or a board in code, on this computer with no editor open and no
 * network (docs/eda-simulation.md § the command line).
 *
 * It is the MCP tool `sch_analyze` (the sheet's Analysis operation, packages/applets/eda/src/operations.ts): the same
 * declaration, the same solver, the same arguments (each a flag of the tool's name), the same answer as JSON on
 * standard output. It reads the file and writes nothing (the tool is read-only). The exit code is 1 when the analysis
 * is refused or fails, else 0.
 */
import path from 'node:path';
import { sandboxModule, hostRunner, folderReader } from './code.mjs';
import { namedFile, onePath } from './paths.mjs';

const TOOL = 'sch_analyze';
const CIRCUIT = /\.(sch|pcb)\.(?:[jt]sx|py|rs)$/i;
export const SPICE_USAGE = 'commandagi spice <circuit: .sch.tsx | .pcb.tsx …> [--kind dc|ac|transient] [--start Hz] [--stop Hz] [--points N] [--duration s] [--step s] [--folder F]';

/** The tool's arguments from the command line: each property of its schema is a flag; numbers are read as numbers. */
export function spiceArgs(argv, schema) {
    const args = {};
    for (let i = 0; i < argv.length; i++) {
        const m = /^--(.+)$/.exec(argv[i]);
        if (!m || m[1] === 'folder') {
            if (m)
                i++;
            continue;
        }
        const prop = schema.properties?.[m[1]];
        if (!prop || m[1] === 'path')
            throw Error(`--${m[1]} is not an argument of ${TOOL} (${Object.keys(schema.properties ?? {}).filter(k => k !== 'path').map(k => `--${k}`).join(', ')})`);
        const raw = argv[++i];
        if (raw === undefined)
            throw Error(`--${m[1]} needs a value`);
        if (prop.type === 'number' || prop.type === 'integer') {
            const n = Number(raw);
            if (!Number.isFinite(n))
                throw Error(`--${m[1]} is a number, not ${raw}`);
            args[m[1]] = n;
        }
        else
            args[m[1]] = raw;
    }
    return args;
}

/** Run the analysis once → its answer (also written). Throws what keeps it from running. */
export async function spice(argv, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n')) {
    const named = onePath(argv, 'spice');
    if (!named)
        throw Error(SPICE_USAGE);
    const { base, rel } = namedFile(named, argv.includes('--folder') ? argv[argv.indexOf('--folder') + 1] : undefined);
    if (!CIRCUIT.test(rel))
        throw Error(`${named} is not a circuit in code: a schematic (.sch.tsx, .sch.py, .sch.rs) or a board (.pcb.*)`);
    let tools;
    try {
        tools = await sandboxModule('operation-tools.js');
    }
    catch (e) {
        throw Error(`the operation tools are not built here (pnpm workbench:bundle): ${e.message}`);
    }
    const tool = tools.TOOLS.find(t => t.name === TOOL);
    if (!tool)
        throw Error(`the operation tools bundle has no ${TOOL} (pnpm workbench:bundle)`);
    const args = spiceArgs(argv.filter(a => a !== named), tool.inputSchema);
    const dir = path.join(base, ...rel.split('/').slice(0, -1));
    tools.useHost(hostRunner(folderReader(base, dir), dir));
    const io = { read: folderReader(base, dir, { bytes: true }), siblings: async () => [], list: async () => [], files: async () => [] };
    const bytes = await folderReader(base, base, { bytes: true })(rel);
    if (!bytes)
        throw Error(`${rel} does not exist`);
    const out = await tool.run({ name: rel.split('/').pop(), bytes }, { path: rel, ...args }, io);
    const answer = out.error ? { file: rel, error: out.result?.error ?? out.result } : { file: rel, ...out.result };
    write(answer);
    process.exitCode = out.error ? 1 : 0;
    return answer;
}

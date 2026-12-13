/**
 * KICAD AS THE ORACLE ON DEMAND (docs/eda-authoring.md § KiCad's own check): `commandagi kicad check <circuit>` and the
 * MCP tool `kicad_check`. The circuit in code is exported to KiCad (the eda app's export: `sch_kicad_oracle`), KiCad's
 * own `kicad-cli pcb drc --schematic-parity` (a board) or `kicad-cli sch erc` (a schematic) runs on it (./kicad.mjs:
 * which KiCad, the version pin, a throwaway folder), and each violation comes back with the part, net or copper of the
 * code it is about and that element's file and line.
 *
 * KiCad's rules are not ours, so a second program agrees with what we fabricate, or says where it does not. Without a
 * usable kicad-cli (8 or later) the check is refused by name, never passed.
 */
import path from 'node:path';
import { circuitTools } from './circuit-tools.mjs';
import { createKicad } from './kicad.mjs';
import { namedFile } from './paths.mjs';

const CIRCUIT = /\.(sch|pcb)\.(?:[jt]sx|py|rs)$/i;
const USAGE = 'commandagi kicad check <board.pcb.tsx | schematic.sch.tsx> [--folder F] [--json]';

/**
 * KiCad's check of the circuit `rel` in the folder `base` (`abs`: its path here, whose folder holds the footprint
 * libraries the parts name) → the report: { file, engine: 'kicad', kicad, check, count, errors, warnings, unmapped,
 * findings }. Throws when KiCad is missing, too old or pinned elsewhere, naming kicad-cli.
 */
export async function kicadCheck({ base, rel, abs }, { kicad = createKicad() } = {}) {
    if (!CIRCUIT.test(rel))
        throw Error(`${rel} is not a circuit in code (.sch.tsx, .pcb.tsx, .py, .rs): ${USAGE}`);
    const k = await kicad.describe();
    if (!k.available)
        throw Object.assign(Error(`KiCad's own check needs kicad-cli: ${k.reason}`), { status: 503 });
    const run = await circuitTools({ base, rel });
    const project = await run('sch_kicad_oracle', {});
    if (project.error)
        throw Error(`${rel}: ${project.error}`);
    // The footprint libraries stay beside the circuit: the table names them where they are.
    const dir = path.dirname(abs);
    const files = project.files.map(f => f.name === 'fp-lib-table' ? { ...f, content: f.content.replace(/\(uri "\$\{KIPRJMOD\}\/([^"]*)"\)/g, (_m, l) => `(uri ${JSON.stringify(path.join(dir, l).split(path.sep).join('/'))})`) } : f);
    const { report, version } = await kicad.check({ check: project.check, target: project.target, files });
    const mapped = await run('sch_kicad_oracle', { report });
    if (mapped.error)
        throw Error(`${rel}: ${mapped.error}`);
    return { file: rel, ...mapped, kicad: mapped.kicad ?? version };
}

/** One line a person reads per finding: where in the code, what KiCad says, and what it is about. */
export function kicadFindingLines(report) {
    return report.findings.map(f => {
        const where = f.elements.length ? f.elements.map(e => `${e.file ?? report.file}:${e.line}`).join(', ') : '(no code element)';
        const about = f.items.map(i => i.ref ?? (i.net ? `[${i.net}]` : i.description)).filter(Boolean);
        return `${where}  ${f.severity} ${f.rule}: ${f.message}${about.length ? ` (${[...new Set(about)].join(', ')})` : ''}`;
    });
}

/**
 * `commandagi kicad check <circuit> [--folder F]`: the report as JSON on standard output, a line per finding and a
 * verdict on standard error; exit 1 while KiCad reports an error.
 */
export async function kicadCheckCli(argv, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), say = line => process.stderr.write(line + '\n')) {
    const fi = argv.indexOf('--folder');
    const named = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--folder');
    if (named.length !== 1)
        throw Error(named.length ? `kicad check takes one circuit: ${named.length} are named (${named.join(', ')}); run it once for each` : USAGE);
    const file = namedFile(named[0], fi >= 0 ? argv[fi + 1] : undefined);
    const report = await kicadCheck(file);
    write(report);
    for (const line of kicadFindingLines(report))
        say(line);
    say(`${report.file}: KiCad ${report.kicad} ${report.check === 'drc' ? 'DRC with schematic parity' : 'ERC'}: ${report.errors} error(s), ${report.warnings} warning(s)${report.unmapped ? `, ${report.unmapped} item(s) with no code element` : ''}`);
    if (report.errors)
        process.exitCode = 1;
    return report;
}

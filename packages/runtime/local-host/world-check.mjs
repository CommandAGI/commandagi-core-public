/**
 * `commandagi check <world.tsx>` (./check-cli.mjs): a world held to the definitions its units name, offline. The
 * world must read (`validateWorld`); each unit's definition must be there and read (`readDevice`), a 3D document it
 * names as its model must be there (`modelFindings`), and a channel the unit tunes must be one its definition declares
 * (`channelsOf`). Links between units are interfaces in code (`links/*.interface.tsx` beside an imported world), each
 * checked as an interface (docs/formats.md § requirements, budgets and interfaces).
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { validateWorld } from '../../domain/world/worlds.js';
import { readDevice } from '../../domain/world/models.js';
import { channelsOf } from '../../domain/world/streams.js';
import { isAddress } from '../../domain/world/addresses.js';
import { addressPath } from './address-files.mjs';
import { readOntologyFile } from './ontology.mjs';
import { modelFindings } from './check-cli.mjs';

/** One run of a world's check → { report, problems }. */
export async function checkWorldFile({ rel, abs }) {
    const world = validateWorld(await readOntologyFile(abs));
    const problems = [], definitions = new Map();
    const error = (field, message) => problems.push({ severity: 'error', field, message });
    const fileOf = ref => isAddress(ref) ? addressPath(ref) : path.resolve(path.dirname(abs), ref);
    for (const unit of world.units) {
        const at = fileOf(unit.device);
        if (!at || !existsSync(at)) {
            error('device', `unit ${unit.uid}: its definition ${unit.device} is not ${at ? 'there' : 'an address this computer has a copy of'}`);
            continue;
        }
        if (!definitions.has(at)) {
            try {
                const def = readDevice(await readOntologyFile(at), unit.device);
                definitions.set(at, { def, problems: modelFindings(def, at) });
            }
            catch (e) {
                definitions.set(at, { error: e.message });
            }
        }
        const d = definitions.get(at);
        if (d.error) {
            error('device', `unit ${unit.uid}: its definition ${unit.device} does not read: ${d.error}`);
            continue;
        }
        for (const p of d.problems)
            error('device', `unit ${unit.uid}: its definition ${unit.device}: ${p.message}`);
        try {
            channelsOf(d.def, unit);
        }
        catch (e) {
            error('channels', e.message);
        }
    }
    if (world.model !== undefined && !isAddress(world.model) && !existsSync(path.resolve(path.dirname(abs), world.model)))
        error('model', `model ${world.model} is not there`);
    return { report: { file: rel, kind: 'world', name: world.name, units: world.units.length, definitions: definitions.size, errors: problems.length, warnings: 0, problems }, problems: problems.length };
}

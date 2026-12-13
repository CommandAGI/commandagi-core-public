/**
 * Engineering materials tables: `materials/<name>.csv` (docs/formats.md § engineering data).
 *
 * A row is a material grade: its id (what a part's `engineering.material` names: "6061-T6"), its density and, when
 * known, its modulus, strengths and Poisson's ratio, and where the numbers were read. The shipped table is
 * `cloud://home/user-commandagi/global/materials/engineering.csv`. A folder adds its own beside its documents; the tables are found
 * along the search path (./catalogs.js), nearest first, and the nearest row with an id is the one a mass uses.
 * The answer names that row's source, so nobody has to guess which table spoke.
 *
 * Pure: text in, rows out. The 3D engine holds the same reader in TypeScript
 * (packages/domain/3d-core/engineering.ts `parseMaterialsCsv`); the columns are the same.
 */
const NUMBERS = ['densityGCm3', 'youngsModulusGPa', 'yieldStrengthMPa', 'tensileStrengthMPa', 'poissonsRatio', 'friction', 'restitution', 'arealDensityGM2', 'shearNM', 'bendingNM', 'hardening'];
/** A table's columns, by header: the field each one is. */
export const MATERIAL_COLUMNS = Object.freeze({
    id: 'id', name: 'name', family: 'family', designation_en: 'designationEn', designation_uns: 'designationUns',
    density_g_cm3: 'densityGCm3', youngs_modulus_gpa: 'youngsModulusGPa', yield_strength_mpa: 'yieldStrengthMPa',
    tensile_strength_mpa: 'tensileStrengthMPa', poissons_ratio: 'poissonsRatio', source: 'source', source_url: 'sourceUrl',
    way: 'way', read_by: 'readBy', observed_at: 'observedAt',
    // What a simulation's body of the grade takes, when a source states it: its sliding friction coefficient and its
    // coefficient of restitution (docs/engineering.md § a material is a grade).
    friction: 'friction', restitution: 'restitution',
    // A fabric's: areal density, tension along u and v (a number or "strain:N/m …" pairs), shear, bending.
    areal_density_g_m2: 'arealDensityGM2', tension_u_n_m: 'tensionUNm', tension_v_n_m: 'tensionVNm', shear_n_m: 'shearNM', bending_n_m: 'bendingNM',
    // A rod's: its layers ("GRADE:d_mm …"), its ribbon ("GRADE:w_mm:h_mm") and its hardening.
    layers: 'layers', ribbon: 'ribbon', hardening: 'hardening'
});
/** One CSV line as its cells (RFC 4180 quoting; a row holds no line break). */
export function csvCells(line) {
    const out = [];
    let cell = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quoted) {
            if (c === '"' && line[i + 1] === '"') {
                cell += '"';
                i++;
            }
            else if (c === '"')
                quoted = false;
            else
                cell += c;
        }
        else if (c === '"')
            quoted = true;
        else if (c === ',') {
            out.push(cell);
            cell = '';
        }
        else
            cell += c;
    }
    out.push(cell);
    return out;
}
/**
 * The rows of a materials table. Refused by name: a table with no id, density or source column; a row with no id, a
 * density that is not a number above 0, or no source (a mass computed from it could not be checked).
 */
export function parseMaterials(text, where = 'materials.csv') {
    const lines = String(text).split(/\r?\n/).filter(l => l.trim() && !l.startsWith('#'));
    if (!lines.length)
        return [];
    const header = csvCells(lines[0]).map(h => h.trim());
    for (const need of ['id', 'density_g_cm3', 'source'])
        if (!header.includes(need))
            throw Error(`${where}: no ${need} column`);
    return lines.slice(1).map((line, n) => {
        const cells = csvCells(line), row = {}, at = `${where} row ${n + 2}`;
        header.forEach((h, i) => {
            const key = MATERIAL_COLUMNS[h], v = (cells[i] ?? '').trim();
            if (key && v !== '')
                row[key] = NUMBERS.includes(key) ? Number(v) : v;
        });
        if (typeof row.id !== 'string')
            throw Error(`${at}: no id`);
        if (!(row.densityGCm3 > 0))
            throw Error(`${at} (${row.id}): density_g_cm3 is a number greater than 0`);
        for (const k of NUMBERS)
            if (row[k] !== undefined && !Number.isFinite(row[k]))
                throw Error(`${at} (${row.id}): ${k} is a number`);
        // An isotropic solid's ν lies in [0, 0.5): 0.5 is incompressible, and a solver's stiffness is singular there.
        if (row.poissonsRatio !== undefined && !(row.poissonsRatio >= 0 && row.poissonsRatio < 0.5))
            throw Error(`${at} (${row.id}): poissons_ratio is a number from 0 to below 0.5, not ${row.poissonsRatio}`);
        if (row.friction !== undefined && !(row.friction >= 0))
            throw Error(`${at} (${row.id}): friction is a coefficient of 0 or more, not ${row.friction}`);
        if (row.restitution !== undefined && !(row.restitution >= 0 && row.restitution <= 1))
            throw Error(`${at} (${row.id}): restitution is a coefficient from 0 to 1, not ${row.restitution}`);
        if (typeof row.source !== 'string')
            throw Error(`${at} (${row.id}): no source; a material row names where its numbers were read`);
        return row;
    });
}
/**
 * The rows of every table along a search path, nearest first: `tables` is [{ address, text }] in the path's order
 * (./catalogs.js `searchPath`, `catalogIn(folder, 'materials', …)`). Each row says the table it came from (`table`).
 */
export function materialsAlong(tables) {
    return tables.flatMap(t => parseMaterials(t.text, t.address).map(row => ({ ...row, table: t.address })));
}
/** A grade's id as rows are matched by it: case, spaces and underscores do not count ("oak white" is OAK-WHITE). */
const gradeKey = id => String(id).trim().toLowerCase().replace(/[\s_]+/g, '-');
/** The row of `rows` (nearest first) that an id names, or null. */
export function materialById(id, rows) {
    const want = gradeKey(id);
    return rows.find(r => typeof r.id === 'string' && gradeKey(r.id) === want) ?? null;
}
/**
 * A declared scene body's grade (`grade: "OAK-EUROPEAN"`): its density, friction and restitution from the materials
 * tables, where the body states none of its own (a stated `mass` stands for the density; a fixed or kinematic body has
 * no mass). `find(id)` is the row an id names along the search path, or null. A grade no table has is refused by name:
 * a declared body is the author's, and a guess would be believed. The 3D compiler (3d-design/src/sim/compile.ts) and
 * the simulation editor (appkit/workbench/editors/sim.js) both apply it.
 */
export function withGrade(body, find) {
    if (typeof body.grade !== 'string')
        return body;
    const row = find(body.grade);
    if (!row)
        throw Error(`the declared scene's body ${String(body.id)}: no materials table has the grade ${body.grade}`);
    const massive = body.type !== 'fixed' && body.type !== 'kinematic' && body.mass === undefined && body.density === undefined;
    return {
        ...body,
        ...(massive ? { density: row.densityGCm3 * 1000 } : {}),
        ...(body.friction === undefined && row.friction !== undefined ? { friction: row.friction } : {}),
        ...(body.restitution === undefined && row.restitution !== undefined ? { restitution: row.restitution } : {}),
    };
}

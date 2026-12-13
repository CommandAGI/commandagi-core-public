/**
 * OpenPnP job files from a generated board (eda.js): the board with its placements, a job that lays the boards out,
 * the parts and packages those placements name, and disabled, untaught strip feeders for them. This module writes
 * OpenPnP 2.6's own serialization (Simple XML: three-space indentation, attributes in its order, no trailing newline).
 * A test loads the files through OpenPnP's own classes (tests/workbench/openpnp.test.mjs, a headless Java harness): the
 * job, board, parts, packages and feeders read back as written here, and OpenPnP writes the board and job back byte
 * for byte.
 *
 * What this is not. Nothing here says that a machine can build the boards. Every board in the job is disabled. The
 * feeders are disabled and untaught (no tape location, no reference hole). Part heights are 0.0, which OpenPnP reads as
 * unknown. No nozzle tip is named. The component part numbers are not selected. The job's board locations are nominal
 * positions in a pallet frame, not the machine's. `blocked` names each thing the commissioned route still owes
 * (docs/commissioning.md), and the manifest carries it. Placement coordinates are the board's own: Y up from its lower-left
 * corner (the auxiliary origin the board file declares), rotation counterclockwise in degrees, as in the position file.
 */
import { footprintGeometry } from './eda.js';
import { escapeXml } from './xml.js';

const rnd = v => Math.round(v * 1e6) / 1e6;
/** A number as Java's Double.toString writes it in these files: 16 → "16.0", 0.9125 → "0.9125". */
const jd = n => Number.isInteger(n) ? n.toFixed(1) : String(rnd(n));
const q = s => escapeXml(String(s));
const mm = (x, y, z = 0, rotation = 0) => `units="Millimeters" x="${jd(x)}" y="${jd(y)}" z="${jd(z)}" rotation="${jd(rotation)}"`;
const safe = s => String(s).replace(/[^A-Za-z0-9._+-]+/g, '-').replace(/^-+|-+$/g, '');
/** OpenPnP's package id for a KiCad footprint: R_0805_2012Metric → R0805, LED_0805_2012Metric → LED0805. */
export const packageId = library => safe(library.split(':')[1].replace(/_\d{4}Metric$/, '').replace(/_/g, ''));
export const partId = (library, value) => `${packageId(library)}-${safe(value)}`;
/** What the machine, the parts and the process still owe before this route builds a board (docs/commissioning.md). */
export const BLOCKED = Object.freeze([
    'the pick and place machine is not commissioned: no homing, offsets, nozzle, camera or feeder was taught or run for this job',
    'the component part numbers are not selected, so part heights, tape types and pitches are unknown',
    'the strip feeders are disabled and untaught: no tape location or reference hole is set',
    'the job\'s board locations are nominal positions in a pallet frame, not the machine\'s; every board is disabled until it is located',
    'solder paste application, reflow and inspection are separate routes and none is qualified'
]);
export function openpnpJob(design, { name = design.name } = {}) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(name))
        throw Error('the job name is letters, digits, dots, dashes and underscores (64 at most)');
    const heightMm = design.heightMm, place = design.components.map(c => ({ ...c, part: partId(c.library, design.footprints.find(f => f.ref === c.ref).value), package: packageId(c.library) }));
    const parts = [...new Map(place.map(c => [c.part, { id: c.part, package: c.package, library: c.library, refs: [] }])).values()];
    for (const c of place)
        parts.find(p => p.id === c.part).refs.push(c.ref);
    const board = `<openpnp-board version="1.1" name="${q(name)}">\n   <dimensions ${mm(design.widthMm, heightMm)}/>\n   <placements>\n${place.map(c => `      <placement version="1.4" side="Top" id="${q(c.ref)}" part-id="${q(c.part)}" type="Placement" enabled="true" rank="0">\n         <location ${mm(rnd(c.x), rnd(heightMm - c.y), 0, c.rotation)}/>\n         <error-handling>Default</error-handling>\n      </placement>`).join('\n')}\n   </placements>\n   <fiducials/>\n   <solder-paste-pads/>\n</openpnp-board>`;
    const boards = Math.min(design.quantity, 1000), columns = Math.min(boards, 5), pitchX = design.widthMm + 10, pitchY = heightMm + 10;
    const locations = Array.from({ length: boards }, (_, i) => `         <object class="org.openpnp.model.BoardLocation" side="Top" id="Brd${i + 1}" file-name="${q(name)}.board.xml" check-fiducials="false" locally-enabled="false">\n            <location ${mm(i % columns * pitchX, Math.floor(i / columns) * pitchY)}/>\n         </object>`);
    const job = `<openpnp-job version="2.0">\n   <root-panel version="2.0">\n      <dimensions ${mm(0, 0)}/>\n      <placements/>\n      <children>\n${locations.join('\n')}\n      </children>\n      <pseudo-placement-ids/>\n   </root-panel>\n   <placed-status-map class="java.util.HashMap"/>\n   <enabled-state-map class="java.util.HashMap"/>\n   <check-fiducials-state-map class="java.util.HashMap"/>\n   <error-handling-state-map class="java.util.HashMap"/>\n   <error-handling>Alert</error-handling>\n</openpnp-job>`;
    const partsXml = `<openpnp-parts>\n${parts.map(p => `   <part id="${q(p.id)}" height-units="Millimeters" height="0.0" through-board-depth-units="Millimeters" through-board-depth="0.0" package-id="${q(p.package)}" speed="1.0" pick-retry-count="0"/>`).join('\n')}\n</openpnp-parts>`;
    const packages = [...new Map(parts.map(p => [p.package, p.library])).entries()].map(([id, library]) => {
        const g = footprintGeometry(library);
        return `   <package version="1.1" id="${q(id)}" pick-vacuum-level="0.0" place-blow-off-level="0.0">\n      <footprint units="Millimeters" body-width="${jd(g.body?.width ?? 0)}" body-height="${jd(g.body?.height ?? 0)}" outer-dimension="0.0" inner-dimension="0.0" pad-count="0" pad-pitch="0.0" pad-across="0.0" pad-roundness="0.0">\n${g.pads.map(p => `         <pad name="${q(p.n)}" x="${jd(p.x)}" y="${jd(p.y)}" width="${jd(p.w)}" height="${jd(p.h)}" rotation="0.0" mark="false" roundness="${jd(rnd(p.rratio * 200))}"/>`).join('\n')}\n      </footprint>\n      <compatible-nozzle-tip-ids class="java.util.ArrayList"/>\n   </package>`;
    });
    const packagesXml = `<openpnp-packages>\n${packages.join('\n')}\n</openpnp-packages>`;
    // A strip feeder per part: EIA-481 8 mm tape at 4 mm pitch, disabled, its tape and reference hole untaught (all zeros).
    const feeders = `<feeders>\n${parts.map(p => `   <feeder class="org.openpnp.machine.reference.feeder.ReferenceStripFeeder" version="1.1" id="FDR-${q(p.id)}" name="${q(p.id)} strip" enabled="false" part-id="${q(p.id)}" feed-retry-count="3" pick-retry-count="0" priority="Normal" feed-options="Normal" tape-type="WhitePaper" standard-eia-481="true" vision-enabled="true" feed-count="0" max-feed-count="0">\n      <location ${mm(0, 0)}/>\n      <reference-hole-location ${mm(0, 0)}/>\n      <last-hole-location ${mm(0, 0)}/>\n      <part-pitch value="4.0" units="Millimeters"/>\n      <tape-width value="8.0" units="Millimeters"/>\n      <extrapolation-distance value="0.0" units="Millimeters"/>\n      <parallax-diameter value="0.0" units="Millimeters"/>\n      <parallax-angle>0.0</parallax-angle>\n   </feeder>`).join('\n')}\n</feeders>`;
    const manifest = {
        tool: 'OpenPnP 2.6 file formats', job: name, boards, placements: place.map(c => ({ ref: c.ref, part: c.part, x: rnd(c.x), y: rnd(heightMm - c.y), rotation: c.rotation, side: 'Top' })),
        parts: parts.map(p => ({ id: p.id, package: p.package, refs: p.refs, perBoard: p.refs.length, forJob: p.refs.length * boards })),
        readiness: 'blocked', blocked: BLOCKED,
        notice: 'Files for OpenPnP to open. parts.xml, packages.xml and feeders.xml are to be merged into an OpenPnP configuration (never copied over one); feeders.xml holds the <feeder> elements for machine.xml. Nothing here has run on a machine.'
    };
    const files = { [`${name}.board.xml`]: board, [`${name}.job.xml`]: job, 'parts.xml': partsXml, 'packages.xml': packagesXml, 'feeders.xml': feeders, 'manifest.json': JSON.stringify(manifest, null, 2) };
    return { files, parts, blocked: BLOCKED };
}

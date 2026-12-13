/**
 * A running plant's OPC UA address space (docs/factories.md § 3, docs/formats.md § factories): pure. The server
 * (`packages/runtime/opcua-client/plant-server.mjs`) builds its nodes from `plantNodes`, and a host's `opcua-tcp`
 * channel reads them from `plantChannel`, so the plant is read as a real controller is.
 *
 * Under the namespace `urn:commandagi:plant:<system>`: one object per machine under `Machines` (OPC 40001-1, OPC UA for
 * Machinery: its `MachineryItemState` and `MachineryOperationMode`, by the spec's words), each with the plant's own
 * eight-state `State` and its code, its counters and its last cycle; `Permit` writable; and the methods `EStop` (safing:
 * it only makes the machine safer) and `Reset`. `Locations/<id>.Count` and `Plant.*` give the stock and the totals.
 */
import { OPS_STATES, machinesOf } from '../sim-ops.js';

export const plantNamespace = system => `urn:commandagi:plant:${system}`;
/** A channel key for a thing's variable: a name (a letter, then letters, digits or _), as a channel's keys are. */
export const plantKey = (id, name) => { const k = `${id.replace(/[^A-Za-z0-9_]/g, '_')}_${name}`; return /^[A-Za-z]/.test(k) ? k : `x${k}`; };
/** OPC 40001-1 MachineryItemState of a machine in a plant state. */
export function machineryItemState(state) {
    if (state === 'active')
        return 'Executing';
    if (state === 'faulted' || state === 'maintenance' || state === 'e-stopped')
        return 'OutOfService';
    if (state === null || state === undefined)
        return 'NotAvailable';
    return 'NotExecuting';
}
/** OPC 40001-1 MachineryOperationMode: Maintenance while maintained, Setup while setting up, else Processing. */
export function machineryOperationMode(state, reason) {
    if (state === 'maintenance')
        return 'Maintenance';
    if (state === 'active' && reason === 'setup')
        return 'Setup';
    return 'Processing';
}
/**
 * Every variable of the plant's address space: { key, path, nodeId (`s=` form, in the plant's namespace), dataType,
 * write?, read(view) }. `view` is the kernel's `view()` with `done` and `cycle_s` per machine.
 */
export function plantNodes(spec) {
    const out = [], ns = plantNamespace(spec.id), node = path => `nsu=${ns};s=${path}`;
    for (const st of spec.stations)
        for (const id of machinesOf(st)) {
            const m = v => v.machines.find(x => x.id === id), base = `Machines/${id}`;
            out.push({ key: plantKey(id, 'State'), machine: id, path: `${base}.State`, nodeId: node(`${base}.State`), dataType: 'String', read: v => m(v).state });
            out.push({ key: plantKey(id, 'StateCode'), machine: id, path: `${base}.StateCode`, nodeId: node(`${base}.StateCode`), dataType: 'Int32', read: v => OPS_STATES.indexOf(m(v).state) });
            out.push({ key: plantKey(id, 'MachineryItemState'), machine: id, path: `${base}.MachineryItemState`, nodeId: node(`${base}.MachineryItemState`), dataType: 'String', read: v => machineryItemState(m(v).state) });
            out.push({ key: plantKey(id, 'MachineryOperationMode'), machine: id, path: `${base}.MachineryOperationMode`, nodeId: node(`${base}.MachineryOperationMode`), dataType: 'String', read: v => machineryOperationMode(m(v).state, m(v).reason) });
            out.push({ key: plantKey(id, 'Good'), machine: id, path: `${base}.Good`, nodeId: node(`${base}.Good`), dataType: 'UInt32', read: v => m(v).done });
            out.push({ key: plantKey(id, 'Permit'), machine: id, path: `${base}.Permit`, nodeId: node(`${base}.Permit`), dataType: 'Boolean', write: true, read: v => m(v).signals.permit === 1 });
        }
    for (const l of spec.locations)
        out.push({ key: plantKey(`loc_${l.id}`, 'Count'), path: `Locations/${l.id}.Count`, nodeId: node(`Locations/${l.id}.Count`), dataType: 'UInt32', read: v => v.locations[l.id].length });
    out.push({ key: 'Plant_WIP', path: 'Plant.WIP', nodeId: node('Plant.WIP'), dataType: 'UInt32', read: v => v.entities.filter(e => e.op !== -1 || e.loc.startsWith('@')).length });
    out.push({ key: 'Plant_Time', path: 'Plant.Time', nodeId: node('Plant.Time'), dataType: 'Double', read: v => v.t });
    return out;
}
/** Every method: { key, machine, verb, object (the machine's object), method, safing }. */
export function plantMethods(spec) {
    const ns = plantNamespace(spec.id);
    return spec.stations.flatMap(st => machinesOf(st).flatMap(id => [
        { key: plantKey(id, 'EStop'), machine: id, name: 'EStop', object: `nsu=${ns};s=Machines/${id}`, method: `nsu=${ns};s=Machines/${id}.EStop`, safing: true },
        { key: plantKey(id, 'Reset'), machine: id, name: 'Reset', object: `nsu=${ns};s=Machines/${id}`, method: `nsu=${ns};s=Machines/${id}.Reset`, safing: false }
    ]));
}
/** The plant's command for a method call or a write, as the run records it with the caller's principal. */
export function plantCommand(spec, { method, write, value }, by) {
    if (method) {
        const m = plantMethods(spec).find(x => x.key === method);
        if (!m)
            throw Error(`no method ${method}`);
        return { verb: 'ops_estop', system: spec.id, machine: m.machine, on: m.name === 'EStop', by };
    }
    const n = plantNodes(spec).find(x => x.key === write);
    if (!n?.write)
        throw Error(`${write} is not writable`);
    return { verb: 'ops_signal', system: spec.id, machine: n.machine, set: { permit: value ? 1 : 0 }, by };
}
/**
 * The `opcua-tcp` channel a unit declares to read this plant (docs/devices.md § OPC UA): every variable as a node, and
 * each machine's methods, EStop declared safing.
 */
export function plantChannel(spec, { id = 'plant', publishingMs = 100 } = {}) {
    return { id, format: 'opc-ua', transport: 'opc-tcp', medium: 'records', dir: 'duplex', publishingMs,
        nodes: plantNodes(spec).map(n => ({ key: n.key, node: n.nodeId, ...(n.write ? { write: true } : {}) })),
        methods: plantMethods(spec).map(m => ({ key: m.key, object: m.object, method: m.method, ...(m.safing ? { safing: true } : {}) })) };
}

/**
 * A running plant as an OPC UA server (docs/factories.md § 3): node-opcua's OPCUAServer with the plant's address space
 * (`protocols/opcua-plant.js`), so a client, a SCADA screen or a host's own `opcua-tcp` driver reads a simulation as it
 * reads a real controller. No live equipment is needed, and nothing here moves a machine: a method call or a write is
 * handed to `onCommand` as the plant's command with the caller's principal, which records it in the run before the
 * plant has it (the command is refused if `onCommand` throws).
 */
import path from 'node:path';
import { OPCUAServer, OPCUACertificateManager, StatusCodes, Variant, DataType } from 'node-opcua';
import { plantNodes, plantMethods, plantNamespace, plantCommand } from '../../domain/world/protocols/opcua-plant.js';

/**
 * `plant`: { spec, view() } (an operations kernel, or a session's mirror of one). `onCommand(cmd)`: records and applies
 * a command, or throws to refuse it. `port` 0 picks a free one; `pkiDir` holds the server's certificates.
 * Returns { endpoint, update(), close() }: `update()` reads the plant's view once and sets each value that changed.
 */
export async function startPlantServer({ plant, onCommand, port = 0, pkiDir, users = null }) {
    if (!pkiDir)
        throw Error('the server keeps its certificate in pkiDir');
    const spec = plant.spec;
    const serverCertificateManager = new OPCUACertificateManager({ automaticallyAcceptUnknownCertificate: true, rootFolder: path.join(pkiDir, 'server') });
    const userCertificateManager = new OPCUACertificateManager({ automaticallyAcceptUnknownCertificate: false, rootFolder: path.join(pkiDir, 'user') });
    await serverCertificateManager.initialize();
    await userCertificateManager.initialize();
    const server = new OPCUAServer({
        port: port || await freePort(), serverCertificateManager, userCertificateManager,
        buildInfo: { productName: `CommandAGI plant ${spec.id}`, productUri: plantNamespace(spec.id), manufacturerName: 'CommandAGI', softwareVersion: '1.0.0' },
        allowAnonymous: !users,
        ...(users ? { userManager: { isValidUser: (u, p) => users[u] === p } } : {})
    });
    await server.initialize();
    const space = server.engine.addressSpace, ns = space.registerNamespace(plantNamespace(spec.id));
    const principal = context => { const t = context?.session?.userIdentityToken; return t?.userName ? `opcua:${t.userName}` : 'opcua:anonymous'; };
    const folder = (name, parent) => ns.addFolder(parent, { browseName: name, nodeId: `s=${name}` });
    const machines = folder('Machines', space.rootFolder.objects), locations = folder('Locations', space.rootFolder.objects), plantObj = ns.addObject({ organizedBy: space.rootFolder.objects, browseName: 'Plant', nodeId: 's=Plant' });
    const objects = new Map();
    const objectOf = id => { if (!objects.has(id))
        objects.set(id, ns.addObject({ organizedBy: machines, browseName: id, nodeId: `s=Machines/${id}` })); return objects.get(id); };
    let view = plant.view();
    const vars = new Map(), writing = new Map();
    const failed = e => StatusCodes[e?.statusCode] ?? StatusCodes.BadUserAccessDenied;
    for (const n of plantNodes(spec)) {
        const parent = n.machine ? objectOf(n.machine) : n.path.startsWith('Locations/') ? locations : plantObj;
        const dataType = DataType[n.dataType], v = ns.addVariable({
            componentOf: parent, browseName: n.path.slice(n.path.lastIndexOf('/') + 1), nodeId: `s=${n.path}`, dataType: n.dataType,
            accessLevel: n.write ? 'CurrentRead | CurrentWrite' : 'CurrentRead', userAccessLevel: n.write ? 'CurrentRead | CurrentWrite' : 'CurrentRead',
            minimumSamplingInterval: 50,
            value: n.write ? {
                get: () => new Variant({ dataType, value: n.read(view) }),
                // node-opcua hands a setter no session: the write's own (writeValue below) says whose it is.
                set: (variant, callback) => {
                    try {
                        onCommand(plantCommand(spec, { write: n.key, value: variant.value }, principal(writing.get(n.key))));
                        view = plant.view();
                        callback(null, StatusCodes.Good);
                    }
                    catch (e) {
                        callback(null, failed(e));
                    }
                }
            } : undefined
        });
        if (!n.write)
            v.setValueFromSource(new Variant({ dataType, value: n.read(view) }));
        else {
            const write = v.writeValue.bind(v);
            v.writeValue = (context, ...rest) => { writing.set(n.key, context); return write(context, ...rest); };
        }
        vars.set(n.key, { n, v, dataType, last: n.read(view) });
    }
    for (const m of plantMethods(spec)) {
        const method = ns.addMethod(objectOf(m.machine), { browseName: m.name, nodeId: `s=Machines/${m.machine}.${m.name}`, inputArguments: [], outputArguments: [] });
        method.bindMethod((_args, context, callback) => {
            try {
                onCommand(plantCommand(spec, { method: m.key }, principal(context)));
                api.update();
                callback(null, { statusCode: StatusCodes.Good, outputArguments: [] });
            }
            catch {
                callback(null, { statusCode: StatusCodes.BadUserAccessDenied });
            }
        });
    }
    await server.start();
    const api = {
        endpoint: server.getEndpointUrl().replace(/\/\/[^:/]+:/, '//127.0.0.1:'),
        server,
        update() {
            view = plant.view();
            for (const x of vars.values()) {
                const value = x.n.read(view);
                if (value === x.last || x.n.write)
                    continue;
                x.last = value;
                x.v.setValueFromSource(new Variant({ dataType: x.dataType, value }));
            }
        },
        close: () => server.shutdown(0)
    };
    return api;
}
async function freePort() {
    const net = await import('node:net');
    return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.once('error', reject);
        s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    });
}

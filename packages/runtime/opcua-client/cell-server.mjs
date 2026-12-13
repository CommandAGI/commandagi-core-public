/**
 * A real OPC UA server on this computer: node-opcua's OPCUAServer (the server its sample server runs), with the standard
 * node set and one more, its methods bound to plain functions. The driver's loopback tests run against it, and a person
 * can run it to try the driver with no machine (docs/devices.md § OPC UA). Not a machine: nothing here moves.
 */
import path from 'node:path';
import { OPCUAServer, OPCUACertificateManager, nodesets, StatusCodes, Variant, DataType } from 'node-opcua';

/**
 * `nodeSet`: the path of a UANodeSet file. `methods`: { <browse name>: (args: any[]) => any[] | void }, each bound to
 * the node set's method of that name. `port` 0 picks a free one. `pkiDir`: the server's own certificate store.
 */
export async function startCellServer({ nodeSet, methods = {}, port = 0, pkiDir, users = null }) {
    if (!pkiDir)
        throw Error('the server keeps its certificate in pkiDir');
    // Both stores in pkiDir: node-opcua's default for either is a folder in the home folder.
    const serverCertificateManager = new OPCUACertificateManager({ automaticallyAcceptUnknownCertificate: true, rootFolder: path.join(pkiDir, 'server') });
    const userCertificateManager = new OPCUACertificateManager({ automaticallyAcceptUnknownCertificate: false, rootFolder: path.join(pkiDir, 'user') });
    await serverCertificateManager.initialize();
    await userCertificateManager.initialize();
    const server = new OPCUAServer({
        port: port || await freePort(),
        nodeset_filename: [nodesets.standard, nodeSet],
        serverCertificateManager,
        userCertificateManager,
        buildInfo: { productName: 'CommandAGI test cell', productUri: 'urn:commandagi:test:cell-server', manufacturerName: 'CommandAGI', softwareVersion: '1.0.0' },
        allowAnonymous: !users,
        ...(users ? { userManager: { isValidUser: (u, p) => users[u] === p } } : {})
    });
    await server.initialize();
    const space = server.engine.addressSpace;
    const ns = space.getNamespaceIndex('urn:commandagi:test:cell');
    const calls = [];
    for (const [name, fn] of Object.entries(methods)) {
        const method = space.findNode(`ns=${ns};s=${name}`);
        if (!method)
            throw Error(`the node set has no method ${name}`);
        method.bindMethod((inputArguments, _context, callback) => {
            const args = inputArguments.map(v => v.value);
            calls.push({ name, args });
            try {
                const out = fn(args) ?? [];
                callback(null, { statusCode: StatusCodes.Good, outputArguments: out.map(v => new Variant(v)) });
            }
            catch (e) {
                callback(null, { statusCode: e.statusCode ?? StatusCodes.BadInvalidArgument });
            }
        });
    }
    await server.start();
    const endpoint = server.getEndpointUrl().replace(/\/\/[^:/]+:/, '//127.0.0.1:');
    /** Set a variable's value as the machine would (its own change, not a client's write). */
    const set = (name, value, dataType) => {
        const node = space.findNode(`ns=${ns};s=${name}`);
        node.setValueFromSource(new Variant({ dataType: dataType ?? node.dataTypeObj?.basicDataType ?? DataType.Double, value }));
    };
    const get = name => space.findNode(`ns=${ns};s=${name}`).readValue().value.value;
    return { endpoint, port: server.endpoints[0].port, calls, set, get, server, close: () => server.shutdown(0) };
}

async function freePort() {
    const net = await import('node:net');
    return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.once('error', reject);
        s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    });
}

/**
 * THE DEVICE NETWORK'S OPERATIONS, declared once (docs/operations-and-tools.md § the shell, § steppers).
 *
 * `acceptPairing` pairs this host with the host that made a pairing link. It MOVES AUTHORITY (the paired host reaches
 * this one through the relay, under the grants made for it): `authority: true`. Its op panel opens from the devices
 * app; its tool on the local host's MCP (`network_accept_pairing`) needs a proven principal, a person or an agent alike
 * (owner decision 2026-10-31).
 *
 * Offering this host takes no parameter (the host makes a one-time link): it is a command that shows the link.
 *
 * `connectParams` makes the params of "connect a channel" from the drivers' own declarations (drivers.js `config`):
 * one operation with conditional fields. The channel is picked; each driver's connection settings are fields shown
 * only while a channel that the driver binds is picked. An agent connects with the local host's `open_channel`
 * (`{ world, unit, channel, config }`: the same driver fields under `config`).
 *
 *   ctx.accept(link)        gives the link to the local host (network.mjs accept) → { id, name } of the paired host
 *
 * Pure: no DOM, no network, no import of the layer (./declared.js).
 */
export const NETWORK_ROOT = 'workbench.network';

export const NETWORK_MESSAGES = {
    operations: {
        acceptPairing: {
            label: 'Accept a link from another host',
            description: 'Pair this computer with the commandagi host that made a pairing link. The code in the link is kept in this host\'s secret store, never in a world, settings or project file.',
            params: { link: 'Pairing link' },
        },
    },
};

export const acceptPairingOperation = Object.freeze({
    id: 'acceptPairing',
    label: `${NETWORK_ROOT}.operations.acceptPairing.label`,
    icon: 'link',
    authority: true,
    params: {
        type: 'object',
        properties: { link: { type: 'string', pattern: '^https?://\\S+#\\S+$', 'x-widget': 'url', description: 'The link the other host made (devices · connect · another commandagi host · offer this host): https://…/#h=…&n=…&k=…' } },
        required: ['link'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const peer = await ctx.accept(p.link.trim());
        return { id: peer.id, name: peer.name };
    },
});

const NETWORK_TARGET = { properties: {} };
export const NETWORK_AGENT = { prefix: 'network', root: NETWORK_ROOT, messages: NETWORK_MESSAGES, target: NETWORK_TARGET };

/**
 * The params of "connect a channel": `channel` (picked from `candidates`, each `{ value, driver }` with the driver's
 * `config` fields from drivers.js) and, per driver, its connection fields as `<driver id>.<key>`, shown only while a
 * channel of that driver is picked. → { schema, labels: { field: English }, read(params) → { channel, config } }.
 * A secret field is typed as a password and is never a default.
 */
export function connectParams(candidates) {
    const properties = { channel: { type: 'string', pattern: '\\S', 'x-pick': 'channel', description: 'The channel to connect: a channel of one of your units that a driver here can bind.' } };
    const labels = { channel: 'channel' }, fields = new Map();
    for (const c of candidates)
        for (const f of c.driver?.config ?? []) {
            const name = `${c.driver.id}.${f.key}`, known = fields.get(name);
            if (known) {
                known.values.push(c.value);
                continue;
            }
            const values = [c.value];
            fields.set(name, { key: f.key, driver: c.driver.id, values });
            labels[name] = f.label;
            properties[name] = {
                type: f.type === 'number' ? 'number' : 'string',
                // A text field starts empty (no checkbox to set it); an empty text is no value (`read`).
                ...(f.type === 'number' ? (f.default !== undefined ? { default: f.default } : {}) : { default: f.secret ? '' : f.default ?? '' }),
                ...(f.secret ? { 'x-widget': 'password' } : {}),
                ...(f.choices ? { 'x-suggest': 'choices' } : {}),
                description: [f.label, f.placeholder ? `for example ${f.placeholder}` : null].filter(Boolean).join(': '),
                'x-showIf': { channel: values },
            };
        }
    return {
        schema: { type: 'object', properties, required: ['channel'], additionalProperties: false },
        labels,
        /** The picked channel and its driver's settings, as the driver takes them (an empty text is no value). */
        read(params) {
            const driver = candidates.find(c => c.value === params.channel)?.driver?.id, config = {};
            for (const [name, f] of fields)
                if (f.driver === driver && params[name] !== undefined && params[name] !== '')
                    config[f.key] = params[name];
            return { channel: params.channel, config };
        },
    };
}

/** This module as the shell's index lists it (./declared.js). */
export const NETWORK = { root: NETWORK_ROOT, messages: NETWORK_MESSAGES, operations: [acceptPairingOperation], agents: [{ op: acceptPairingOperation, agent: NETWORK_AGENT, host: 'network' }] };

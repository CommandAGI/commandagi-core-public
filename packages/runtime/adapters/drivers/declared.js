/**
 * Driver `declared-value` (and the simulator's `declared-sim`): a channel whose values no device measures and a
 * principal declares, such as the payload a robot's hands hold (docs/devices.md § support: the payload in the arms'
 * pose). Format `json-records`, dialect `declared`. The same in a physical and a simulated run: nothing is measured
 * either way.
 *
 * - It opens with its state unknown: nothing is declared, and a gate that reads it refuses.
 * - `set` ({ verb: 'set', values: { <field>: number } }) is recorded as the principal's command, then the channel's
 *   state is every value declared so far (`status: declared`). A field not named keeps its value; none is assumed.
 *   The channel's declared bounds (a `<bound>` per field) hold each value before it gets here.
 * - It moves nothing, so `stop` sends nothing.
 */
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
export async function open({ channel = {}, onRecord = () => { }, onStatus = () => { } } = {}) {
    let values = null;
    const say = () => onStatus(values ? `declared: ${Object.entries(values).map(([k, v]) => `${k} ${v}`).join(', ')}` : 'nothing declared', false);
    onRecord({ src: 'operator', kind: 'state', status: 'unknown', text: `nothing declared on ${channel.id ?? 'this channel'} yet` });
    say();
    return {
        get status() { return values ? 'declared' : 'nothing declared'; },
        busy: false,
        async send(record = {}) {
            if (record.verb !== 'set')
                throw refuse(`${record.verb ?? 'a record with no verb'}: a declared channel takes set ({ verb: 'set', values: { field: number } })`);
            const given = record.values;
            if (!plain(given) || !Object.keys(given).length || !Object.values(given).every(v => typeof v === 'number' && Number.isFinite(v)))
                throw refuse('set names one or more values, each a finite number: { values: { field: number } }');
            onRecord({ src: 'operator', kind: 'command', verb: 'set', values: given, ...(record.by ? { by: record.by } : {}) });
            values = { ...(values ?? {}), ...given };
            onRecord({ src: 'operator', kind: 'state', status: 'declared', values: { ...values } });
            say();
            return { status: 'declared', values: { ...values }, note: 'a principal\'s declaration, recorded; nothing measured it' };
        },
        async stop() {
            return { stopped: true, note: 'a declared channel moves nothing: there was nothing to stop' };
        },
        close() { }
    };
}

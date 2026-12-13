/**
 * Safing (AGENTS.md § autonomy, safety and authority): a command that only makes a unit safer is allowed to any
 * principal with any grant on the unit, whatever route carries it — the local host's control, its relay, or the
 * cloud's host call. One definition, read by every place that authorizes a command. Pure.
 *
 * Feed hold, pause, E-stop, emergency, torque off, disarm, stop, a robot controller's protective stop, and an aircraft's return to launch or VTOL landing
 * (rtl, qland), and a mode that is safing in the mode table of the channel's own protocol.
 *
 * A mode is safing only on a channel whose format names a mode table here: "LAND" means what a protocol says, and
 * safing is allowed to any grant holder, so a name on its own never widens authority. A check that does not know the
 * channel treats every mode as an ordinary command (its grant decides).
 */
import { SAFING_MODE_NAMES as MAVLINK_SAFING_MODES } from './protocols/mavlink.js';
const VERBS = new Set(['disarm', 'hold', 'pause', 'estop', 'emergency', 'stop', 'protective-stop', 'rtl', 'qland']);
/** The safing modes by channel format: MAVLink's from ArduPlane's and ArduCopter's tables (protocols/mavlink.js). */
const MODES = { 'mavlink-command': new Set(MAVLINK_SAFING_MODES) };
/** The safing modes of a channel, by its format: [] for a channel whose protocol names none. */
export const safingModes = channel => [...(MODES[channel?.format] ?? [])];
/** What every safing record may hold: its own frame, and `letGo` (the page lets go of the channel: gcode-drivers.js). */
const FRAME = new Set(['verb', 'kind', 't', 'seq', 'src', 'by', 'letGo']);
/** The one parameter a safing verb takes beyond the frame. */
const TAKES = { torque: 'on', mode: 'mode' };
const namesSafing = (record, channel) => VERBS.has(record?.verb) || (record?.verb === 'torque' && record.on === false) ||
    (record?.verb === 'mode' && !!MODES[channel?.format]?.has(String(record.mode ?? '').toUpperCase()));
const extraField = record => Object.keys(record).find(k => record[k] !== undefined && !FRAME.has(k) && k !== TAKES[record.verb]);
/**
 * Why a record that names a safing verb is refused, or null. A field outside the verb's own is a command beside the verb:
 * a driver that sends `text` whatever the verb would write it past the grant, the constraints and a stopping host. An
 * allowed list, because no list of what drivers read can stay whole. Physical-safety text: English.
 */
export function safingRefusal(record, channel) {
    const field = namesSafing(record, channel) ? extraField(record) : undefined;
    return field === undefined ? null : `${record.verb} is safing and carries nothing else: "${String(field).slice(0, 40)}" is not a field of it. Nothing was sent`;
}
/** `channel` ({ format }): the channel the record goes to; without it, a mode is no safing. */
export const isSafingCommand = (record, channel) => namesSafing(record, channel) && extraField(record) === undefined;

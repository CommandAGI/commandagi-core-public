/**
 * A view config is three layers (after commandagi's VIEW_CONFIG §2d):
 *
 *   (a) user preference   how I like to work                  settings.json at every realization (core/settings.js):
 *                                                             only values someone set count, not defaults
 *   (b) document view     how the author means a file opened  an optional `view` block in world.tsx
 *   (c) my state          where I left off                    this browser only (localStorage), NEVER in a file
 *
 * resolveView merges them per key: my state > document suggestion > user preference > default. One exception:
 * for PROTECTED_KEYS a document never overrides a preference that the person set explicitly. The author's GPU is not
 * yours (quality), and display comfort is personal (theme, scale; these are not document keys at all). My own
 * toggle in a view (layer c) still wins, because that is the person choosing again.
 *
 * A view config decides what you LOOK at. It never decides what the system computes or commands: nothing here reaches
 * a simulator, a device or a physical step.
 */
export const VIEW_DEFAULTS = Object.freeze({ quality: 'realistic', walls: true, camera: null, selected: null, backdrop: 'room' });
/** Keys a document may suggest only when the person has no preference of their own. */
export const PROTECTED_KEYS = Object.freeze(['quality', 'theme', 'scale']);
const has = (o, k) => !!o && typeof o === 'object' && o[k] !== undefined && o[k] !== null;
/** -> { values, from }: each key's value and which layer it came from ('mine' | 'document' | 'user' | 'default'). */
export function resolveView(userPref, docSuggestion, myState, defaults = VIEW_DEFAULTS) {
    const keys = new Set([...Object.keys(defaults), ...Object.keys(docSuggestion ?? {}), ...Object.keys(myState ?? {})]);
    const values = {}, from = {};
    for (const k of keys) {
        if (has(myState, k))
            [values[k], from[k]] = [myState[k], 'mine'];
        else if (has(docSuggestion, k) && !(PROTECTED_KEYS.includes(k) && has(userPref, k)))
            [values[k], from[k]] = [docSuggestion[k], 'document'];
        else if (has(userPref, k))
            [values[k], from[k]] = [userPref[k], 'user'];
        else
            [values[k], from[k]] = [defaults[k] ?? null, 'default'];
    }
    return { values, from };
}
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const finite = x => typeof x === 'number' && Number.isFinite(x);
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const THEMES = ['dark', 'light', 'system'], SCALES = [0.9, 1, 1.1, 1.25], QUALITIES = ['realistic', 'fast'];
/** What is drawn round the units: `room` (the world's space, else the floor under them) or `studio` (a light seamless floor and background, for pictures of a product). */
export const BACKDROPS = ['room', 'studio', 'grid'];
function strict(o, keys, what) {
    if (!plain(o))
        throw Error(`${what} must be an object`);
    for (const k of Object.keys(o))
        if (!keys.includes(k))
            throw Error(`${what}: unknown key ${k}`);
}
/** What a file's view may say: how it opens (`camera`, `quality`, `walls`, `selected`, `backdrop`) and what it cuts away (`cut_mm`). */
const VIEW_KEYS = ['camera', 'quality', 'walls', 'selected', 'backdrop', 'cut_mm'];
/** A camera pose as the 3D view keeps it (client/scene.js): yaw, pitch, distance and a target point, in mm. */
export function validCamera(c) { return plain(c) && finite(c.yaw) && finite(c.pitch) && finite(c.distance) && c.distance > 0 && Array.isArray(c.target) && c.target.length === 3 && c.target.every(finite); }
/** A view direction with the distance and target left to the fit of the units: `{ yaw, pitch, fit: true }`. */
const fitCamera = c => plain(c) && c.fit === true && finite(c.yaw) && finite(c.pitch) && Object.keys(c).every(k => ['yaw', 'pitch', 'fit'].includes(k));
/** world.tsx `view`: how the author suggests the world opens. */
export function validateWorldView(v) {
    strict(v, VIEW_KEYS, 'world view');
    if (v.camera !== undefined && !validCamera(v.camera) && !fitCamera(v.camera))
        throw Error('world view: camera needs yaw, pitch, distance and target [x, y, z], or yaw, pitch and fit: true');
    if (v.backdrop !== undefined && !BACKDROPS.includes(v.backdrop))
        throw Error('world view: backdrop must be room, studio or grid');
    if (v.quality !== undefined && !QUALITIES.includes(v.quality))
        throw Error('world view: quality must be realistic or fast');
    if (v.walls !== undefined && typeof v.walls !== 'boolean')
        throw Error('world view: walls must be true or false');
    if (v.selected !== undefined && !ID.test(v.selected))
        throw Error('world view: selected must name a unit uid');
    if (v.cut_mm !== undefined && !(finite(v.cut_mm) && v.cut_mm > 0))
        throw Error('world view: cut_mm is the height (mm, above 0) above which nothing is drawn while the camera is above it');
    return v;
}
/**
 * The height a view cuts away above, for an eye at `eye` (mm): its `cut_mm` while the eye is above it (an interior seen
 * from above shows its rooms, its ceiling cut away), else null (inside, at eye height, nothing is cut). The 3D app's
 * viewport and the simulation editor's scene view both cut by it.
 */
export const cutAt = (v, eye) => (finite(v?.cut_mm) && v.cut_mm > 0 && eye[2] > v.cut_mm ? v.cut_mm : null);
export const exportWorldView = v => Object.fromEntries(VIEW_KEYS.filter(k => v[k] !== undefined).map(k => [k, k !== 'camera' ? v[k] : v.camera.fit === true ? { yaw: v.camera.yaw, pitch: v.camera.pitch, fit: true } : { yaw: v.camera.yaw, pitch: v.camera.pitch, distance: v.camera.distance, target: [...v.camera.target] }]));
const safeRelative = p => typeof p === 'string' && p.length < 512 && !p.startsWith('/') && !p.includes('\\') && p.split('/').every(s => s && s !== '.' && s !== '..');

/**
 * The files a 3D request places, as a door to a cloud place sends them (docs/formats.md § a 3D document as it is
 * built). Pure: no network, no file system.
 */
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);

/**
 * A 3D request's `params` as a door sends them: each placed file that has an address the door reads and its sha256 is
 * named by them alone, without its text (`data`), so a request stays small however large the files it places are
 * (docs/formats.md § a 3D document as it is built). `schemes`: what the door reads, by default a cloud place's
 * (`cloud://`, `share://`; the platform's door grants the service a read of exactly those addresses); the local host
 * reads its own `local://` files. A file with no such address is sent whole.
 */
export function partsByAddress(params, schemes = ['cloud://', 'share://']) {
    if (!plain(params) || !plain(params.parts))
        return params;
    const parts = {};
    for (const [key, part] of Object.entries(params.parts)) {
        if (plain(part) && typeof part.address === 'string' && schemes.some(s => part.address.startsWith(s)) && typeof part.sha256 === 'string') {
            const { data: _data, ...named } = part;
            parts[key] = named;
        }
        else
            parts[key] = part;
    }
    return { ...params, parts };
}

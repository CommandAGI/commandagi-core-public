// The one rule for what a run is of and where it lives (docs/worlds-and-runs.md § where a run lives): a run is of a
// FILE, and its folder is the `runs/` beside that file. An address that names a world by its folder
// (`…/worlds/<name>`) names the world's file, `world.tsx`. Pure: no reads; the caller checks that the file is there.
import { parseAddress, address, folderOf, refFrom } from './addresses.js';
const WORLD_FOLDER = /^(?:.*\/)?worlds\/[^/.][^/]*$/;
/** The file an address names for a run to be of: a world's folder is its `world.tsx`; any other address as it is. */
export function runFileOf(a) {
    const { drive, path } = parseAddress(a);
    return WORLD_FOLDER.test(path) ? address(drive, `${path}/world.tsx`) : address(drive, path);
}
/** Where the runs of `file` (an address) are kept: the `runs` folder beside it. → { folder, ofRef (as a run.json there writes it) } */
export function runsBeside(file) {
    const { drive, path } = parseAddress(file);
    if (!path)
        throw Error(`${file} names a drive, not a file: a run is of a file`);
    const folder = address(folderOf(file), 'runs');
    return { folder, ofRef: refFrom(address(drive, [path.split('/').slice(0, -1).join('/'), 'runs/r/run.json'].filter(Boolean).join('/')), file) };
}
/**
 * The `runs` folder of the runs of `file` in the Drive `home` (`cloud://home/<account>`), as a path from the Drive's
 * root: the `runs/` beside the file when the file is in that Drive, else the root's `runs` (a run of nothing, or of a
 * file in another drive, which the cloud cannot write beside).
 */
export function runsFolderIn(home, file) {
    if (!file)
        return 'runs';
    const { folder } = runsBeside(file);
    return folder.startsWith(`${home}/`) ? folder.slice(home.length + 1) : 'runs';
}

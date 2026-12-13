/**
 * A folder's own view: old commandagi's per-directory `.view.json` (web-app-worker lib/dirViewConfig.ts), a real file
 * in the folder. It says how entries are drawn (`view`: board / timeline / table / calendar for tasks, grid / list in
 * Files), their order and arrangement. It belongs to the folder, not the person, so it survives a reload, another
 * machine and a copy. A tasks pane starts at its `view`; what the pane then chooses stays with the pane.
 *
 * Over the project's files (bundled.js projectFiles: `read(path)` → bytes | null). Pure apart from `files`; the file's
 * name and payload live in domain/world/folder-view.js, which the file browser and the shell read too.
 */
import { l10n } from '../../i18n.js';
import { FOLDER_VIEW_FILE, folderViewPath, parseFolderView } from '../../../../domain/world/folder-view.js';
export const VIEW_DOTFILE = FOLDER_VIEW_FILE;
/** `<dir>/.view.json` as { config, exists }. A file that is not a JSON object reads as no config and is reported. */
export async function readDirView(files, dir) {
    const path = folderViewPath(dir);
    const read = await Promise.resolve(files?.read?.(path)).catch(() => null);
    if (!read)
        return { config: {}, exists: false, path };
    const { config, problem } = parseFolderView(read.bytes ?? read);
    return { config, exists: true, path, ...(problem ? { problem: problem.kind === 'not-object'
            ? l10n('workbench.ui.at-is-not-a-json-object', '{at} is not a JSON object', { at: path })
            : l10n('workbench.ui.at-is-not-json-message', '{at} is not JSON ({message})', { at: path, message: problem.message }) } : {}) };
}

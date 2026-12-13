/** Which surface of the 3D app a file opens in, read by its entry (3d.jsx) and its editor (3d-editor.jsx). */
import { CODE_CAM, CODE_SLICE, CODE_STUDY } from '../../../../applets/3d-design/src/fab/code.ts';
import { CODE_THREED } from '../../../../applets/3d-design/src/ui/model/code-source.ts';

/** The mode a 3D file opens in (pure): `cam` | `slice` | `study` | the scene's own (object, sketch, …) | undefined. */
export const fabModeOf = (fileName, mode) => mode === 'cam' || CODE_CAM.test(fileName ?? '') ? 'cam' : mode === 'slice' || CODE_SLICE.test(fileName ?? '') ? 'slice' : mode === 'study' || CODE_STUDY.test(fileName ?? '') ? 'study' : null;

/** A file the first view draws (pure): a 3D document in code shown in a scene mode. A machining, slicing or study setup, an import, a new file: the editor. */
export const firstViewOf = (fileName, mode) => CODE_THREED.test(fileName ?? '') && !fabModeOf(fileName, mode);

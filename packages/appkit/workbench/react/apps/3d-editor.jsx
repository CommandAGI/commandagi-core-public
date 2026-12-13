/**
 * The 3D app's editor (3d.jsx loads it after the first view has drawn): the one place that opens a 3D document (`.3d.tsx`, or a mesh, a STEP file, a molecule to import), a
 * machining setup (`.cam.tsx`) or a slicing setup (`.slice.tsx`). All three are code. Old commandagi's seven apps for this (3d-design, 3d-studio, cad, worldview, and the cnc
 * and printers editors) are its modes (docs/wave-g.md §4 and owner decision 2):
 *
 *   object, sketch     parametric and scene modelling (3d-design's profile, the mode rail over the canvas)
 *   sculpt, paint      the creative half (3d-studio); animation's timeline and rig are on in every mode
 *   cad                a STEP / IGES / VRML file imports as a feature of the object surface
 *   cam                a `.cam.tsx`: stock, fixtures and workplate, toolpaths from the CAM engines, the program simulated
 *                      on the machine's digital twin, and during a job the live twin driven by the unit's streams,
 *                      annotated with line, feed, spindle, alarms and deviations (applets/3d-design/src/fab/cam)
 *   slice              a `.slice.tsx`: the mesh on the build plate, the sliced layers, live print progress (…/fab/slice)
 *   study              a `.study.tsx`: the part it names, its fixtures and loads picked on its faces, the fea sweep run
 *                      beside it, its verdict, convergence and field (applets/3d-design/src/study)
 *
 * The scene modes are ONE component (ThreeDSurface) with one profile, so a switch never remounts the scene or loses an
 * unsaved edit. The file sets the opening
 * mode (`mode` on the app's `opens` rows in apps.json): `.cam.tsx` is CAM, `.slice.tsx` slicing. There is no fabrication editor: CAM and slicing are modes here, and nesting of flat parts belongs
 * to the vector 2D app (draw).
 */
import { createElement as h, useEffect, useRef, useState } from 'react';
import { ThreeDSurface } from '../../../../applets/3d-design/src/ui/ThreeDEditor.tsx';
import CamEditor from '../../../../applets/3d-design/src/fab/cam/CamEditor.tsx';
import SliceEditor from '../../../../applets/3d-design/src/fab/slice/SliceEditor.tsx';
import { l10n } from '../../i18n.js';
import { decodeLinkedBoard } from '../../../../applets/eda/src/lib/model/linked-board.ts';
import PcbAssemblyEditor from '../../../../applets/eda/src/ui/components/PcbAssemblyEditor.tsx';
import { codeDocument } from '../../../../applets/3d-design/src/ui/model/code-document.ts';
import { CODE_THREED } from '../../../../applets/3d-design/src/ui/model/code-source.ts';
import StudyEditor from '../../../../applets/3d-design/src/study/StudyEditor.tsx';
import { runInWorker, workerCodeRun } from '../../../../domain/document/code/index.ts';

import { fabModeOf } from './3d-modes.js';

export default function ThreeDEditor(props) {
    const fab = fabModeOf(props.fileName, props.mode);
    const [assembly, setAssembly] = useState(null);
    const [inspected, setInspected] = useState('');
    // One mount, one document (`url`). The file's name is read when it is used: a first save and a rename change it.
    const source = props.url ?? '';
    const named = useRef(props.fileName);
    named.current = props.fileName;
    const native = CODE_THREED.test(props.fileName ?? '');
    // An electrical assembly (a board placed in an enclosure) opens in the assembly editor; its edits are written into
    // the same code, through the same session as the 3D editor's (applets/3d-design/src/ui/model/code-document.ts).
    useEffect(() => {
        let alive = true;
        setAssembly(null);
        if (!native || !props.url) { setInspected(source); return; }
        const read = async path => { const bytes = await props.readSibling?.(path).catch(() => null); return bytes ? new Uint8Array(bytes) : null; };
        let shown = null;
        const code = codeDocument({
            get fileName() { return named.current; },
            read: async () => { const bytes = await read(named.current); return bytes ? new TextDecoder().decode(bytes) : await fetch(props.url).then(r => r.ok ? r.text() : null); },
            write: async text => { await props.writeSibling(named.current, text, 'text/plain'); },
            readFile: read,
            writeFile: async (path, bytes) => { await props.writeSibling(path, bytes, 'application/octet-stream'); },
            evaluate: async text => (await runInWorker({ path: named.current, source: text, inputs: {} })).graph,
            codeRun: workerCodeRun(props.readSibling),
            current: () => shown,
            show: doc => { shown = doc; if (alive && doc.assembly?.electrical) setAssembly({ doc, code }); },
            refused: () => {},
            failed: () => {},
        });
        (async () => {
            try {
                const doc = await code.open();
                shown = doc;
                if (alive && doc.assembly?.electrical) setAssembly({ doc, code });
            } finally {
                if (alive) setInspected(source);
            }
        })().catch(() => {});
        return () => { alive = false; };
    }, [native, source, props.url, props.readSibling, props.writeSibling]);
    useEffect(() => { if (assembly) { props.onReady?.(); props.onShown?.(); } }, [assembly, props.onReady, props.onShown]);
    const scene = { ...props, decodeDocument: decodeLinkedBoard, mode: fab ? undefined : props.mode };
    // CAM and slicing use the machine's workplate: same pane, another mode of the one app.
    const surface = native && inspected !== source ? null : assembly ? h(PcbAssemblyEditor, { initialDocument: assembly.doc, initialFilename: props.fileName, onDocumentChange: doc => setAssembly({ ...assembly, doc }), onSaveDocument: async document => { assembly.code.write(document); await assembly.code.flush(); }, readSibling: props.readSibling, writeSibling: props.writeSibling, observeThreeD: props.observeThreeD ? (text, digest, signal) => props.observeThreeD(props.fileId, text, digest, signal) : undefined, canEdit: props.canEdit }) : fab === 'cam' ? h(CamEditor, scene) : fab === 'slice' ? h(SliceEditor, scene) : fab === 'study' ? h(StudyEditor, scene) : h(ThreeDSurface, scene);
    return h('div', { className: 'cagi-3d', 'data-3d-mode': fab ?? 'scene', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
        h('div', { style: { flex: 1, minHeight: 0, position: 'relative' } }, surface));
}

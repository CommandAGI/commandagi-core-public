'use client';
/**
 * The creative studio kit, live (docs/creative-apps.md § the shared studio kit): one small working studio built from
 * every part of the kit, inside the real FocusFrame, so the parts are seen where they live (the tool rail at the
 * canvas's left, the options bar above it, the inspector and layers in the right dock's icon rail, the status bar at
 * the foot, Ctrl+K over the app) and the same parts again in both themes. Its state is its own and is not a document.
 */
import { createElement as h, useRef, useState } from 'react';
import { FocusFrame } from '../../../appkit-ui/frame.tsx';
import { ToolStrip, ColorSwatches, OptionsBar, OptionField, OptionsSeparator, StatusBar, Banner, TaskTabs, Inspector, InspectorSection, QuickActions, NumberField, SliderRow, FieldRow, ColorField, SelectField, SegmentedField, LayerList, LayerActionIcon, ToolSearch, ToolHub, ThumbGrid, Filmstrip, useCommands, SelectionPalette, KitIcon } from '../../../appkit-ui/studio/creative/index.ts';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { l10n } from '../../i18n.js';

/** The shell's two themes (style.css :root and :root[data-theme=light]), for the side-by-side specimens. */
const THEMES = {
    dark: { '--wb-bg-0': '0 0% 0%', '--wb-bg-1': '0 0% 2%', '--wb-bg-2': '0 0% 4%', '--wb-bg-3': '0 0% 6%', '--wb-border-1': '0 0% 10%', '--wb-border-2': '0 0% 16%', '--wb-text-1': '0 0% 93%', '--wb-text-2': '0 0% 66%', '--wb-text-3': '0 0% 42%', '--wb-text-4': '0 0% 25%', '--wb-brand': '45 86% 69%', '--wb-brand-fg': '44 100% 5%', colorScheme: 'dark' },
    light: { '--wb-bg-0': '0 0% 100%', '--wb-bg-1': '240 5% 97%', '--wb-bg-2': '240 6% 93%', '--wb-bg-3': '240 5% 90%', '--wb-border-1': '240 5% 90%', '--wb-border-2': '240 5% 84%', '--wb-text-1': '240 6% 10%', '--wb-text-2': '240 5% 26%', '--wb-text-3': '240 4% 46%', '--wb-text-4': '240 5% 65%', '--wb-brand': '42 89% 40%', '--wb-brand-fg': '0 0% 100%', colorScheme: 'light' }
};

const SHAPES = [
    { id: 'sun', kind: 'shape', x: 520, y: 120, w: 180, h: 180, round: true, fill: '#f2b33d' },
    { id: 'hill', kind: 'shape', x: 120, y: 330, w: 760, h: 170, round: false, fill: '#3f6f5a' },
    { id: 'title', kind: 'text', x: 120, y: 80, w: 330, h: 64, round: false, fill: '#e9e6df' }
];

function initialLayers() {
    return [
        { id: 'title', name: l10n('workbench.ui.kit-title', 'Title'), kind: 'text', kindLabel: l10n('workbench.ui.kit-text', 'Text'), visible: true, thumb: h('span', { 'aria-hidden': true, className: 'font-semibold text-[11px]' }, 'T') },
        { id: 'curves', name: l10n('workbench.ui.kit-curves-1', 'Curves 1'), kind: 'adjustment', kindLabel: l10n('workbench.ui.kit-curves', 'Curves'), visible: true, thumb: h('span', { 'aria-hidden': true, className: 'block h-3 w-3 rounded-full border border-current', style: { background: 'linear-gradient(90deg, currentColor 50%, transparent 50%)' } }) },
        { id: 'sun', name: l10n('workbench.ui.kit-sun', 'Sun'), kind: 'shape', kindLabel: l10n('workbench.ui.kit-ellipse', 'Ellipse'), visible: true, thumb: swatch('#f2b33d', true), effects: [{ id: 'glow', name: l10n('workbench.ui.kit-outer-glow', 'Outer glow'), visible: true }, { id: 'shadow', name: l10n('workbench.ui.kit-drop-shadow', 'Drop shadow'), visible: false }] },
        { id: 'land', name: l10n('workbench.ui.kit-land', 'Land'), kind: 'group', kindLabel: l10n('workbench.ui.kit-group', 'Group'), visible: true, children: [
                { id: 'hill', name: l10n('workbench.ui.kit-hill', 'Hill'), kind: 'shape', kindLabel: l10n('workbench.ui.kit-rectangle', 'Rectangle'), visible: true, thumb: swatch('#3f6f5a') }
            ] },
        { id: 'background', name: l10n('workbench.ui.kit-background', 'Background'), kind: 'pixel', kindLabel: l10n('workbench.ui.kit-pixels', 'Pixels'), visible: true, locked: true, thumb: swatch('#1d2a33') }
    ];
}

const mapLayers = (list, id, fn) => list.map(l => l.id === id ? fn(l) : l.children ? { ...l, children: mapLayers(l.children, id, fn) } : l);
const findLayer = (list, id) => { for (const l of list) { if (l.id === id) return l; const c = l.children && findLayer(l.children, id); if (c) return c; } return null; };
function moveLayer(list, id, index) {
    const at = list.findIndex(l => l.id === id);
    if (at >= 0) { const next = list.filter(l => l.id !== id); next.splice(index, 0, list[at]); return next; }
    return list.map(l => l.children ? { ...l, children: moveLayer(l.children, id, index) } : l);
}
const flat = list => list.flatMap(l => [l, ...(l.children ? flat(l.children) : [])]);

function swatch(fill, round = false) {
    return h('span', { 'aria-hidden': true, style: { display: 'block', width: '70%', height: '70%', background: fill, borderRadius: round ? '50%' : 2 } });
}

export function StudioKitReference() {
    const root = useRef(null);
    const [tool, setTool] = useState('move');
    const [colors, setColors] = useState({ fg: '#1c1c1a', bg: '#ffffff' });
    const [brush, setBrush] = useState({ size: 24, opacity: 100, mode: 'normal' });
    const [zoom, setZoom] = useState(0.5);
    const [page, setPage] = useState(3);
    const [task, setTask] = useState('edit');
    const [banner, setBanner] = useState(true);
    const [rightTab, setRightTab] = useState('properties');
    const [pick, setPick] = useState('sun');
    const [transform, setTransform] = useState({ x: 520, y: 120, w: 180, rotate: 0 });
    const [light, setLight] = useState({ on: true, exposure: 0.15, contrast: 12, highlights: -20, temperature: 5600 });
    const [, setScrolled] = useState(0);
    const [fill, setFill] = useState('#f2b33d');
    const [align, setAlign] = useState('left');
    const [blend, setBlend] = useState('normal');
    const [opacity, setOpacity] = useState(100);
    const [fillPct, setFillPct] = useState(100);
    const [pages, setPages] = useState(() => Array.from({ length: 8 }, (_, i) => ({ id: `p${i + 1}`, n: i + 1 })));
    const [pagesPicked, setPagesPicked] = useState([]);
    const [frame, setFrame] = useState('f2');
    const [frames, setFrames] = useState(() => [['f1', '#3f6f5a', 3, null], ['f2', '#f2b33d', 5, 'pick'], ['f3', '#6b7fd7', 0, null], ['f4', '#c4554d', 1, 'reject'], ['f5', '#2a2a28', 4, null], ['f6', '#9cc7b4', 2, null]].map(([id, fill, rating, flag], i) => ({ id, fill, rating, flag, n: 412 + i })));
    // One history: every change the page makes is a step (undo, redo, the History panel).
    const [layers, setLayersNow] = useState(initialLayers);
    const [history, setHistory] = useState(() => ({ past: [], future: [], steps: [l10n('workbench.ui.kit-open', 'Open')] }));
    const [selected, setSelected] = useState(['sun']);
    const step = (label, next) => {
        setHistory(hst => ({ past: [...hst.past, layers], future: [], steps: [...hst.steps, label] }));
        setLayersNow(next);
    };
    const undo = () => setHistory(hst => {
        if (!hst.past.length) return hst;
        setLayersNow(hst.past[hst.past.length - 1]);
        return { past: hst.past.slice(0, -1), future: [layers, ...hst.future], steps: hst.steps.slice(0, -1), undone: [hst.steps[hst.steps.length - 1], ...(hst.undone ?? [])] };
    });
    const redo = () => setHistory(hst => {
        if (!hst.future.length) return hst;
        setLayersNow(hst.future[0]);
        return { past: [...hst.past, layers], future: hst.future.slice(1), steps: [...hst.steps, (hst.undone ?? [])[0] ?? ''], undone: (hst.undone ?? []).slice(1) };
    });

    const newLayer = () => {
        const id = `layer-${Date.now().toString(36)}`;
        step(l10n('workbench.ui.kit-new-layer', 'New layer'), [{ id, name: l10n('workbench.ui.kit-layer-n', 'Layer {n}', { n: flat(layers).length + 1 }), kind: 'pixel', kindLabel: l10n('workbench.ui.kit-pixels', 'Pixels'), visible: true }, ...layers]);
        setSelected([id]);
    };
    const duplicate = () => {
        const src = findLayer(layers, selected[0]);
        if (!src) return;
        const id = `${src.id}-copy-${Date.now().toString(36)}`;
        step(l10n('workbench.ui.kit-duplicate-layer', 'Duplicate layer'), [{ ...src, id, name: l10n('workbench.ui.kit-name-copy', '{name} copy', { name: src.name }), children: undefined }, ...layers]);
        setSelected([id]);
    };
    const remove = () => {
        if (!selected.length) return;
        const drop = list => list.filter(l => !selected.includes(l.id)).map(l => l.children ? { ...l, children: drop(l.children) } : l);
        step(l10n('workbench.ui.kit-delete-layer', 'Delete layer'), drop(layers));
        setSelected([]);
    };
    const group = () => {
        const top = layers.filter(l => selected.includes(l.id));
        if (!top.length) return;
        const id = `group-${Date.now().toString(36)}`, at = layers.findIndex(l => selected.includes(l.id));
        const rest = layers.filter(l => !selected.includes(l.id));
        rest.splice(at, 0, { id, name: l10n('workbench.ui.kit-group-n', 'Group {n}', { n: flat(layers).filter(l => l.children).length + 1 }), kind: 'group', kindLabel: l10n('workbench.ui.kit-group', 'Group'), visible: true, children: top });
        step(l10n('workbench.ui.kit-group-layers', 'Group layers'), rest);
        setSelected([id]);
    };
    const mask = () => {
        const id = selected[0];
        if (!id || findLayer(layers, id)?.effects?.some(f => f.id === 'mask')) return;
        step(l10n('workbench.ui.kit-add-mask', 'Add mask'), mapLayers(layers, id, l => ({ ...l, effects: [{ id: 'mask', name: l10n('workbench.ui.kit-layer-mask', 'Layer mask'), visible: true }, ...(l.effects ?? [])] })));
    };
    const arrange = to => {
        const id = selected[0], at = layers.findIndex(l => l.id === id);
        if (at < 0) return;
        step(l10n('workbench.ui.kit-arrange', 'Arrange'), moveLayer(layers, id, to === 'front' ? 0 : layers.length - 1));
    };
    const reveal = name => root.current?.querySelector(`[data-kit-section="${name}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    const zoomBy = f => setZoom(z => Math.min(8, Math.max(0.1, Math.round(z * f * 100) / 100)));

    const groups = {
        select: l10n('workbench.ui.kit-select', 'Select'),
        shapes: l10n('workbench.ui.kit-shapes', 'Shapes'),
        draw: l10n('workbench.ui.kit-draw', 'Draw'),
        type: l10n('workbench.ui.kit-type', 'Type'),
        navigate: l10n('workbench.ui.kit-navigate', 'Navigate')
    };
    const tools = [
        { id: 'move', label: l10n('workbench.ui.kit-move', 'Move'), icon: 'Move', shortcut: 'V', section: 'select' },
        { id: 'marquee', label: l10n('workbench.ui.kit-rectangular-marquee', 'Rectangular marquee'), glyph: h(Icons.Square, { className: 'h-4 w-4', strokeDasharray: '3 2' }), shortcut: 'M', section: 'select', flyout: [{ id: 'lasso', label: l10n('workbench.ui.kit-lasso', 'Lasso'), icon: 'Pin', shortcut: 'L', section: 'select' }] },
        { id: 'rectangle', label: l10n('workbench.ui.kit-rectangle', 'Rectangle'), icon: 'Square', shortcut: 'U', section: 'shapes', flyout: [{ id: 'ellipse', label: l10n('workbench.ui.kit-ellipse', 'Ellipse'), glyph: h('span', { className: 'block h-3.5 w-3.5 rounded-full border-[1.5px] border-current' }), shortcut: 'U', section: 'shapes' }] },
        { id: 'pen', label: l10n('workbench.ui.kit-pen', 'Pen'), icon: 'Pencil', shortcut: 'P', section: 'shapes' },
        { id: 'brush', label: l10n('workbench.ui.kit-brush', 'Brush'), icon: 'Brush', shortcut: 'B', section: 'draw' },
        { id: 'eraser', label: l10n('workbench.ui.kit-eraser', 'Eraser'), icon: 'X', shortcut: 'E', section: 'draw' },
        { id: 'text', label: l10n('workbench.ui.kit-text', 'Text'), icon: 'Type', shortcut: 'T', section: 'type' },
        { id: 'hand', label: l10n('workbench.ui.kit-hand', 'Hand'), icon: 'Hand', shortcut: 'H', section: 'navigate' },
        { id: 'zoom', label: l10n('workbench.ui.kit-zoom', 'Zoom'), icon: 'Search', shortcut: 'Z', section: 'navigate' }
    ];
    const allTools = [...tools, ...tools.flatMap(t => t.flyout ?? [])];
    const toolNow = allTools.find(t => t.id === tool) ?? tools[0];

    const commands = useCommands([
        ...allTools.map(t => ({ id: `tool.${t.id}`, label: t.label, group: l10n('workbench.ui.kit-tools', 'Tools'), shortcut: t.shortcut, keywords: 'tool', palette: false, run: () => setTool(t.id) })),
        { id: 'edit.undo', label: l10n('workbench.ui.kit-undo', 'Undo'), group: l10n('workbench.ui.kit-edit', 'Edit'), shortcut: 'Mod+Z', enabled: history.past.length > 0, run: undo },
        { id: 'edit.redo', label: l10n('workbench.ui.kit-redo', 'Redo'), group: l10n('workbench.ui.kit-edit', 'Edit'), shortcut: 'Mod+Shift+Z', enabled: history.future.length > 0, run: redo },
        { id: 'layer.new', label: l10n('workbench.ui.kit-new-layer', 'New layer'), group: l10n('workbench.ui.kit-layers', 'Layers'), shortcut: 'Mod+Shift+N', icon: h(KitIcon.Plus), run: newLayer },
        { id: 'layer.duplicate', label: l10n('workbench.ui.kit-duplicate-layer', 'Duplicate layer'), group: l10n('workbench.ui.kit-layers', 'Layers'), shortcut: 'Mod+J', enabled: selected.length === 1, run: duplicate },
        { id: 'layer.delete', label: l10n('workbench.ui.kit-delete-layer', 'Delete layer'), group: l10n('workbench.ui.kit-layers', 'Layers'), shortcut: 'Delete', enabled: selected.length > 0, icon: h(KitIcon.Trash), run: remove },
        { id: 'view.zoom-in', label: l10n('workbench.ui.kit-zoom-in', 'Zoom in'), group: l10n('workbench.ui.kit-view', 'View'), shortcut: 'Mod+=', run: () => zoomBy(1.25) },
        { id: 'view.zoom-out', label: l10n('workbench.ui.kit-zoom-out', 'Zoom out'), group: l10n('workbench.ui.kit-view', 'View'), shortcut: 'Mod+-', run: () => zoomBy(0.8) },
        { id: 'view.actual-size', label: l10n('workbench.ui.kit-actual-size', 'Actual size'), group: l10n('workbench.ui.kit-view', 'View'), shortcut: 'Mod+1', run: () => setZoom(1) },
        { id: 'pages.rotate', label: l10n('workbench.ui.kit-rotate-pages-clockwise', 'Rotate pages clockwise'), group: l10n('workbench.ui.kit-pages', 'Pages'), enabled: pagesPicked.length > 0, run: () => setPages(ps => ps.map(p => pagesPicked.includes(p.id) ? { ...p, turn: ((p.turn ?? 0) + 90) % 360 } : p)) },
        { id: 'panel.layers', label: l10n('workbench.ui.kit-show-layers', 'Show layers'), group: l10n('workbench.ui.kit-view', 'View'), shortcut: 'F7', run: () => setRightTab('layers') }
    ], { scope: root });

    const shape = SHAPES.find(s => s.id === pick);
    const visible = id => findLayer(layers, id)?.visible !== false;
    const scale = zoom;
    const hints = tool === 'move'
        ? [{ keys: l10n('workbench.ui.kit-click', 'Click'), text: l10n('workbench.ui.kit-a-shape-to-select-it', 'A shape to select it') }, { keys: l10n('workbench.ui.kit-drag', 'Drag'), text: l10n('workbench.ui.kit-to-move', 'To move') }, { keys: l10n('workbench.ui.kit-shift-click', 'Shift+Click'), text: l10n('workbench.ui.kit-to-add', 'To add') }]
        : [{ keys: l10n('workbench.ui.kit-drag', 'Drag'), text: l10n('workbench.ui.kit-to-use-the-tool', 'To use the {tool}', { tool: toolNow.label }) }];

    const options = tool === 'brush' || tool === 'eraser'
        ? h(OptionsBar, { label: l10n('workbench.ui.kit-tool-options', 'Tool options') },
            h(OptionField, { label: l10n('workbench.ui.kit-size', 'Size') }, h(NumberField, { value: brush.size, onChange: size => setBrush(b => ({ ...b, size })), min: 1, max: 500, unit: 'px', 'aria-label': l10n('workbench.ui.kit-size', 'Size') })),
            h(OptionField, { label: l10n('workbench.ui.kit-opacity', 'Opacity') }, h(NumberField, { value: brush.opacity, onChange: o => setBrush(b => ({ ...b, opacity: o })), min: 0, max: 100, unit: '%', 'aria-label': l10n('workbench.ui.kit-opacity', 'Opacity') })),
            h(OptionsSeparator),
            h(OptionField, { label: l10n('workbench.ui.kit-mode', 'Mode') }, h(SelectField, { label: l10n('workbench.ui.kit-mode', 'Mode'), value: brush.mode, onChange: mode => setBrush(b => ({ ...b, mode })), options: [{ value: 'normal', label: l10n('workbench.ui.kit-normal', 'Normal') }, { value: 'multiply', label: l10n('workbench.ui.kit-multiply', 'Multiply') }, { value: 'screen', label: l10n('workbench.ui.kit-screen', 'Screen') }] })))
        : h(OptionsBar, { label: l10n('workbench.ui.kit-tool-options', 'Tool options') },
            h(OptionField, { label: l10n('workbench.ui.kit-tool', 'Tool') }, h('span', { className: 'text-text' }, toolNow.label)),
            h(OptionsSeparator),
            h(OptionField, { label: l10n('workbench.ui.kit-align', 'Align') }, h(SegmentedField, { label: l10n('workbench.ui.kit-align', 'Align'), value: align, onChange: setAlign, options: [{ value: 'left', label: l10n('workbench.ui.kit-left', 'Left') }, { value: 'center', label: l10n('workbench.ui.kit-center', 'Center') }, { value: 'right', label: l10n('workbench.ui.kit-right', 'Right') }] })));

    const blendOptions = [{ value: 'normal', label: l10n('workbench.ui.kit-normal', 'Normal') }, { value: 'multiply', label: l10n('workbench.ui.kit-multiply', 'Multiply') }, { value: 'screen', label: l10n('workbench.ui.kit-screen', 'Screen') }, { value: 'overlay', label: l10n('workbench.ui.kit-overlay', 'Overlay') }];
    const inspector = h(Inspector, { label: l10n('workbench.ui.kit-properties', 'Properties') },
        h(InspectorSection, { title: l10n('workbench.ui.kit-transform', 'Transform'), onReset: () => setTransform({ x: 520, y: 120, w: 180, rotate: 0 }) },
            h(FieldRow, { label: l10n('workbench.ui.kit-position', 'Position') },
                h(NumberField, { label: 'X', value: transform.x, onChange: x => setTransform(t => ({ ...t, x })), unit: 'px', width: 64 }),
                h(NumberField, { label: 'Y', value: transform.y, onChange: y => setTransform(t => ({ ...t, y })), unit: 'px', width: 64 })),
            h(FieldRow, { label: l10n('workbench.ui.kit-size', 'Size') },
                h(NumberField, { label: 'W', value: transform.w, onChange: w => setTransform(t => ({ ...t, w })), min: 1, unit: 'px', width: 64 }),
                h(NumberField, { label: '∠', 'aria-label': l10n('workbench.ui.kit-rotation', 'Rotation'), value: transform.rotate, onChange: rotate => setTransform(t => ({ ...t, rotate })), min: -180, max: 180, step: 0.5, precision: 1, unit: '°', width: 64 }))),
        h(InspectorSection, { title: l10n('workbench.ui.kit-light', 'Light'), enabled: light.on, onEnabledChange: on => setLight(l => ({ ...l, on })), actions: h('button', { type: 'button', className: 'border-line text-text-soft hover:text-text h-5 rounded-full border px-2 text-[10.5px]', onClick: () => setLight(l => ({ ...l, exposure: 0.4, contrast: 18, highlights: -35 })) }, l10n('workbench.ui.kit-auto', 'Auto')) },
            h(SliderRow, { label: l10n('workbench.ui.kit-exposure', 'Exposure'), value: light.exposure, onChange: exposure => setLight(l => ({ ...l, exposure })), min: -5, max: 5, step: 0.05, precision: 2, defaultValue: 0, disabled: !light.on }),
            h(SliderRow, { label: l10n('workbench.ui.kit-contrast', 'Contrast'), value: light.contrast, onChange: contrast => setLight(l => ({ ...l, contrast })), min: -100, max: 100, defaultValue: 0, disabled: !light.on }),
            h(SliderRow, { label: l10n('workbench.ui.kit-highlights', 'Highlights'), value: light.highlights, onChange: highlights => setLight(l => ({ ...l, highlights })), min: -100, max: 100, defaultValue: 0, disabled: !light.on }),
            h(SliderRow, { label: l10n('workbench.ui.kit-temperature', 'Temperature'), value: light.temperature, onChange: temperature => setLight(l => ({ ...l, temperature })), min: 2000, max: 12000, step: 50, defaultValue: 5600, unit: 'K', track: 'linear-gradient(90deg, #5b8bd9, #e8e2d0, #e2a53c)', disabled: !light.on })),
        h(InspectorSection, { title: l10n('workbench.ui.kit-appearance', 'Appearance') },
            h(FieldRow, { label: l10n('workbench.ui.kit-fill', 'Fill') }, h(ColorField, { label: l10n('workbench.ui.kit-fill', 'Fill'), value: fill, onChange: setFill })),
            h(FieldRow, { label: l10n('workbench.ui.kit-blend', 'Blend') }, h(SelectField, { label: l10n('workbench.ui.kit-blend', 'Blend'), value: blend, onChange: setBlend, options: blendOptions, className: 'w-full' })),
            h(FieldRow, { label: l10n('workbench.ui.kit-align', 'Align') }, h(SegmentedField, { label: l10n('workbench.ui.kit-align', 'Align'), value: align, onChange: setAlign, options: [{ value: 'left', label: l10n('workbench.ui.kit-left', 'Left') }, { value: 'center', label: l10n('workbench.ui.kit-center', 'Center') }, { value: 'right', label: l10n('workbench.ui.kit-right', 'Right') }] }))),
        h(QuickActions, { actions: [
                { id: 'duplicate', label: l10n('workbench.ui.kit-duplicate', 'Duplicate'), icon: h(KitIcon.Duplicate), run: duplicate },
                { id: 'group', label: l10n('workbench.ui.kit-group', 'Group'), icon: h(KitIcon.Group), run: group },
                { id: 'mask', label: l10n('workbench.ui.kit-add-mask', 'Add mask'), icon: h(KitIcon.Mask), disabled: selected.length !== 1, run: mask }
            ] }));

    const layerPanel = h(LayerList, {
        layers, selected, onSelect: setSelected,
        onVisibleChange: (id, v) => step(v ? l10n('workbench.ui.kit-show-layer', 'Show layer') : l10n('workbench.ui.kit-hide-layer', 'Hide layer'), mapLayers(layers, id, l => ({ ...l, visible: v }))),
        onLockedChange: (id, v) => step(v ? l10n('workbench.ui.kit-lock-layer', 'Lock layer') : l10n('workbench.ui.kit-unlock-layer', 'Unlock layer'), mapLayers(layers, id, l => ({ ...l, locked: v }))),
        onEffectVisibleChange: (lid, fid, v) => step(l10n('workbench.ui.kit-layer-style', 'Layer style'), mapLayers(layers, lid, l => ({ ...l, effects: l.effects.map(f => f.id === fid ? { ...f, visible: v } : f) }))),
        onMove: (id, index) => step(l10n('workbench.ui.kit-move-layer', 'Move layer'), moveLayer(layers, id, index)),
        onRename: (id, name) => step(l10n('workbench.ui.kit-rename-layer', 'Rename layer'), mapLayers(layers, id, l => ({ ...l, name }))),
        onCollapsedChange: (id, c) => setLayersNow(mapLayers(layers, id, l => ({ ...l, collapsed: c }))),
        kinds: [{ id: 'pixel', label: l10n('workbench.ui.kit-pixels', 'Pixels'), icon: h(Icons.Image, { className: 'h-3.5 w-3.5' }) }, { id: 'adjustment', label: l10n('workbench.ui.kit-adjustments', 'Adjustments'), icon: h('span', { className: 'block h-3 w-3 rounded-full border border-current', style: { background: 'linear-gradient(90deg, currentColor 50%, transparent 50%)' } }) }, { id: 'text', label: l10n('workbench.ui.kit-text', 'Text'), icon: h(Icons.Type, { className: 'h-3.5 w-3.5' }) }, { id: 'shape', label: l10n('workbench.ui.kit-shapes', 'Shapes'), icon: h(Icons.Square, { className: 'h-3.5 w-3.5' }) }],
        blend: { value: blend, options: blendOptions, onChange: setBlend },
        opacity: { value: opacity, onChange: setOpacity },
        fill: { value: fillPct, onChange: setFillPct },
        actions: [
            { id: 'new', label: l10n('workbench.ui.kit-new-layer', 'New layer'), icon: h(LayerActionIcon.New), run: newLayer },
            { id: 'group', label: l10n('workbench.ui.kit-group-layers', 'Group layers'), icon: h(LayerActionIcon.Group), disabled: !layers.some(l => selected.includes(l.id)), run: group },
            { id: 'mask', label: l10n('workbench.ui.kit-add-mask', 'Add mask'), icon: h(LayerActionIcon.Mask), disabled: selected.length !== 1, run: mask },
            { id: 'delete', label: l10n('workbench.ui.kit-delete-layer', 'Delete layer'), icon: h(LayerActionIcon.Delete), disabled: !selected.length, run: remove }
        ]
    });
    const historyPanel = h('ol', { className: 'py-1 text-[12px]', 'aria-label': l10n('workbench.ui.kit-history', 'History') },
        history.steps.map((s, i) => h('li', { key: i, className: 'flex h-7 items-center gap-2 px-3 ' + (i === history.steps.length - 1 ? 'bg-accent-soft text-text-strong' : 'text-text-soft') }, h('span', { className: 'text-muted w-5 font-mono text-[10.5px] tabular-nums' }, i + 1), s)),
        (history.undone ?? []).map((s, i) => h('li', { key: `u${i}`, className: 'text-muted flex h-7 items-center gap-2 px-3 italic' }, h('span', { className: 'w-5' }), s)));

    const rightTabs = [
        { id: 'properties', label: l10n('workbench.ui.kit-properties', 'Properties'), icon: 'sliders' },
        { id: 'layers', label: l10n('workbench.ui.kit-layers', 'Layers'), icon: 'layers', dot: rightTab !== 'layers' && history.steps.length > 1 },
        { id: 'history', label: l10n('workbench.ui.kit-history', 'History'), icon: 'history' }
    ];
    const hub = h(ToolHub, { task, tools: [
            { id: 'search', label: l10n('workbench.ui.kit-find-tools-and-commands', 'Find tools and commands'), icon: h(KitIcon.Search, { size: 16 }), hue: 'blue', run: () => commands.setSearchOpen(true) },
            { id: 'layers', label: l10n('workbench.ui.kit-show-layers', 'Show layers'), icon: h(Icons.Layers, { className: 'h-4 w-4' }), hue: 'violet', tasks: ['edit'], run: () => setRightTab('layers') },
            { id: 'new-layer', label: l10n('workbench.ui.kit-new-layer', 'New layer'), icon: h(KitIcon.Plus, { size: 16 }), hue: 'green', tasks: ['edit'], run: newLayer },
            { id: 'organize', label: l10n('workbench.ui.kit-organize-pages', 'Organize pages'), icon: h(Icons.Grid, { className: 'h-4 w-4' }), hue: 'orange', tasks: ['organize'], run: () => reveal('organize') },
            { id: 'rotate', label: l10n('workbench.ui.kit-rotate-pages-clockwise', 'Rotate pages clockwise'), icon: h(Icons.Rotate, { className: 'h-4 w-4' }), hue: 'teal', tasks: ['organize'], run: () => commands.run('pages.rotate') },
            { id: 'themes', label: l10n('workbench.ui.kit-both-themes', 'Both themes'), icon: h(Icons.Sun, { className: 'h-4 w-4' }), hue: 'pink', tasks: ['view'], run: () => reveal('themes') },
            { id: 'history', label: l10n('workbench.ui.kit-history', 'History'), icon: h(Icons.Clock, { className: 'h-4 w-4' }), hue: 'red', tasks: ['view'], run: () => setRightTab('history') }
        ] });

    const shown = SHAPES.filter(s => visible(s.id));
    const anchor = shape && visible(shape.id) ? (() => { const el = root.current?.querySelector(`[data-shape="${shape.id}"]`); const r = el?.getBoundingClientRect(); return r ? { top: r.top, left: r.left, width: r.width, height: r.height } : null; })() : null;
    const contextActions = [
        { id: 'duplicate', type: 'icon', label: l10n('workbench.ui.kit-duplicate', 'Duplicate'), glyph: h(Icons.Copy, { className: 'h-4 w-4' }), onSelect: duplicate },
        { id: 'arrange', type: 'dropdown', label: l10n('workbench.ui.kit-arrange', 'Arrange'), items: [{ value: 'front', label: l10n('workbench.ui.kit-bring-to-front', 'Bring to front'), onSelect: () => arrange('front') }, { value: 'back', label: l10n('workbench.ui.kit-send-to-back', 'Send to back'), onSelect: () => arrange('back') }] },
        { id: 'lock', type: 'toggle', label: l10n('workbench.ui.kit-lock', 'Lock'), glyph: h(KitIcon.Lock), active: !!findLayer(layers, pick)?.locked, onSelect: () => step(l10n('workbench.ui.kit-lock-layer', 'Lock layer'), mapLayers(layers, pick, l => ({ ...l, locked: !l.locked }))) },
        { id: 'hide', type: 'icon', label: l10n('workbench.ui.kit-hide', 'Hide'), glyph: h(KitIcon.EyeOff), onSelect: () => step(l10n('workbench.ui.kit-hide-layer', 'Hide layer'), mapLayers(layers, pick, l => ({ ...l, visible: false }))) },
        { id: 'delete', type: 'icon', label: l10n('workbench.ui.kit-delete', 'Delete'), glyph: h(KitIcon.Trash), destructive: true, onSelect: remove }
    ];

    const canvas = h('div', { className: 'flex h-full min-h-0 flex-col' },
        h(TaskTabs, { label: l10n('workbench.ui.kit-tasks', 'Tasks'), active: task, onChange: setTask, tabs: [{ id: 'edit', label: l10n('workbench.ui.kit-edit', 'Edit') }, { id: 'organize', label: l10n('workbench.ui.kit-organize', 'Organize') }, { id: 'view', label: l10n('workbench.ui.kit-view', 'View') }], end: h('button', { type: 'button', onClick: () => commands.setSearchOpen(true), className: 'border-line text-muted hover:text-text flex h-6 w-60 items-center gap-2 rounded-full border px-2.5 text-[11.5px]' }, h(KitIcon.Search, { size: 12 }), h('span', { className: 'flex-1 text-left' }, l10n('workbench.ui.kit-find-tools-and-commands', 'Find tools and commands')), h('kbd', { className: 'font-mono text-[10px]' }, 'Ctrl+K')) }),
        banner ? h(Banner, { action: { label: l10n('workbench.ui.kit-highlight-fields', 'Highlight fields'), run: () => setBanner(false) }, onDismiss: () => setBanner(false) }, l10n('workbench.ui.kit-this-document-has-13-form', 'This document has 13 form fields')) : null,
        h('div', { className: 'bg-bg relative min-h-0 flex-1 overflow-auto', 'data-kit-canvas': '', onScroll: () => setScrolled(n => n + 1), onPointerDown: e => { if (e.target === e.currentTarget) setPick(null); } },
            h('div', { className: 'relative mx-auto my-8 shadow-lg', style: { width: 1000 * scale, height: 560 * scale, background: '#1d2a33' }, 'data-artboard': '', onPointerDown: e => { if (e.target === e.currentTarget) setPick(null); } },
                shown.map(s => h('button', {
                    key: s.id, type: 'button', 'data-shape': s.id, 'aria-label': findLayer(layers, s.id)?.name ?? s.id, 'aria-pressed': pick === s.id,
                    onClick: () => { setPick(s.id); setSelected([s.id]); },
                    className: 'absolute', style: { left: s.x * scale, top: s.y * scale, width: s.w * scale, height: s.h * scale, background: s.id === 'sun' ? fill : s.fill, borderRadius: s.round ? '50%' : 2, outline: pick === s.id ? '1.5px solid hsl(var(--wb-brand))' : 'none', outlineOffset: 2 }
                }, s.kind === 'text' ? h('span', { className: 'block truncate px-2 text-left font-semibold', style: { fontSize: 40 * scale, lineHeight: `${64 * scale}px`, color: '#1d2a33' } }, findLayer(layers, 'title')?.name) : null))),
            h(SelectionPalette, { actions: contextActions, anchorRect: anchor && tool === 'move' ? anchor : null, editorId: 'studio-kit', selectionKind: 'shape', labelled: true, max: 4, onDismiss: () => setPick(null) }),
            h('section', { className: 'mx-auto max-w-[1000px] px-4 pb-6', 'data-kit-section': 'organize', 'aria-label': l10n('workbench.ui.kit-organize-pages', 'Organize pages') },
                h('h2', { className: 'text-text-soft mb-1 text-[12px] font-medium' }, l10n('workbench.ui.kit-organize-pages', 'Organize pages')),
                h('div', { className: 'border-line h-[300px] rounded-sm border' },
                    h(ThumbGrid, {
                        label: l10n('workbench.ui.kit-pages', 'Pages'), size: 96, selected: pagesPicked, onSelect: setPagesPicked,
                        selectionLabel: n => l10n('workbench.ui.kit-count-pages-selected', '{count, plural, one {# page selected} other {# pages selected}}', { count: n }),
                        onMove: (ids, index) => setPages(ps => { const moving = ps.filter(p => ids.includes(p.id)), rest = ps.filter(p => !ids.includes(p.id)), before = ps.slice(0, index).filter(p => !ids.includes(p.id)).length; rest.splice(before, 0, ...moving); return rest; }),
                        actions: [
                            { id: 'rotate', label: l10n('workbench.ui.kit-rotate', 'Rotate'), icon: h(Icons.Rotate, { className: 'h-3.5 w-3.5' }), run: () => commands.run('pages.rotate') },
                            { id: 'delete', label: l10n('workbench.ui.kit-delete', 'Delete'), icon: h(KitIcon.Trash), run: () => { setPages(ps => ps.filter(p => !pagesPicked.includes(p.id))); setPagesPicked([]); } }
                        ],
                        items: pages.map(p => ({ id: p.id, label: String(p.n), badge: p.turn ? `${p.turn}°` : null, thumb: h('span', { className: 'block w-full bg-white', style: { aspectRatio: '8.5 / 11', transform: `rotate(${p.turn ?? 0}deg) scale(${p.turn % 180 ? 0.77 : 1})` } }, h('span', { className: 'mx-[12%] mt-[14%] block h-[6%] w-[50%] bg-neutral-800' }), h('span', { className: 'mx-[12%] mt-[8%] block h-[40%] bg-neutral-200' })) }))
                    }))),
            h('section', { className: 'mx-auto max-w-[1000px] px-4 pb-8', 'data-kit-section': 'themes', 'aria-label': l10n('workbench.ui.kit-both-themes', 'Both themes') },
                h('h2', { className: 'text-text-soft mb-1 text-[12px] font-medium' }, l10n('workbench.ui.kit-both-themes', 'Both themes')),
                // i18n-ignore: theme ids, never shown
                h('div', { className: 'grid grid-cols-2 gap-3' }, ['dark', 'light'].map(theme => h('div', { key: theme, className: 'cagi-app border-line overflow-hidden rounded-sm border', style: THEMES[theme], 'data-theme-specimen': theme },
                    h('div', { className: 'bg-bg text-text flex h-[340px] flex-col' },
                        h('div', { className: 'cagi-toolrow' }, h(ToolStrip, { tools, active: tool, onChange: setTool, groups, bindKeys: false, foot: h(ColorSwatches, { foreground: colors.fg, background: colors.bg, onForeground: fg => setColors(c => ({ ...c, fg })), onBackground: bg => setColors(c => ({ ...c, bg })), bindKeys: false }) })),
                        h('div', { className: 'flex min-w-0 flex-1 flex-col' },
                            h(Inspector, {}, h(InspectorSection, { title: l10n('workbench.ui.kit-light', 'Light'), enabled: light.on, onEnabledChange: on => setLight(l => ({ ...l, on })) },
                                h(SliderRow, { label: l10n('workbench.ui.kit-exposure', 'Exposure'), value: light.exposure, onChange: exposure => setLight(l => ({ ...l, exposure })), min: -5, max: 5, step: 0.05, precision: 2, defaultValue: 0 }),
                                h(SliderRow, { label: l10n('workbench.ui.kit-contrast', 'Contrast'), value: light.contrast, onChange: contrast => setLight(l => ({ ...l, contrast })), min: -100, max: 100, defaultValue: 0 }))),
                            h('div', { className: 'flex min-h-0 flex-1' }, h(LayerList, { layers: layers.slice(0, 3), selected, onSelect: setSelected, onVisibleChange: (id, v) => step(v ? l10n('workbench.ui.kit-show-layer', 'Show layer') : l10n('workbench.ui.kit-hide-layer', 'Hide layer'), mapLayers(layers, id, l => ({ ...l, visible: v }))), label: l10n('workbench.ui.kit-layers', 'Layers') })),
                            h(StatusBar, { zoom: { value: zoom, onChange: setZoom }, facts: ['1000 × 560 px'] }))))))),
            h(Filmstrip, { label: l10n('workbench.ui.kit-filmstrip', 'Filmstrip'), active: frame, onActivate: setFrame, height: 56,
                onRate: (id, rating) => setFrames(fs => fs.map(f => f.id === id ? { ...f, rating } : f)),
                onFlag: (id, flag) => setFrames(fs => fs.map(f => f.id === id ? { ...f, flag } : f)),
                items: frames.map(f => ({ id: f.id, label: `IMG_0${f.n}`, rating: f.rating, flag: f.flag, thumb: h('span', { className: 'block h-full w-full', style: { background: `linear-gradient(160deg, ${f.fill}, #111)` } }) })) })),
        h(ToolSearch, { commands }));

    return h('div', { ref: root, className: 'relative flex h-full min-h-0 flex-col', 'data-studio-kit': '' },
        h(FocusFrame, {
            fileName: l10n('workbench.ui.kit-studio-kit', 'Studio kit'), kind: 'studio-kit', onExit: () => { },
            onUndo: undo, onRedo: redo, canUndo: history.past.length > 0, canRedo: history.future.length > 0,
            modes: tools, activeMode: tool, onModeChange: setTool, modeGroups: groups,
            modeFoot: h(ColorSwatches, { foreground: colors.fg, background: colors.bg, onForeground: fg => setColors(c => ({ ...c, fg })), onBackground: bg => setColors(c => ({ ...c, bg })), onSwap: () => setColors(c => ({ fg: c.bg, bg: c.fg })), onReset: () => setColors({ fg: '#1c1c1a', bg: '#ffffff' }) }),
            toolbar: options,
            leftPanels: [{ id: 'tools', label: l10n('workbench.ui.kit-all-tools', 'All tools'), icon: 'apps', content: hub }],
            right: rightTab === 'layers' ? layerPanel : rightTab === 'history' ? historyPanel : inspector,
            rightTabs, rightActiveTab: rightTab, onRightTabChange: setRightTab,
            status: h(StatusBar, {
                zoom: { value: zoom, onChange: setZoom, onFit: () => setZoom(0.75) },
                navigator: { index: page, count: 13, onChange: setPage, label: l10n('workbench.ui.kit-page', 'Page') },
                hints,
                facts: ['1000 × 560 px', 'RGB/8', l10n('workbench.ui.kit-count-layers', '{count, plural, one {# layer} other {# layers}}', { count: flat(layers).length })]
            }),
            agentFile: null
        }, canvas));
}


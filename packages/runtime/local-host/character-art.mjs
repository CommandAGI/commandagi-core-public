/**
 * The character_art tool of the local host's MCP (docs/organization.md § Glyphloom): what a picture, a camera's frame
 * or a 3D model shows, as text an agent reads in a thread or a terminal. One renderer
 * (packages/domain/world/character-art.js, Glyphloom's); the pixels come from
 *
 *   an image file      PNG, JPEG, WebP or GIF, decoded by 2d-core's decoders (the code sandbox's image-codec.js)
 *   a camera's stream  its Motion-JPEG file (video.mjpeg), or the stream's folder request_frame answers with: the frame
 *                      at `at` seconds from the stream's start, else the last whole frame
 *   a mesh             an STL or OBJ, or a 3D document in code tessellated by the 3D kernel (as threed_export writes
 *                      STL), drawn from a view by mesh-picture.js
 *
 * It only reads: no grant beyond reading the folder, and nothing is written.
 */
import path from 'node:path';
import { CHARSETS, COLORS, DITHERS, PRESETS, presetOptions, render, toAnimatedHtml, toAnsi, toHtml, toText } from '../../domain/world/character-art.js';
import { lookFromPrompt } from '../../domain/world/character-art-look.js';
import { parseOBJ, parseSTL } from '../../domain/world/geometry.js';
import { frameAt, frameTimes, parseMjpeg, sampledFrames } from '../../domain/world/mjpeg.js';
import { VIEWS, meshPicture } from '../../domain/world/mesh-picture.js';
import { sandboxModule } from './code.mjs';
import { meshStl } from './slicer.mjs';

const IMAGE = /\.(png|jpe?g|webp|gif)$/i, MJPEG = /\.mjpeg$/i, THREED = /\.3d\.(tsx|jsx|py|rs)$/i;
/** The most columns an answer has: a frame wider than this is no easier to read, and the answer grows as its square. */
const MAX_COLUMNS = 240;
/** The most frames a moving answer carries: an HTML of art is one answer, and it grows as the frames do. */
const MAX_MOVING_FRAMES = 60;
const FPS_RANGE = [1, 30];

const str = description => ({ type: 'string', description });
const num = description => ({ type: 'number', description });

export const CHARACTER_ART_TOOL = {
    name: 'character_art',
    description: 'See a picture as text: an image file (PNG, JPEG, WebP, GIF), a camera stream\'s frame (its video.mjpeg, or the stream folder request_frame answers with; at: seconds from its start, else the last frame) or a 3D model (an STL, an OBJ, or a 3D document in code, tessellated by the 3D kernel and drawn from view) as character art: a grid of characters whose ink follows the picture\'s light. A preset names one of Glyphloom\'s six looks (phosphor, newsprint, braille-ink, mosaic, neon, binary), as the studio\'s gallery does. format text (default) to read it or post it in a thread; ansi for a terminal, with colour; html for one self-contained file, with Glyphloom\'s post effects (scanlines, bloom, halftone, vignette, crt, grain); moving-html for a stream\'s motion as one file that plays by CSS alone. Reads only.',
    inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['path'],
        properties: {
            path: str('the picture: an image, a video.mjpeg or its stream folder, an .stl, an .obj or a .3d.tsx (.3d.py, .3d.rs): an address, or a path in the folder'),
            at: num('a stream: the frame showing at this second from its start (default: the last whole frame)'),
            view: { type: 'string', enum: Object.keys(VIEWS), description: 'a model: where it is seen from (default iso)' },
            prompt: str('a look in words ("neon rain at midnight", "newsprint"): picks the options its words name, with no model and no network, and any option you name beside it wins; the answer echoes the options it used. Not with preset'),
            preset: { type: 'string', enum: PRESETS.map(p => p.id), description: `one of Glyphloom's presets, as the studio's gallery shows it (${PRESETS.map(p => `${p.id}: ${p.about.replace(/\.$/, '')}`).join('; ')}); an option given beside it wins` },
            columns: num(`the width in characters (default 80, at most ${MAX_COLUMNS})`),
            charset: { type: 'string', enum: [...Object.keys(CHARSETS), 'custom'], description: 'the characters: a ramp from the least ink to the most (simple, detailed, blocks, binary), braille dots, or custom' },
            custom: str('charset custom: your characters, from the least ink to the most'),
            dither: { type: 'string', enum: DITHERS, description: 'spread each cell\'s rounding error (default none)' },
            color: { type: 'string', enum: COLORS, description: 'each cell\'s colour in the ansi and html formats (default none; ansi: ansi256)' },
            colorTarget: { type: 'string', enum: ['fg', 'bg'], description: 'a colour: on the character (fg, default) or on the cell behind it (bg)' },
            paper: { type: 'string', enum: ['dark', 'light'], description: 'dark: light ink, as a terminal shows it (default); light: dark ink' },
            invert: { type: 'boolean', description: 'swap ink and paper' },
            brightness: num('-1 … 1 (default 0)'),
            contrast: num('0 … 3 (default 1)'),
            gamma: num('0.2 … 3 (default 1)'),
            charAspect: num('a cell\'s width over its height (default 0.5)'),
            scanlines: num('html and moving-html: dark lines across the art, 0 … 1 (default 0)'),
            bloom: num('html and moving-html: the ink glows into the paper around it, 0 … 1 (default 0)'),
            halftone: num('html and moving-html: each cell seen through a round dot, 0 … 1 (default 0)'),
            vignette: num('html and moving-html: the edges darken toward the frame, 0 … 1 (default 0)'),
            crt: num('html and moving-html: a curved-glass screen — rounded corners, edge shadow, a slight tilt — 0 … 1 (default 0)'),
            grain: num('html and moving-html: film grain over the whole picture, 0 … 1 (default 0)'),
            fps: num(`format moving-html: frames a second, ${FPS_RANGE[0]} … ${FPS_RANGE[1]} (default 10)`),
            format: { type: 'string', enum: ['text', 'ansi', 'html', 'moving-html'], description: 'text (default), ansi, html, or moving-html for a stream\'s motion' },
        },
    },
};

const refusal = (message, status = 400) => Object.assign(Error(message), { status });

/** 2d-core's decoders, from the code sandbox (pnpm workbench:bundle). */
async function imageCodec() {
    return sandboxModule('image-codec.js').catch(e => {
        throw Error(`the image decoders are not built here (pnpm workbench:bundle): ${e.message}`);
    });
}

async function decoded(bytes, what) {
    const { decodeRgba, DECODED_FORMATS } = await imageCodec();
    const image = decodeRgba(new Uint8Array(bytes));
    if (!image)
        throw refusal(`${what} is not an image read here (${DECODED_FORMATS} are)`, 415);
    return image;
}

/**
 * The tool's handler. `io`: { named(ref) → address, bytesAt(address) → bytes | null, mesh3d(address) → STL bytes (a
 * 3D document tessellated by the kernel) }.
 */
export function characterArt(io) {
    return async function character_art(args = {}) {
        const { path: rel, at, view = 'iso', format = 'text', fps: fpsArg, preset: presetId, prompt, folder: _folder, ...asked } = args;
        if (typeof rel !== 'string' || !rel)
            throw refusal('path is the picture: an image, a video.mjpeg or its stream folder, an .stl, an .obj or a .3d.tsx');
        if (!['text', 'ansi', 'html', 'moving-html'].includes(format))
            throw refusal(`format is text, ansi, html or moving-html, not ${format}`);
        if (prompt !== undefined && typeof prompt !== 'string')
            throw refusal('prompt is a look in words: "neon rain at midnight"');
        if (prompt !== undefined && presetId !== undefined)
            throw refusal('name a preset or a prompt, not both');
        let look = null;
        if (prompt !== undefined) {
            try {
                look = lookFromPrompt(prompt);
            }
            catch (e) {
                throw refusal(e.message);
            }
        }
        const preset = look ? look.options : presetId === undefined ? {} : presetOptions(presetId);
        if (preset === null)
            throw refusal(`preset is one of ${PRESETS.map(p => p.id).join(', ')}, not ${presetId}`);
        let a = io.named(rel), bytes = THREED.test(a) ? null : await io.bytesAt(a);
        // A stream's folder: its one media file.
        if (bytes === null && !THREED.test(a) && !MJPEG.test(a)) {
            const media = `${a.replace(/\/+$/, '')}/video.mjpeg`;
            const inside = await io.bytesAt(media);
            if (inside !== null)
                a = media, bytes = inside;
        }
        if (bytes === null && !THREED.test(a))
            throw refusal(`${a} does not exist`, 404);
        const given = Object.fromEntries(Object.entries(asked).filter(([, v]) => v !== undefined));
        const columns = Math.max(1, Math.min(MAX_COLUMNS, Math.round(Number(given.columns ?? preset.columns) || 80)));
        const color = given.color ?? preset.color ?? (format === 'ansi' ? 'ansi256' : 'none');
        // A preset is the starting point; an option the caller gives beside it wins.
        const options = { ...preset, ...given, columns, color };
        // A stream's motion: each chosen frame rendered with the same options, in one file that plays by CSS alone.
        if (format === 'moving-html') {
            if (!MJPEG.test(a))
                throw refusal(`${a} is one picture: moving-html is a stream's motion (a video.mjpeg, or its stream folder)`);
            const { frames } = parseMjpeg(bytes);
            if (frames.length < 2)
                throw refusal(`${a} has ${frames.length} whole frame(s): moving art needs a stream of at least two`, 409);
            const fps = Math.max(FPS_RANGE[0], Math.min(FPS_RANGE[1], Math.round(Number(fpsArg) || 10)));
            const { times, stamped } = frameTimes(frames);
            const picked = sampledFrames(frames, times, { fps, limit: MAX_MOVING_FRAMES, stamped });
            const grids = [];
            let last = null;
            for (const index of picked) {
                const f = frames[index];
                last = await decoded(bytes.subarray(f.offset, f.offset + f.length), `frame ${index} of ${a}`);
                grids.push(render(last, options));
            }
            return {
                file: a,
                ...(presetId === undefined ? {} : { preset: presetId }),
                ...(look ? { look: { prompt: look.prompt, words: look.words, options: grids[0].options } } : {}),
                source: { kind: 'moving', frames: grids.length, streamFrames: frames.length, fps, width: last.width, height: last.height, ...(stamped ? {} : { stamped: false }) },
                columns: grids[0].columns,
                rows: grids[0].rows,
                'moving-html': toAnimatedHtml(grids, { title: path.posix.basename(a), fps }),
            };
        }
        let image, source;
        if (MJPEG.test(a)) {
            const { frames } = parseMjpeg(bytes);
            if (!frames.length)
                throw refusal(`${a} has no whole frame yet`, 404);
            const { times, stamped } = frameTimes(frames);
            const index = at === undefined ? frames.length - 1 : Math.max(0, frameAt(times, Number(at)));
            const f = frames[index];
            image = await decoded(bytes.subarray(f.offset, f.offset + f.length), `frame ${index} of ${a}`);
            source = { kind: 'frame', frame: index, frames: frames.length, ...(stamped ? { t: f.t, second: times[index] } : { stamped: false }) };
        }
        else if (IMAGE.test(a)) {
            image = await decoded(bytes, a);
            source = { kind: 'image' };
        }
        else if (/\.(stl|obj)$/i.test(a) || THREED.test(a)) {
            if (!VIEWS[view])
                throw refusal(`view is one of ${Object.keys(VIEWS).join(', ')}, not ${view}`);
            const mesh = /\.obj$/i.test(a) ? parseOBJ(Buffer.from(bytes).toString('utf8')) : parseSTL(new Uint8Array(THREED.test(a) ? await io.mesh3d(a) : bytes));
            image = meshPicture(mesh, { width: 640, height: 480, view });
            source = { kind: 'model', view, triangles: mesh.positions.length / 9 };
        }
        else
            throw refusal(`${a} is not a picture read here: an image (.png, .jpg, .webp, .gif), a stream's video.mjpeg, an .stl, an .obj or a 3D document in code`, 415);
        const grid = render(image, options);
        const art = format === 'ansi' ? toAnsi(grid) : format === 'html' ? toHtml(grid, { title: path.posix.basename(a) }) : toText(grid);
        return { file: a, ...(presetId === undefined ? {} : { preset: presetId }), ...(look ? { look: { prompt: look.prompt, words: look.words, options: grid.options } } : {}), source: { ...source, width: image.width, height: image.height }, columns: grid.columns, rows: grid.rows, [format]: art };
    };
}

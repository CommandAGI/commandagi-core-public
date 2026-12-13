/**
 * `commandagi music render | describe | perform | analyze | compare | separate | reconstruct`: a song in code as sound,
 * sound as numbers, a recording's stems, and a recording as a song in code, on this computer with no editor open and no network
 * (docs/music.md § the commands).
 *
 * Each command is an operation of the music app (packages/applets/music/src/operations.ts: `renderAudio`, `describe`,
 * `perform`, `analyze`, `compare`, `separate`, `reconstruct`): the same declaration and the same code as the MCP tool
 * `music_<id>`, run in this command's own process, so a render is as long as the song and a reconstruction may take
 * its minutes. The answer is JSON on standard output; a short line
 * for a person is on standard error. The exit code is 1 when the operation is refused or fails.
 *
 * A song is a `.mus.tsx`, `.mus.py` or `.mus.rs`. A sound is a WAV file, or a compressed file (`.mp3`, `.flac`, `.ogg`,
 * `.m4a` …) decoded by `ffmpeg` when it is on the PATH; without it the file is refused by name. The sound kernel
 * itself reads WAV only and has no dependency.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sandboxModule, hostRunner, folderReader } from './code.mjs';
import { namedFile, namedPaths } from './paths.mjs';
import { instrumentBytes, instrumentPath, instrumentsAtHand } from './music-instruments.mjs';

const SONG = /\.mus\.(?:[jt]sx|py|rs)$/i;
export const MUSIC_USAGE = [
    'commandagi music render <song> [--out file.wav] [--stems] [--from s] [--to s] [--lufs n] [--sample-rate 44100|48000|96000] [--bit-depth 16|24|32]',
    'commandagi music describe <song> [--counterpoint strict|voice-leading|none]',
    'commandagi music perform <song> [--full]',
    'commandagi music analyze <sound | song> [--full]',
    'commandagi music compare <target> <attempt> [--rows n]     each a sound file, or a song (rendered first)',
    'commandagi music separate <sound> [--out folder] [--stems voice,drums,bass,other] [--method model|quick|classical]',
    'commandagi music reconstruct <sound> [--out Song.mus.tsx] [--passes n] [--residual full|none] [--instruments presets|nearest|song] [--stems-from mix.wav]',
].join('\n');

/** Flags that take no value. */
const SWITCHES = new Set(['stems', 'full']);
const NUMBERS = new Set(['from', 'to', 'lufs', 'sample-rate', 'bit-depth', 'rows', 'passes']);
const camel = flag => flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/** A command line's flags and the paths it names. A flag this command does not have is refused by name. `valued`
 *  names the flags that take a value here though another command has them as switches (separate's --stems). */
function read(argv, allowed, valued = []) {
    const flags = {}, paths = [];
    for (let i = 0; i < argv.length; i++) {
        const m = /^--(.+)$/.exec(argv[i]);
        if (!m) {
            paths.push(argv[i]);
            continue;
        }
        if (!allowed.includes(m[1]))
            throw Error(`--${m[1]} is not a flag of this command (${allowed.map(f => `--${f}`).join(', ') || 'it has none'})`);
        if (SWITCHES.has(m[1]) && !valued.includes(m[1])) {
            flags[camel(m[1])] = true;
            continue;
        }
        const raw = argv[++i];
        if (raw === undefined)
            throw Error(`--${m[1]} needs a value`);
        if (NUMBERS.has(m[1]) && !Number.isFinite(Number(raw)))
            throw Error(`--${m[1]} is a number, not ${raw}`);
        flags[camel(m[1])] = NUMBERS.has(m[1]) ? Number(raw) : raw;
    }
    return { flags, paths };
}

const isWav = bytes => bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WAVE';

/**
 * A sound file as WAV bytes: a WAV as it is, anything else through `ffmpeg` (32-bit float, its own rate and
 * channels). No ffmpeg: the refusal names the file and the tool. `run` is `execFile` (a test gives its own).
 */
export async function wavBytes(file, { run = execFile, ffmpeg = 'ffmpeg' } = {}) {
    const bytes = await readFile(file).catch(e => { throw e.code === 'ENOENT' ? Error(`${file} does not exist`) : e; });
    if (isWav(bytes))
        return bytes;
    return new Promise((resolve, reject) => {
        run(ffmpeg, ['-v', 'error', '-nostdin', '-i', file, '-vn', '-f', 'wav', '-acodec', 'pcm_f32le', '-'], { encoding: 'buffer', maxBuffer: 2 ** 31 - 1 }, (err, stdout, stderr) => {
            if (err?.code === 'ENOENT')
                return reject(Error(`${path.basename(file)} is not a WAV file, and reading it needs ffmpeg, which is not on the PATH. Install ffmpeg, or give a .wav file`));
            if (err || !isWav(stdout))
                return reject(Error(`ffmpeg could not read ${path.basename(file)} as sound: ${String(stderr || err?.message || 'no sound in it').trim().split('\n').pop()}`));
            resolve(stdout);
        });
    });
}

const optionalSeparationImport = async (subpath) => {
    const dir = process.env.COMMANDAGI_SEPARATION_MODEL_DIR;
    const target = dir ? pathToFileURL(path.resolve(dir, subpath)).href : ['..', 'separation-model', subpath].join('/');
    return import(target).catch(() => null);
};

/**
 * The voice separation model for `separate` and a render with `voiceRemove` or `voiceIsolate`: onnxruntime-node over
 * the optional separation model package (fetched once, 79 MB), loaded at its first read. None where the
 * package is not here (open-core or npm package installs): the voice is then separated by the classical method,
 * and the answer says so.
 */
let loadedModel = null;
export async function separationModelHere(say = msg => process.stderr.write(`${msg}\n`)) {
    const here = await optionalSeparationImport('node.mjs');
    if (!here?.nodeVoiceModel)
        return null;
    return async (magnitudes, frames) => {
        loadedModel ??= (async () => {
            const mod = await optionalSeparationImport('model.mjs');
            if (mod?.separationModel)
                await mod.separationModel(undefined, { fetch: false }).catch(() => say('fetching the voice separation model once (79 MB)'));
            return here.nodeVoiceModel({ threads: 2 });
        })();
        return (await loadedModel)(magnitudes, frames);
    };
}

/**
 * The four-stem model for `separate` and `reconstruct` (optional separation model `STEMS_MODEL`, fetched
 * once, 157 MB), loaded at its first read. None where the package is not here: the drums, the bass and the rest are
 * then split by the classical method.
 */
let loadedStems = null;
export async function stemsModelHere(say = msg => process.stderr.write(`${msg}\n`)) {
    const here = await optionalSeparationImport('node.mjs');
    if (!here?.nodeStemsModel)
        return null;
    const meta = await optionalSeparationImport('src/model.js');
    const STEMS_MODEL = meta?.STEMS_MODEL;
    if (!STEMS_MODEL)
        return null;
    return {
        stems: STEMS_MODEL.stems,
        async read(magnitudes, frames) {
            loadedStems ??= (async () => {
                const mod = await optionalSeparationImport('model.mjs');
                if (mod?.separationModel)
                    await mod.separationModel(undefined, { fetch: false, model: STEMS_MODEL }).catch(() => say('fetching the four-stem separation model once (157 MB)'));
                return here.nodeStemsModel({ threads: 2 });
            })();
            return (await loadedStems).read(magnitudes, frames);
        },
    };
}

async function tools() {
    try {
        const t = await sandboxModule('operation-tools.js');
        if (typeof t.runMusicOperation !== 'function')
            throw Error('it has no music operations');
        return t;
    }
    catch (e) {
        throw Error(`the operation tools are not built here (pnpm workbench:bundle): ${e.message}`);
    }
}

/**
 * Run one music operation as a command. `song` is the song file it is about (or none: sounds alone); `sounds` maps a
 * name the operation asks for to bytes already in hand (a song rendered for a comparison).
 */
async function operate(id, song, args, folder, sounds = new Map(), instruments = process.env) {
    const t = await tools();
    const here = song ? namedFile(song, folder) : null;
    const base = here?.base ?? path.resolve(folder ?? '.');
    const dir = here ? path.join(base, ...here.rel.split('/').slice(0, -1)) : base;
    if (here)
        t.useHost(hostRunner(folderReader(base, dir), dir));
    const io = {
        read: folderReader(base, dir, { bytes: true }),
        siblings: async () => [],
        list: async () => [],
        files: async () => [],
        // A sound is read where the command names it: beside the song, or from the folder the command runs in. A
        // sample set's recording is named by its address, and read from this computer's sets (or fetched once).
        sound: async rel => sounds.get(rel) ?? (instrumentPath(rel) ? instrumentBytes(rel, { env: instruments }) : wavBytes(path.resolve(dir, rel))),
        // A reconstruction tries the sample sets that are on this computer.
        ...(id === 'reconstruct' ? { sampleSets: () => instrumentsAtHand(instruments) } : {}),
        unbounded: true,
        ...((model) => (model ? { model } : {}))(await separationModelHere()),
        ...((stemsModel) => (stemsModel ? { stemsModel } : {}))(await stemsModelHere()),
    };
    const file = here ? { name: here.rel.split('/').pop(), bytes: await readFile(here.abs).catch(() => { throw Error(`${song} does not exist`); }) } : null;
    const out = await t.runMusicOperation(id, file, { ...(here ? { path: here.rel } : {}), ...args }, io);
    if (out.error)
        throw Error(typeof out.result?.error === 'string' ? `${out.result.error}${out.result.detail?.message ? `: ${out.result.detail.message}` : ''}` : JSON.stringify(out.result));
    return { result: out.result, writes: out.writes ?? [], dir };
}

const need = (paths, n, usage) => {
    if (paths.length !== n)
        throw Error(usage);
    return paths;
};
const songOnly = (file, verb) => {
    if (!SONG.test(file))
        throw Error(`${file} is not a song in code (.mus.tsx, .mus.py, .mus.rs): music ${verb} takes a song`);
    return file;
};
const usageOf = verb => MUSIC_USAGE.split('\n').find(l => l.startsWith(`commandagi music ${verb} `));

/** A song's render as WAV bytes in memory (32-bit float), for a comparison or an analysis. */
async function rendered(song, folder, instruments) {
    const { writes } = await operate('renderAudio', song, { bitDepth: 32 }, folder, undefined, instruments);
    return Buffer.from(writes[0].bytes);
}

/** `commandagi music <verb> …` → its answer (also written as JSON). `say` gets the line for a person. `instruments`
 *  is the environment the sample sets are found by (music-instruments.mjs; a test gives its own). */
export async function musicCli(argv, { write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), say = line => process.stderr.write(`${line}\n`), instruments = process.env } = {}) {
    const [verb, ...rest] = argv;
    const folderAt = rest.indexOf('--folder');
    const folder = folderAt >= 0 ? rest[folderAt + 1] : undefined;
    const line = folderAt >= 0 ? rest.filter((_, i) => i !== folderAt && i !== folderAt + 1) : rest;
    let answer;
    if (verb === 'render') {
        const { flags, paths } = read(line, ['out', 'stems', 'from', 'to', 'lufs', 'sample-rate', 'bit-depth']);
        const [song] = need(paths, 1, usageOf('render'));
        const { out, ...args } = flags;
        const { result, writes, dir } = await operate('renderAudio', songOnly(song, 'render'), args, folder, undefined, instruments);
        // The mix goes where --out says (default: beside the song, under its name); each stem beside the mix.
        const main = path.resolve(out ?? path.join(dir, writes[0].path));
        const stem = main.replace(/\.wav$/i, '');
        const written = [];
        for (const [i, w] of writes.entries()) {
            const to = i === 0 ? main : `${stem}${w.path.slice(writes[0].path.replace(/\.wav$/i, '').length)}`;
            await mkdir(path.dirname(to), { recursive: true });
            await writeFile(to, w.bytes);
            written.push(to);
        }
        const { file: _file, contentType: _type, tracks: _tracks, stems, ...facts } = result;
        answer = { file: written[0], ...facts, ...(stems ? { stems: written.slice(1) } : {}) };
        say(`rendered ${path.basename(written[0])}: ${facts.seconds} s, ${facts.lufs} LUFS, ${facts.truePeakDb} dBTP${written.length > 1 ? `, ${written.length - 1} stems` : ''}`);
    }
    else if (verb === 'describe' || verb === 'perform') {
        const { flags, paths } = read(line, verb === 'describe' ? ['counterpoint'] : ['full']);
        const [song] = need(paths, 1, usageOf(verb));
        answer = (await operate(verb, songOnly(song, verb), flags, folder, undefined, instruments)).result;
        say(verb === 'describe' ? answer.text.split('\n')[0] : `${answer.parts.length} parts, ${Math.round(answer.duration * 100) / 100} s`);
    }
    else if (verb === 'analyze') {
        const { flags, paths } = read(line, ['full']);
        const [named] = need(paths, 1, usageOf('analyze'));
        // A song is rendered and its render analyzed; a sound is read as it is.
        answer = SONG.test(named) ? (await operate('analyze', named, flags, folder, undefined, instruments)).result : (await operate('analyze', null, { ...flags, sound: named }, folder, undefined, instruments)).result;
        say(`${answer.of}: ${answer.duration} s, ${answer.tempo.bpm} bpm, ${answer.key.name}, ${answer.loudness.lufs} LUFS`);
    }
    else if (verb === 'compare') {
        const { flags, paths } = read(line, ['rows']);
        const [target, attempt] = need(paths, 2, usageOf('compare'));
        const sounds = new Map();
        for (const side of [target, attempt])
            if (SONG.test(side))
                sounds.set(side, await rendered(side, folder, instruments));
        answer = (await operate('compare', null, { ...flags, target, attempt }, folder, sounds, instruments)).result;
        say(`distance ${Math.round(answer.distance * 1000) / 1000}, as a listener hears it ${Math.round(answer.heard.ear.distance * 1000) / 1000} (traits ${Math.round(answer.heard.ear.traits * 1000) / 1000}, edges ${answer.heard.ear.edges}; width ${answer.heard.width.attempt} against ${answer.heard.width.target}) (${answer.attempt} against ${answer.target}); ${answer.table.length} rows`);
    }
    else if (verb === 'separate') {
        const { flags, paths } = read(line, ['out', 'stems', 'method'], ['stems']);
        const [sound] = need(paths, 1, usageOf('separate'));
        const stems = flags.stems === undefined ? undefined : String(flags.stems).split(',').map(s => s.trim()).filter(Boolean);
        const { result, writes } = await operate('separate', null, { sound, ...(stems ? { stems } : {}), ...(flags.method ? { method: flags.method } : {}) }, folder);
        // The stems go into the folder --out names (default: beside the sound), as <sound>.<stem>.wav.
        const into = path.resolve(flags.out ?? path.dirname(path.resolve(folder ?? '.', sound)));
        await mkdir(into, { recursive: true });
        const files = {};
        for (const w of writes) {
            const file = path.join(into, w.path);
            await writeFile(file, w.bytes);
            files[w.path] = file;
        }
        answer = { ...result, stems: result.stems.map(s => ({ ...s, file: files[s.file] })) };
        say(`separated ${path.basename(sound)} (${result.seconds} s, ${result.method}): ${answer.stems.map(s => `${s.stem} ${s.levelDb ?? '-inf'} dB`).join(', ')}, into ${into}`);
    }
    else if (verb === 'reconstruct') {
        const { flags, paths } = read(line, ['out', 'passes', 'residual', 'instruments', 'stems-from']);
        const [sound] = need(paths, 1, usageOf('reconstruct'));
        const { out, ...args } = flags;
        if (out !== undefined && !/\.mus\.[jt]sx$/i.test(out))
            throw Error(`--out names the song that is written, a .mus.tsx file, not ${out}`);
        // The song is written where --out says (default: beside the sound, under its name), its sound files beside it.
        const to = path.resolve(out ?? path.resolve(folder ?? '.', sound).replace(/\.[^./\\]+$/, '.mus.tsx'));
        const name = path.basename(to).replace(/\.mus\.[jt]sx$/i, '');
        const { result, writes } = await operate('reconstruct', null, { ...args, sound, out: name }, folder, undefined, instruments);
        await mkdir(path.dirname(to), { recursive: true });
        const written = [];
        for (const w of writes) {
            const file = path.join(path.dirname(to), w.path === `${name}.mus.tsx` ? path.basename(to) : w.path);
            // A song's own instruments are files in folders beside it (`<name>.instruments/<set>/`).
            await mkdir(path.dirname(file), { recursive: true });
            await writeFile(file, w.bytes);
            written.push(file);
        }
        const { song: _song, files: _files, ...facts } = result;
        answer = { song: written[0], files: written.slice(1), ...facts };
        say(`reconstructed ${path.basename(written[0])}: sound distance ${Math.round(facts.soundDistance * 1000) / 1000}, ${Math.round(facts.explained * 100)}% explained by ${facts.tracks.reduce((n, t) => n + t.notes, 0)} notes in ${facts.tracks.length} parts; ${facts.declared.key}, ${facts.declared.tempo} bpm, ${facts.declared.bars} bars; ${facts.passes} passes kept; ${facts.tracks.map(t => `${t.name} ${t.instrument} (${t.family}${String(t.instrument).startsWith('own:') ? `, made from the recording's own notes${(p => p ? `: ${p.own.distance ?? '-'} from the part's own sound, ${p.library.distance ?? '-'} with ${p.library.instrument}` : '')(facts.own?.parts.find(x => x.name === t.name))}` : t.chosen ? `${t.chosen.screened.some(c => c.preset === t.instrument) ? `, ${t.chosen.screened.find(c => c.preset === t.instrument).score} dB from the part` : ''}, notes ${t.chosen.presetDistance} with it, ${t.chosen.additiveDistance} with the fitted partials` : t.tried ? `, ${Object.entries(t.tried).map(([k, v]) => `${k} ${v}`).join(' ')}` : ''})`).join('; ')}`);
    }
    else
        throw Error(MUSIC_USAGE);
    write(answer);
    return answer;
}

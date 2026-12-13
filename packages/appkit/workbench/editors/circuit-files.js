/**
 * A circuit is code (docs/formats.md "circuits"): a schematic `<stem>.sch.<language>` and a board
 * `<stem>.pcb.<language>` (TSX, JSX, Python or Rust; the two need not share one) that names its schematic by relative
 * path (`<board schematic="<stem>.sch.tsx" …>`, `board(…, schematic="…")`, `board([…]).schematic("…")`). Renaming one
 * renames the circuit: the board that names the schematic of its stem goes with it, and its reference is rewritten in
 * the board's text, nothing else in it.
 */
import { resolveRelative } from '../apps.js';
import { l10n } from '../i18n.js';
import { CODE_EXTENSIONS } from '../../../domain/world/catalogs.js';

/** [ending, half, language] */
export const CIRCUIT_FILE = new RegExp(`\\.(sch|pcb)\\.(${CODE_EXTENSIONS.join('|')})$`, 'i');
/**
 * The board's `schematic` attribute, when it is a plain string: [match, before, quote, value], in the board's
 * language. Only the board takes `schematic`, so in Python and Rust the attribute names it.
 */
const SCHEMATIC_REF = {
    tsx: /(<board\b[^>]*?\bschematic=)(["'])([^"'\n]*)\2/,
    py: /(\bschematic\s*=\s*)(["'])([^"'\n]*)\2/,
    rs: /(\.schematic\(\s*)(")([^"\n]*)"/,
};
/** The board's `schematic` written as something other than a plain string. */
const SCHEMATIC_CODE = { tsx: /<board\b[^>]*\bschematic=/, py: /\bschematic\s*=/, rs: /\.schematic\(/ };
const languageOf = path => { const x = CIRCUIT_FILE.exec(path)[2].toLowerCase(); return x === 'jsx' ? 'tsx' : x; };
const decode = bytes => new TextDecoder().decode(bytes);
const exists = (source, path) => source.read(path).then(() => true, () => false);

/** The relative path from the folder of project path `from` to project path `to`. Pure. */
export function relativeTo(from, to) {
    const a = from.split('/').slice(0, -1), b = to.split('/');
    let i = 0;
    while (i < a.length && i < b.length - 1 && a[i] === b[i])
        i++;
    return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/** `dir/Name.sch.tsx` → `dir/Name`. */
const stemOf = path => path.replace(CIRCUIT_FILE, '');

/**
 * Rename a circuit file. `from` and `to` are project paths of the opened file; `source` must read, rename and write.
 * The schematic and the board of one stem are renamed together when the board names that schematic, and the board's
 * `schematic` is rewritten (the version read before the move, so a change made elsewhere in between is refused, never
 * overwritten). A board whose `schematic` is not a plain string is refused. Refuses a changed ending and an existing
 * destination; then nothing moves.
 */
export async function renameCircuit(source, from, to) {
    const m = CIRCUIT_FILE.exec(from), n = CIRCUIT_FILE.exec(to);
    if (!m || !n || m[1].toLowerCase() !== n[1].toLowerCase() || m[2].toLowerCase() !== n[2].toLowerCase())
        throw Error(l10n('workbench.ui.a-value-keeps-its-ending', 'A {value} keeps its {ending} ending', { value: m?.[1]?.toLowerCase() === 'pcb' ? l10n('workbench.ui.board', 'Board') : l10n('workbench.ui.schematic', 'Schematic'), ending: m ? m[0] : '.sch.tsx' }));
    const isBoard = m[1].toLowerCase() === 'pcb';
    // The board of the circuit: the opened file, or the board of the schematic's stem beside it.
    let board = null;
    if (isBoard)
        board = from;
    else {
        for (const ext of CODE_EXTENSIONS) {
            const candidate = `${stemOf(from)}.pcb.${ext}`;
            if (await exists(source, candidate)) {
                board = candidate;
                break;
            }
        }
    }
    const boardRead = board ? await source.read(board).catch(() => null) : null;
    const boardText = boardRead ? decode(boardRead.bytes) : null;
    const language = board ? languageOf(board) : null;
    const ref = boardText ? SCHEMATIC_REF[language].exec(boardText) : null;
    if (isBoard && boardText && !ref && SCHEMATIC_CODE[language].test(boardText))
        throw Error(l10n('workbench.ui.the-board-names-its-schematic-by-an-expression', "The board's schematic is not a plain path; rename it in the code"));
    const schematic = ref && board ? resolveRelative(board, ref[3]) : null;
    // A pair: the board names the schematic of its own stem.
    const paired = !!schematic && stemOf(schematic) === stemOf(board);
    if (!isBoard && !paired) {
        if (await exists(source, to))
            throw Error(l10n('workbench.ui.target-already-exists', '{target} already exists', { target: to }));
        await source.rename(from, to);
        return { renamed: [to] };
    }
    const newBoard = isBoard ? to : `${stemOf(to)}.pcb.${CIRCUIT_FILE.exec(board)[2]}`;
    const newSchematic = paired ? `${stemOf(newBoard)}.sch.${CIRCUIT_FILE.exec(schematic)[2]}` : null;
    for (const target of [newBoard, newSchematic])
        if (target && target !== board && target !== schematic && await exists(source, target))
            throw Error(l10n('workbench.ui.target-already-exists', '{target} already exists', { target }));
    if (newBoard !== board)
        await source.rename(board, newBoard);
    if (newSchematic && newSchematic !== schematic)
        await source.rename(schematic, newSchematic);
    if (newSchematic) {
        const text = boardText.replace(SCHEMATIC_REF[language], (_, before, q) => `${before}${q}${relativeTo(newBoard, newSchematic)}${q}`);
        if (text !== boardText)
            await source.write(newBoard, new TextEncoder().encode(text), { expect: boardRead.version ?? null });
    }
    return { renamed: [newBoard, ...(newSchematic ? [newSchematic] : [])] };
}

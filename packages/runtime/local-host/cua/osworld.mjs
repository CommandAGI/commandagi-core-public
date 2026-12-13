/**
 * OSWorld as a computer for the harnesses (docs/research/computer-use-benchmarks.md § OSWorld-Verified). The contract's
 * `computer` over scripts/workbench/osworld-bridge.py (OSWorld's DesktopEnv on commandagi-eval-1, through an ssh tunnel):
 * `screenshot`, `act` (the verbs the baseline and the router send, as pyautogui in the VM), `shell` (a bash script in
 * the VM) and an `observe` that has no accessibility tree and says so. A bridge reply never says the state was reached;
 * OSWorld's own checker (`evaluate`) is the verdict.
 */
import { createHash } from 'node:crypto';

const q = (s) => JSON.stringify(String(s));
const KEYS = { return: 'enter', esc: 'esc', escape: 'esc', page_up: 'pageup', page_down: 'pagedown', super: 'win', del: 'delete', backspace: 'backspace' };
const keyOf = (k) => { const s = String(k).toLowerCase(); return KEYS[s] ?? s; };

/** One computer-use action → the python the VM runs, or null for a verb it has no mapping for. */
export function codeOf(a) {
    const at = Number.isFinite(a.x) ? `${Math.round(a.x)}, ${Math.round(a.y)}` : '';
    const hold = (a.mods ?? '').split('+').filter(Boolean).map(keyOf);
    const wrap = (body) => hold.length ? `${hold.map((k) => `pyautogui.keyDown(${q(k)})`).join('; ')}; ${body}; ${hold.reverse().map((k) => `pyautogui.keyUp(${q(k)})`).join('; ')}` : body;
    switch (a.verb) {
        case 'click': return wrap(`pyautogui.click(${at})`);
        case 'double_click': return wrap(`pyautogui.doubleClick(${at})`);
        case 'triple_click': return wrap(`pyautogui.tripleClick(${at})`);
        case 'right_click': return wrap(`pyautogui.rightClick(${at})`);
        case 'middle_click': return wrap(`pyautogui.middleClick(${at})`);
        case 'move': return `pyautogui.moveTo(${at})`;
        case 'drag': return wrap(`pyautogui.moveTo(${Math.round(a.x)}, ${Math.round(a.y)}); pyautogui.dragTo(${Math.round(a.toX)}, ${Math.round(a.toY)}, duration=0.6, button='left')`);
        case 'scroll': return `${at ? `pyautogui.moveTo(${at}); ` : ''}${a.dy ? `pyautogui.scroll(${-Math.round(a.dy) * 5})` : ''}${a.dx ? `pyautogui.hscroll(${Math.round(a.dx) * 5})` : ''}`;
        case 'mouse_down': return `${at ? `pyautogui.moveTo(${at}); ` : ''}pyautogui.mouseDown()`;
        case 'mouse_up': return `${at ? `pyautogui.moveTo(${at}); ` : ''}pyautogui.mouseUp()`;
        case 'type': return `pyautogui.write(${q(a.text)}, interval=0.02)`;
        case 'key': return `pyautogui.hotkey(${String(a.key).split('+').map((k) => q(keyOf(k))).join(', ')})`;
        default: return null;
    }
}

export async function openOsworld(base, { log = () => { } } = {}) {
    const post = async (path, body = {}) => {
        const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(600000) });
        const j = await r.json();
        if (!r.ok) throw Error(`bridge ${path}: ${j.error ?? r.status}`);
        return j;
    };
    const counts = { screenshots: 0, actions: 0, observes: 0 };
    let size = { width: 1920, height: 1080 }, lastHash = null;
    const hashOf = (png) => createHash('sha1').update(png).digest('hex');
    const computer = {
        counts,
        browser: null,
        async reset(domain, id) { const t = await post('/reset', { domain, id }); size = { width: t.width, height: t.height }; return t; },
        async screenshot() {
            counts.screenshots++;
            const r = await fetch(`${base}/screenshot`, { signal: AbortSignal.timeout(60000) });
            if (!r.ok) throw Error(`bridge screenshot: ${r.status}`);
            const png = Buffer.from(await r.arrayBuffer()).toString('base64');
            lastHash ??= hashOf(png);
            return { id: `f${counts.screenshots}`, png, ...size };
        },
        async act(actions, { screenshot = false } = {}) {
            const list = Array.isArray(actions) ? actions : [actions], out = [];
            for (const a of list) {
                counts.actions++;
                try {
                    if (a.verb === 'wait') { await new Promise((r) => setTimeout(r, a.ms ?? 1000)); out.push({ status: 'ok' }); continue; }
                    const code = codeOf(a);
                    if (!code) { out.push({ status: 'error', error: `${a.verb} is not offered by this computer` }); break; }
                    await post('/execute', { code: `import pyautogui; pyautogui.FAILSAFE = False; ${code}` });
                    await new Promise((r) => setTimeout(r, 700));
                    out.push({ status: 'ok' });
                }
                catch (e) { out.push({ status: 'error', error: e.message }); break; }
            }
            const shot = screenshot ? await computer.screenshot() : null;
            const answer = Array.isArray(actions) ? { steps: out } : out[0];
            if (shot) { const h = hashOf(shot.png); answer.changed = lastHash !== null && h !== lastHash; lastHash = h; }
            return shot ? { ...answer, png: shot.png, frame: { id: shot.id, width: shot.width, height: shot.height } } : answer;
        },
        async observe() { counts.observes++; return { window: null, items: [], text: '', source: 'none', atspiProblem: 'the OSWorld computer has no accessibility tree here' }; },
        shell: { async run(cmd, { timeoutMs = 20000 } = {}) { log({ kind: 'shell', cmd }); const r = await post('/bash', { script: cmd, timeout: Math.ceil(timeoutMs / 1000) }); return { code: r.code, out: r.out }; } },
        end: (name) => post('/action', { name }),
        evaluate: async () => (await post('/evaluate')).score,
        close: () => post('/close'),
    };
    return computer;
}

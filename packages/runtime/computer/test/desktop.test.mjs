// openComputer, the desktop an application drives with the person at it, against a private X server and a real GTK
// window (never a person's display). It checks what an application relies on that the host's sessions do not use:
// arming by the application, the person's pointer parked back, long text pasted with the clipboard put back, and a
// display other than the one named refused. Skipped, with the reason, where the machine lacks the tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { xvfbProblem, startXvfb, startTarget } from '../../../../tests/workbench/fixtures/computer/xvfb.mjs';

const { openComputer } = await import(process.env.COMPUTER_DRIVER ?? '../src/driver.mjs');
const { toFrame } = await import(process.env.COMPUTER_PROTOCOL ?? '../src/protocol.mjs');

const problem = xvfbProblem(['Xvfb', 'xdotool', 'xwd', 'xclip', 'python3']) ?? (() => {
    try {
        execFileSync('python3', ['-c', 'import gi; gi.require_version("Gtk", "3.0"); from gi.repository import Gtk'], { stdio: 'ignore' });
        return null;
    } catch {
        return 'python3 GTK 3 is not installed';
    }
})();

test('an application arms the desktop, the person keeps their pointer, long text is pasted, and only the named display opens', { skip: problem ?? false }, async () => {
    const xvfb = await startXvfb();
    let app = null, computer = null;
    try {
        await assert.rejects(openComputer({ env: xvfb.env, requireDisplay: `:${Number(xvfb.display.slice(1)) + 1}` }), /refusing to open display/);
        app = await startTarget(xvfb.env);
        const notes = [];
        computer = await openComputer({ env: xvfb.env, requireDisplay: xvfb.display, typeDelayMs: 3, onNote: n => notes.push(n) });
        assert.equal(computer.problems.input, null);
        const shot = await computer.screenshot();
        assert.ok(shot.png().length > 100 && shot.jpeg(60).length > 100);
        const at = name => { const w = app.ready[name]; return toFrame(w.x + w.width / 2, w.y + w.height / 2, shot.frame); };
        const [sx, sy] = at('save');

        // Disarmed until the application arms it: nothing is sent.
        await assert.rejects(computer.act({ verb: 'click', x: sx, y: sy }), /disarmed/);
        computer.arm('task started');
        assert.equal(computer.armed, true);

        // The person's pointer is where they left it; the click lands on Save, and the pointer is put back.
        execFileSync('xdotool', ['mousemove', '7', '9'], { env: xvfb.env });
        const click = await computer.act({ verb: 'click', x: sx, y: sy });
        await app.waitFor(e => e.event === 'clicked' && e.name === 'Save');
        assert.deepEqual(click.parked, { x: 7, y: 9 });
        assert.equal(click.displaced, false);
        assert.deepEqual(await computer.realPointer(), { x: 7, y: 9 });

        // Long text with a character outside ASCII goes through the clipboard, and the clipboard is put back.
        // xclip keeps serving the selection from a child of its own: its output is not piped, or this call waits on it.
        execFileSync('xclip', ['-selection', 'clipboard', '-i'], { env: xvfb.env, input: 'what the person copied', stdio: ['pipe', 'ignore', 'ignore'] });
        const [ex, ey] = at('entry');
        await computer.act({ verb: 'click', x: ex, y: ey });
        const text = 'Grüße aus dem Büro: forty characters or more are pasted, not typed';
        await computer.act({ verb: 'type', text });
        await app.waitFor(e => e.event === 'text' && e.value === text);
        let held = '';
        for (let i = 0; i < 20 && held !== 'what the person copied'; i++) {
            await new Promise(r => setTimeout(r, 100));
            held = execFileSync('xclip', ['-selection', 'clipboard', '-o'], { env: xvfb.env, encoding: 'utf8' });
        }
        assert.equal(held, 'what the person copied');

        // Stop disarms: the next action is refused until the application arms it again.
        const stopped = await computer.stop('paused: you took the mouse');
        assert.equal(stopped.stopped, true);
        await assert.rejects(computer.act({ verb: 'click', x: sx, y: sy }), /disarmed/);
        assert.ok(notes.some(n => /paused: you took the mouse/.test(n)), notes.join('\n'));
    } finally {
        await computer?.close();
        app?.close();
        await xvfb.close();
    }
});

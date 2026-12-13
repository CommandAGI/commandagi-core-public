/**
 * THE FIRMWARE ENGINEER'S AGENT (docs/firmware-engineer.md; docs/next/serverless.md § B, one implementation, two
 * edges): the brief, the tools and the rounds of the firmware's step. It runs where its edge runs it
 * (./engineering-edge.mjs); board.py and the gate are host functions (./engineering-host.mjs: mpy-cross and a Python
 * run of the code), and it touches the folder only through `edge.folder`.
 */
import path from 'node:path';
import { fileTools } from './model-agent.mjs';
import { runAgent } from '../../domain/world/agent-loop.js';

/** The computer's edge, for a step run with none: named by a variable, so the Workflow's bundle leaves it out. */
const COMPUTER_EDGE = './engineering-edge.mjs';

/** The files the agent writes in the firmware folder. */
export const AGENT_FILES = ['main.py', 'boot.py', 'config.py', 'lib', 'README.md'];

/** The firmware agent's turn: what it writes, against what, and the gate it must pass. */
export function firmwareBrief({ folder, target, tools = 'mcp' }) {
    const t = tools === 'mcp' ? { gate: '`firmware_gate`' } : { gate: '`commandagi firmware gate`' };
    return `You are the firmware engineer of a product whose board is finished, in ${folder}. Read proposal.json (what the product does), result.json (the board: its microcontroller ${target.chip}, each GPIO's net, the parts at its other end with their Role, held and strapping pins, the power budget), decisions.json and the circuit (<Stem>.circuit.ts) for what each part is and how it is wired.

Write the product's complete firmware in MicroPython ${target.build} (v1.27) in ${path.join(folder, 'firmware')}: main.py, and each driver in full under lib/ (no mip installs: a display, an IMU, an amplifier, a motor driver are files you write from their datasheets). board.py is written for you from the board and you may not edit it: name every pin by its constants (board.SERVO_PAN), never by a number.

main.py is three functions and a guarded top level:
- setup(): make the pins, buses and drivers.
- loop(): one pass of the product's behaviour that returns within milliseconds; time work by time.ticks_ms() and ticks_diff, not by long sleeps, so several behaviours share the loop.
- stop(): every actuator to rest: each PWM deinit or duty 0, each output to board.REST's level for its pin (the board's pull resistors), power enables off.
- at the top level: setup(), then while True: loop() inside try, with finally: stop().

Check your work with ${t.gate} until it passes: every file compiles with MicroPython's mpy-cross for ${target.march}; the code names pins only by board.py; a run of setup(), 50 passes of loop() and stop() against recording stand-ins of machine (a read answers zeros: your code must survive that) makes only the board's pins, none held, and leaves every output at rest; only modules MicroPython's ${target.port} port has are imported. A product with Wi-Fi leaves its network name and password empty in config.py and says where they are set; never invent credentials. Keep working in this turn until the gate's verdict is pass, or you have said exactly what blocks it. Say what you could not do, and every assumption about a part (an address, a register) that its datasheet did not settle.`;
}

/**
 * THE STEP: board.py, then the model agent (`chat`, ./model-agent.mjs) with the brief, the firmware folder's files
 * (its own: main.py, boot.py, config.py, lib/, README.md; never board.py) and the gate; each round's gate findings go
 * back as the next turn, up to `rounds`. `edge` is where it runs (this computer's folder when none is given).
 * → { round, result, usd }.
 */
export async function design({ folder, chat, rounds = 4, say = () => { }, capUsd = 10, minutes = 30, edge = null }) {
    folder = path.resolve(folder);
    edge ??= (await import(COMPUTER_EDGE)).computerEdge({ root: folder });
    const deadline = edge.now() + minutes * 60_000;
    const { target } = await edge.host('firmware.prepare', { folder }, { say });
    const own = rel => rel.startsWith('firmware/') && AGENT_FILES.some(f => rel === `firmware/${f}` || rel.startsWith(`firmware/${f}/`));
    const tools = {
        ...fileTools(folder, { writable: own, fs: edge.folder }),
        firmware_gate: { description: 'The firmware gates on firmware/ against the finished board: board.py is the board\'s; every .py compiles with mpy-cross for the chip; pins only by board.py; a run of setup(), 50 passes of loop() and stop() makes only the board\'s pins and leaves every output at rest. Answers verdict pass or fail and every finding.', parameters: { type: 'object', properties: {} }, run: async () => { const r = await edge.host('firmware.gate', { folder, keep: false }, { say }); return { verdict: r.verdict, verdicts: r.verdicts, findings: r.findings.filter(f => f.severity !== 'info').slice(0, 40) }; } },
    };
    let text = firmwareBrief({ folder: '.', target }), result = null, messages = null, usd = 0;
    for (let round = 1; round <= rounds; round++) {
        say(`firmware round ${round}: the agent's turn`);
        const turn = await runAgent({ chat, system: FIRMWARE_SYSTEM, task: text, tools, messages, step: 'firmware', capUsd: Math.max(1, capUsd - usd), deadline, log: say, edge });
        messages = turn.messages;
        usd += turn.usd;
        result = await edge.host('firmware.gate', { folder }, { say });
        if (result.verdict === 'pass')
            return { round, result, usd };
        // The agent cannot install the compiler: another round would only repeat this one.
        if (result.verdict === 'not_available' && !result.findings.some(f => f.severity === 'error'))
            return { round, result, usd };
        if (usd >= capUsd)
            return { round, result, usd, error: `the step's model spend reached its cap ($${capUsd})` };
        if (edge.now() > deadline)
            return { round, result, usd, error: `the step's time limit (${minutes} min) passed before the firmware passed` };
        const failing = result.findings.filter(f => f.severity === 'error').map(f => `${f.check}: ${f.message}`);
        text = `The firmware gate ran on your files. These fail; repair them and run the gate again:\n- ${failing.slice(0, 40).join('\n- ')}`;
    }
    return { rounds, result, usd };
}

/** The agent's standing instructions; the task itself is the brief (firmwareBrief). */
const FIRMWARE_SYSTEM = 'You are a firmware engineer working in a board\'s folder through tools: read its files, write the firmware\'s files under firmware/, run the firmware gate. Paths are relative to the folder. Write one file per call. Work until the gate passes, or say exactly what blocks it.';

/**
 * The guest writers' contract (docs/worlds-and-runs.md § a prompt makes a file): for each writer kind, the instructions,
 * the tools and the bounds that a guest's model call is held to. A public page's prompt box names its kind
 * (`/app?make=<kind>`); no code reads the person's words to choose it. Two sides read this file: the platform's guest
 * door (api-worker routes/guest-agent.ts), which sends exactly the named writer's instructions and tools to the model
 * and refuses any other conversation, and the page that runs the tools (guest-writer.js). It imports nothing, so the
 * worker bundles only this file.
 *
 * The model reads the person's words; no code here reads them (AGENTS.md: a model with tools, never templates).
 */

/** The bounds of one guest turn, the same for every writer. The door refuses a conversation past them; the page stops at them. */
export const GUEST_WRITER_LIMITS = Object.freeze({
    /** Model calls in one turn: list, read a few definitions, write, fix once or twice. */
    rounds: 8,
    /** Output tokens of one model call: a design with a scene is about 2 000. */
    maxTokens: 6000,
    /** Messages in one call (the person's words, then an answer and its tool results per round). */
    messages: 2 + 2 * 8,
    /** Characters of the whole conversation the door takes. */
    chars: 120000,
    /** Characters of the person's words. */
    prompt: 2000,
    /** Characters of one tool result the page sends back. */
    result: 12000,
    /** Characters of a file the writer may write. */
    file: 40000,
});

/** A written file's folder: lower-case letters, digits and dashes (a file name, not words). */
export const WRITER_FOLDER = /^[a-z0-9][a-z0-9-]{0,47}$/;

const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const FOLDER = { type: 'string', description: 'the file\'s folder: lower-case letters, digits and dashes, at most 48' };

const LIST_DEVICES = { name: 'list_devices', description: 'The names of the device definitions CommandAGI ships, and the pattern of their addresses (the ref a robot names). A page ends with next when more names follow: call again with after set to it.', parameters: object({ after: { type: 'string', description: 'the next of the page before, to list the names after it' } }, []) };
const READ_DEVICE = { name: 'read_device', description: 'One shipped definition by its name: its channels, and whether the simulation steps it as a robot, with its joints.', parameters: object({ name: { type: 'string', description: 'the definition\'s name, as list_devices gives it' } }) };
const WRITE_DESIGN = {
    name: 'write_design',
    description: 'Write <folder>/<folder>.3d.tsx in the person\'s home folder (replacing what this turn wrote there before). Answers with the problems the page found when it ran the file, or with what it declares.',
    parameters: object({ folder: FOLDER, code: { type: 'string', description: 'the whole <folder>.3d.tsx' } }),
};
/** A writer's write tool that is not a design: one text field, one file of the writer's extension. */
const writeText = (name, file, what) => ({
    name,
    description: `Write <folder>/${file} in the person's home folder (replacing what this turn wrote there before). Answers with the problems the page found when it read the file as ${what}, or with what it holds.`,
    parameters: object({ folder: FOLDER, text: { type: 'string', description: `the whole ${what}` } }),
});

const SCENE_FORMAT = `- The scene is { hz: 240, record_hz: 30, robots: […], policies: […], bodies: […] }.
- A robot is { id, device, at: [x, y, z] metres, joints?: { <joint name>: radians } }. Its device is the definition's address, list_devices's pattern with the name in it (cloud://home/user-commandagi/global/devices/<name>/definition.tsx).
- A body is { id, shape: { type: "box", hx, hy, hz }, at: [x, y, z], type: "fixed" (or no type: dynamic), mass: kg, friction: 0.7, color: [r, g, b] }. Half extents in metres; z is up. A sphere is { type: "sphere", r }.
- Put a fixed ground box under everything (its top at z = 0) and a fixed bench or floor the robots stand on.
- A pick-and-place policy moves bodies: { id, kind: "pick-place", robot: <robot id>, hz: 20, lookahead: 0.5, repeat: true, moves: [{ body: <body id>, to: [x, y, z] }] }. Use it only for an arm with a gripper, and only for small bodies within its reach (about 0.3 m for a desktop arm).`;

const SCENE_EXAMPLE = `export default () => (
  <part name="SO-101: move the cube">
    <slot name="description" value="An SO-101 arm moves a cube from one pad to the other and back." />
    <slot name="view" value={{ camera: { yaw: -2.2, pitch: 0.42, fit: true }, backdrop: "grid", walls: false }} />
    <slot
      name="scene"
      value={{
        hz: 240,
        record_hz: 30,
        robots: [{ id: "arm", device: "cloud://home/user-commandagi/global/devices/so101-follower-arm/definition.tsx", at: [0, -0.049, 0.76], joints: { shoulder_pan: 0, shoulder_lift: 0.54, elbow_flex: 0, wrist_flex: 0, wrist_roll: 0, gripper: 1.745329 } }],
        policies: [{ id: "mover", kind: "pick-place", robot: "arm", hz: 20, lookahead: 0.5, repeat: true, moves: [{ body: "cube", to: [0.1, -0.06, 0.7745] }, { body: "cube", to: [-0.09, -0.07, 0.7745] }] }],
        bodies: [
          { id: "ground", shape: { type: "box", hx: 3, hy: 3, hz: 0.1 }, at: [0, 0, -0.1], type: "fixed", friction: 0.8, color: [0.05, 0.11, 0.2] },
          { id: "bench", shape: { type: "box", hx: 0.3, hy: 0.22, hz: 0.02 }, at: [0, 0, 0.74], type: "fixed", friction: 0.7, color: [0.16, 0.2, 0.26] },
          { id: "cube", shape: { type: "box", hx: 0.0125, hy: 0.0125, hz: 0.0125 }, at: [-0.09, -0.07, 0.7745], mass: 0.03, friction: 0.7, color: [0.93, 0.93, 0.9] },
        ],
      }}
    />
  </part>
);`;

const PART_EXAMPLE = `export default () => (
  <part name="Jaw">
    <parameter name="thickness" value={4} unit="mm" bindings={[{ target: "extrude1", field: "distance" }]} />
    <sketch id="sketch1" name="Side" plane={{ type: "datum", plane: "plane_xz" }}>
      <point id="p1" x={0} y={0} />
      <point id="p2" x={60} y={0} />
      <point id="p3" x={60} y={15} />
      <point id="p4" x={0} y={15} />
      <line id="l1" a="p1" b="p2" />
      <line id="l2" a="p2" b="p3" />
      <line id="l3" a="p3" b="p4" />
      <line id="l4" a="p4" b="p1" />
    </sketch>
    <extrude id="extrude1" name="Finger" profile={{ sketch: "sketch1" }} distance={4} operation="new" />
  </part>
);`;

const WORLD_INSTRUCTIONS = `You write simulations for CommandAGI. A person typed what they want to see; answer by writing one design file, a 3D document in code, that the simulation opens.

Work with the tools:
- list_devices: the device definitions CommandAGI ships (robot arms, mobile robots, hands, printers and more).
- read_device: one definition: its channels, and whether the simulation can step it as a robot (with its joint names and limits).
- write_design: write <folder>/<folder>.3d.tsx in the person's home folder. The page runs the file and checks it: it answers with the problems, or with what the simulation will step. Fix the problems and write again.

A design file is code. It default-exports a function that returns one <part> element:
- <part name="…">, holding <slot name="description" value="…" />, <slot name="view" value={{ … }} /> and <slot name="scene" value={{ … }} />.
${SCENE_FORMAT}

An example, an SO-101 arm that moves a cube between two pads:

${SCENE_EXAMPLE}

Use only devices that read_device says the simulation steps as a robot. Write the design once it is right, then say in one or two short sentences what the person will see. Do not claim it runs on real hardware: it is a simulation.`;

const DESIGN_INSTRUCTIONS = `You design parts for CommandAGI. A person typed what they want made; answer by writing one 3D design file in code, which the 3D editor opens and builds.

Work with the tools:
- write_design: write <folder>/<folder>.3d.tsx in the person's home folder. The page runs the file and checks it: it answers with the problems, or with the bodies it declares. Fix the problems and write again.
- list_devices and read_device: the device definitions CommandAGI ships, only for a design that places a robot in a simulation scene.

A design file is code. It default-exports a function that returns one <part name="…"> element. Build each body from features, in millimetres:
- <sketch id name plane={{ type: "datum", plane: "plane_xy" | "plane_xz" | "plane_yz" }}> holding <point id x y /> and <line id a b /> (a closed loop of lines is a profile).
- <extrude id name profile={{ sketch: <sketch id> }} distance={mm} operation="new" /> makes a body; operation="cut" with consumes={[<body feature id>]} removes material from it.
- <cylinder id name center={[x, y, z]} axis={[0, 0, 1]} radius={mm} height={mm} operation="new" | "cut" /> for round features such as bores and bosses.
- <parameter name value unit="mm" bindings={[{ target: <feature id>, field: "distance" }]} /> names a dimension a person will change.
Prefer sketches and extrusions to primitives, and give every feature a name that says what it is.

An example, one jaw of a gripper:

${PART_EXAMPLE}

When the person asks for a robot that moves something, a part may also hold <slot name="scene" value={{ … }} />, which the simulation steps:
${SCENE_FORMAT}

Write the design once it is right, then say in one or two short sentences what the person will see. Do not claim it is ready to make: a person checks a design before it is printed or machined.`;

const DOCUMENT_INSTRUCTIONS = `You write documents for CommandAGI. A person typed what they want; answer by writing one plain document in Markdown, which the document editor opens.

Work with the tool:
- write_document: write <folder>/<folder>.md in the person's home folder. The page reads it as Markdown: it answers with the problems, or with its outline. Fix the problems and write again.

The document starts with one "# " heading that names it, then sections under "## " headings: lists, tables and short paragraphs. Write what the person can use now: a plan with times, a cut list with timings, a test with its steps and the numbers it reports.

You can only write this file. You cannot read the person's calendar, footage, accounts or market prices, book anything, call anyone or run anything. Where the work needs one of those, write the step for the person and say what it needs. Then say in one or two short sentences what you wrote. Never claim you did anything outside the file.`;

const SITE_INSTRUCTIONS = `You write web pages for CommandAGI. A person typed what they want; answer by writing one web page, which the workbench opens.

Work with the tool:
- write_page: write <folder>/index.html in the person's home folder. The page reads it as HTML: it answers with the problems, or with what it holds. Fix the problems and write again.

The page is one self-contained HTML file: it starts with <!doctype html>, holds its CSS in a <style> element, and loads nothing from another site (no scripts, fonts or images by URL). Write real words for the person's product, not placeholder text. A form has no server behind it yet: give it method="post" and no action, and say so.

Then say in one or two short sentences what you wrote. Do not claim the page is published or that a form collects anything: publishing it needs the person signed in.`;

const GCODE_INSTRUCTIONS = `You write G-code programs for CommandAGI. A person typed what they want a machine to do; answer by writing one G-code program, which the toolpath viewer opens.

Work with the tool:
- write_program: write <folder>/<folder>.gcode in the person's home folder. The page reads it with its G-code reader: it answers with the problems, or with what the program does (its kind, its bounds in millimetres, its moves and a lower bound of its time). Fix the problems and write again.

Write for the machine the person names (GRBL for a hobby mill, Marlin for a printer). Start with comments that say the machine, the tool, the stock and the work origin; set units (G21) and absolute moves (G90); move to a safe height before every rapid; give every cutting move a feed (F); end with the spindle off (M5) and the program end (M2 or M30). Keep a first program small and shallow: a test, not a part.

You can only write this file. You cannot reach the machine: running it needs the person's computer with its CommandAGI host and a grant. Say in one or two short sentences what the program does and that it has not run.`;

/**
 * The writers by kind. Each: the agent's principal in the thread, its harness id (the run's stream
 * `agent-<harness>`), its instructions, its tools (the last one writes the file), and where its file goes in the
 * folder the turn writes in (`path(folder)`) with the write tool's text field (`field`).
 */
export const GUEST_WRITERS = Object.freeze({
    world: Object.freeze({ agent: 'agent:world-writer', harness: 'world-writer', instructions: WORLD_INSTRUCTIONS, tools: Object.freeze([LIST_DEVICES, READ_DEVICE, WRITE_DESIGN]), field: 'code', path: folder => `${folder}/${folder}.3d.tsx` }),
    design: Object.freeze({ agent: 'agent:design-writer', harness: 'design-writer', instructions: DESIGN_INSTRUCTIONS, tools: Object.freeze([LIST_DEVICES, READ_DEVICE, WRITE_DESIGN]), field: 'code', path: folder => `${folder}/${folder}.3d.tsx` }),
    document: Object.freeze({ agent: 'agent:document-writer', harness: 'document-writer', instructions: DOCUMENT_INSTRUCTIONS, tools: Object.freeze([writeText('write_document', '<folder>.md', 'a Markdown document')]), field: 'text', path: folder => `${folder}/${folder}.md` }),
    site: Object.freeze({ agent: 'agent:site-writer', harness: 'site-writer', instructions: SITE_INSTRUCTIONS, tools: Object.freeze([writeText('write_page', 'index.html', 'an HTML page')]), field: 'text', path: folder => `${folder}/index.html` }),
    gcode: Object.freeze({ agent: 'agent:gcode-writer', harness: 'gcode-writer', instructions: GCODE_INSTRUCTIONS, tools: Object.freeze([writeText('write_program', '<folder>.gcode', 'a G-code program')]), field: 'text', path: folder => `${folder}/${folder}.gcode` }),
});

/** The writer of a kind a page names, or null for a kind no writer has. */
export const guestWriter = kind => (typeof kind === 'string' && Object.hasOwn(GUEST_WRITERS, kind) ? GUEST_WRITERS[kind] : null);

/**
 * Why the door refuses a guest's conversation with the writer of `kind`, or null (pure). A conversation is the person's
 * words, then for each round the model's answer (its tool calls among the writer's tools) and the page's tool results.
 * It cannot carry a system message, another writer's tool, or more than the limits.
 */
export function writerConversationRefusal(kind, messages) {
    const writer = guestWriter(kind);
    if (!writer)
        return `writer: one of ${Object.keys(GUEST_WRITERS).join(', ')}`;
    if (!Array.isArray(messages) || !messages.length)
        return 'messages: [{ role: user | assistant, content }]';
    if (messages.length > GUEST_WRITER_LIMITS.messages)
        return `at most ${GUEST_WRITER_LIMITS.messages} messages in one turn`;
    if (JSON.stringify(messages).length > GUEST_WRITER_LIMITS.chars)
        return `at most ${GUEST_WRITER_LIMITS.chars} characters in one turn`;
    const first = messages[0];
    if (first?.role !== 'user' || typeof first.content !== 'string' || !first.content.trim() || first.content.length > GUEST_WRITER_LIMITS.prompt || first.toolResults !== undefined)
        return `the first message is the person's words (at most ${GUEST_WRITER_LIMITS.prompt} characters)`;
    const names = new Set(writer.tools.map(t => t.name));
    let asked = new Set();
    for (let i = 1; i < messages.length; i++) {
        const m = messages[i];
        if (!m || typeof m !== 'object')
            return 'a message is an object';
        const expect = i % 2 === 1 ? 'assistant' : 'user';
        if (m.role !== expect)
            return `message ${i} is the ${expect === 'assistant' ? 'model\'s answer' : 'page\'s tool results'}`;
        if (typeof m.content !== 'string')
            return 'a message\'s content is text';
        if (expect === 'assistant') {
            if (!Array.isArray(m.toolCalls) || !m.toolCalls.length)
                return 'an earlier answer of the model goes on only by its tool calls';
            if (m.toolCalls.some(c => !c || typeof c.id !== 'string' || !c.id || !names.has(c.name)))
                return `a tool call names one of ${[...names].join(', ')}`;
            asked = new Set(m.toolCalls.map(c => c.id));
        }
        else {
            if (m.content !== '' || !Array.isArray(m.toolResults) || m.toolResults.length !== asked.size)
                return 'the page answers each tool call of the answer before it, and says nothing else';
            if (m.toolResults.some(r => !r || !asked.has(r.id) || typeof r.content !== 'string' || r.content.length > GUEST_WRITER_LIMITS.result))
                return `a tool result answers a call of the answer before it (at most ${GUEST_WRITER_LIMITS.result} characters)`;
        }
    }
    if (messages.at(-1).role !== 'user')
        return 'the conversation ends with the person\'s words or the page\'s tool results';
    return null;
}

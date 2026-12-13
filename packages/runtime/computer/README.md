# @commandagi/computer

Drive a computer's screen, keyboard and pointer for an agent. Two parts:

- **the protocol** (`@commandagi/computer`): pure, so it runs in Node, a browser or a Worker. It has the action verbs
  and their validation (`validateAction`, `parseCombo`), the commands of each platform's own input, capture and
  accessibility tools (xdotool, ydotool, osascript and cliclick, PowerShell; xwd, grim, the desktop portal,
  screencapture), screen frames (decode, scale, PNG and JPEG, `changedRegion`, `maskImage`, the coordinate rule) and
  the accessibility tree as an agent reads it (`elementsFromTree`, `elementsText`).
- **the driver** (`@commandagi/computer/driver`): Node. It runs those tools with no shell, and only after the session is
  armed. It does one action at a time, at least 30 ms apart and at most 300 a minute. After each action it waits for
  the screen to settle and answers what changed. It refuses an action planned on a frame the screen no longer shows.
  `stop()` disarms, kills what is in flight and releases what it may have left held. A failure is never retried.

```
npm install @commandagi/computer
```

## a desktop for an application

```js
import { openComputer } from '@commandagi/computer/driver';

const computer = await openComputer({ env: process.env, onNote: console.log });
const shot = await computer.screenshot();          // { frame, image, png(), jpeg(q), rule }
computer.arm('task started');                      // disarmed until the application arms it
const r = await computer.act({ verb: 'click', x: 640, y: 360, basis: shot.frame.id });
// r: { status: 'sent', changed, region, settle, frame, parked, displaced }
const tree = await computer.elements({ skipApps: ['my-app'] });   // { available, elements, text, … }
await computer.stop('the person paused it');
await computer.close();
```

Coordinates are pixels of the latest frame (at most 1280 px on the long edge). The driver maps them to the input
tool's units for the monitor the frame shows. By default `openComputer` parks the person's pointer: it puts the
pointer back where the person left it after each action. A pointer that the person moved during the action stays where
they put it, and the answer says `displaced`. Text of 40 characters or more, or with characters outside ASCII, is
pasted through the clipboard on Linux, and the clipboard is put back. `masks()` paints the application's own windows
out of every capture. `readers` names the programs that read the accessibility tree on macOS and Windows: one JSON
command in, one JSON object out, the contract of `atspi.py`. `requireDisplay` refuses every X display but the one it
names, so a test never reaches a person's own session.

On Linux the tree is read over AT-SPI by `atspi.py` and the focused window by `focused-window.py` (python3). The files
sit beside `dist/driver.js`. An Electron app unpacks them from its asar archive (`asarUnpack`): the driver reads them
from `app.asar.unpacked`.

`createComputer` is the driver that CommandAGI's local host uses. It adds standing grants and arming by a principal,
take-over between sessions, a screen overlay, sandbox screens and actions at a deadline.

## source

This package is built from the CommandAGI monorepo: `packages/domain/world/protocols/{computer-use,screen-frames,
accessibility}.js` and `packages/runtime/local-host/drivers/{computer,arming,exec}.mjs`, bundled
(`packages/runtime/computer`). MIT.

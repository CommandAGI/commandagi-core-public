// The driver of this computer's screen, keyboard and pointer (Node): CommandAGI's host driver, as it is. `openComputer`
// is one session of it for an application that drives the desktop of the person at it; `createComputer` is the
// host's, with grants, take-over, the overlay and scheduled actions. Its helpers (atspi.py, focused-window.py,
// window-stack.py) sit beside it.
export * from '../../local-host/drivers/computer.mjs';
export { createArming, MIN_GAP_MS, PER_MINUTE, IDLE_MS } from '../../local-host/drivers/arming.mjs';

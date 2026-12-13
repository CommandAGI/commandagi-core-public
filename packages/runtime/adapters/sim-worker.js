/**
 * The simulation's worker thread: the session's host (sim-host.js) bound to this thread's messages and nothing else, so
 * drawing and typing never wait on physics. Frames cross as transferred arrays, not SharedArrayBuffer: the page is not
 * cross-origin isolated (its Cross-Origin-Opener-Policy is same-origin-allow-popups so sign-in popups keep working).
 */
import { createSimHost } from './sim-host.js';
// The worker's scope, held at load (a test gives its own and removes the global, which Rapier reads).
const scope = self;
const host = createSimHost({ post: (m, transfer = []) => scope.postMessage(m, transfer) });
scope.onmessage = ({ data }) => host.receive(data);

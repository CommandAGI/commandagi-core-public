/**
 * jev-table-vision: jev-table (./jev-table.mjs), and when observe() finds no controls or text, a vision model describes
 * the frame as a list of controls with their places, which becomes the table Jev picks from.
 */
import { makeRun } from './jev-table.mjs';

export const meta = { name: 'jev-table-vision', about: 'jev-table, with a vision model describing the frame as the table when observe() finds nothing.', models: ['decide', 'text', 'vision'] };
export const run = makeRun({ name: 'jev-table-vision', vision: true });

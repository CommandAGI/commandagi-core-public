/** The router harness with TypeSafe Jev's `choice` as its chooser (router.mjs). */
import { route } from './router.mjs';

export const meta = { name: 'router-jev', about: 'routes each intent to GUI, DOM, shell or file; Jev chooses the route', models: ['text', 'decide', 'vision'] };
export const run = ctx => route({ ...ctx, chooser: 'jev' });

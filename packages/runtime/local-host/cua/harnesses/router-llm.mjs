/** The router harness with the text model as its chooser (router.mjs). */
import { route } from './router.mjs';

export const meta = { name: 'router-llm', about: 'routes each intent to GUI, DOM, shell or file; DeepSeek chooses the route', models: ['text', 'vision'] };
export const run = ctx => route({ ...ctx, chooser: 'llm' });

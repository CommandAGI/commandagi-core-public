/**
 * A company's code on this host: the company vocabulary (appkit react/apps/company-code.js, bundled into the code
 * sandbox as company-code.js) writes an edited company into the file in its own language (TSX, Python, Rust), as the
 * company app writes it. An edit the code cannot say is refused by its words, and the written text must declare the
 * edited company when it runs, or nothing is written.
 */
import path from 'node:path';
import { sandboxModule, runCodeHeadless } from './code.mjs';

const vocabulary = () => sandboxModule('company-code.js').catch(e => {
    throw Error(`the code sandbox is not here (${e.message}): pnpm workbench:bundle`);
});

/** The language of a company file's name. */
export const companyLanguage = name => /\.py$/i.test(name) ? 'py' : /\.rs$/i.test(name) ? 'rs' : 'tsx';
const stem = name => name.replace(/\.company\.(?:[jt]sx|py|rs)$/i, '');

/** What the code of a company file declares, with where each part is written: { company, sources, map } or null. */
export async function declareCompany(name, source) {
    const run = await runCodeHeadless({ path: name, source });
    return run.document?.format === 'company' ? { company: run.document.document, sources: run.document.sources, map: run.graph?.meta?.sourceMap } : null;
}

/**
 * The writer for the company file `name` whose text is `source` and which declares `declared` (declareCompany):
 *   writer.text(next)  → Promise<string>  the file's text with the company `next` written into it; throws an Error
 *                        with `refused: true` and the words of the refusal when the code cannot say it
 *   writer.fresh(c, n) → string           the code of a new company file in TSX
 */
export async function companyWriter(name, source, declared) {
    const m = await vocabulary(), language = companyLanguage(name);
    return {
        async text(next) {
            const w = m.writeBackCompany(source, declared, next, { name: stem(name), language });
            if (w.kind !== 'ok')
                throw Object.assign(Error(`${name}: ${w.reason}`), { refused: true });
            const back = await declareCompany(name, w.text).catch(e => { throw Object.assign(Error(`${name}: the code written for the edit does not run (${e.message})`), { refused: true }); });
            if (!back || m.companyMeaning(back.company) !== m.companyMeaning(next))
                throw Object.assign(Error(`${name}: the code cannot say this edit, so it is not written`), { refused: true });
            return w.text;
        },
        fresh(company, title) {
            const w = m.writeBackCompany('', null, company, { name: title, language: 'tsx' });
            if (w.kind !== 'ok')
                throw Object.assign(Error(w.reason), { refused: true });
            return w.text;
        },
    };
}

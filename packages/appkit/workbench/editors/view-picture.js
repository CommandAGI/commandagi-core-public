/**
 * The picture of a view's page (docs/suggestions.md § the media and office pictures): the markup the view itself
 * builds for a file, laid out with the view's own rules from editors.css, in the shell's theme, its top across the
 * tile. Markdown, a calendar, a mailbox and an experiment draw their pictures this way.
 */
import { sheetRules, viewPage } from '../picture.js';

const EDITORS_CSS = new URL('../editors.css', import.meta.url);
// The page's edge: the page is the view's background (bg-0), set on a backdrop (bg-2) so it reads as a page.
const FRAME = '.pv-page { box-shadow: inset 0 0 0 1px hsl(var(--border-1)); color: hsl(var(--text-2)); }';

/** `node`: the view's markup for the file. `rules`: the view's selectors in editors.css (every selector of a rule matches). */
export async function viewPicture(node, ctx, { rules, pageWidth = 420, padding } = {}) {
    const css = `${await sheetRules(EDITORS_CSS, rules)}\n${FRAME}`;
    return viewPage(new XMLSerializer().serializeToString(node), {
        css, vars: ctx.tokens(css), width: ctx.width, height: ctx.height, pageWidth,
        background: ctx.color('bg-0'), backdrop: ctx.color('bg-2'), ...(padding ? { padding } : {}),
    });
}

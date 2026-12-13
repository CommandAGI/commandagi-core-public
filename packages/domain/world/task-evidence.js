/**
 * WHAT A TASK SHOWS WHEN IT IS SET DONE (docs/agents.md § the task loop; docs/formats.md § the file: tasks).
 *
 * An agent closed measurement tasks with "[Not measured]" in their text and the host wrote them done: the thread said
 * it delivered what it had not run (2026-10-25, task `thread-supervises-itself`). A task's text is its evidence, so
 * the write that sets it done reads the text:
 *
 *   accept    a line `accept: <what the task must show>` declares one piece of evidence (an optional `-`, `*` or
 *             `1.` in front). A task may declare none.
 *   accepted  a line `accepted: …` shows one: its words hold every word of the accept line it answers. The words are
 *             compared lowercased, without punctuation.
 *   unrun      a text that says `[Not measured]`, or a line that begins `not run`, is a report of work not done, so
 *             it is never evidence that the task is done. `blocked` is the status for that text. A line beginning
 *             `not run` is the report form (`not run: the browser shard`, `- not run: the e2e`); a sentence that
 *             mentions the words in passing ("a proof not run means blocked") is a rule, not a report, and a marker
 *             in inline code (`` `[Not measured]` ``) quotes the form rather than reporting it — a task that
 *             documents the rule is closable.
 *
 * The refusal names what is missing. Pure: the text in, the reason out; the route that writes the task says it.
 */

/** A line declaring evidence, with the text after its `accept:`. */
const ACCEPT = /^[ \t]*(?:(?:[-*+])|(?:\d+[.)]))?[ \t]*accept:[ \t]*(\S.*?)[ \t]*$/i;
/** A line showing evidence, with the text after its `accepted:`. */
const ACCEPTED = /^[ \t]*(?:(?:[-*+])|(?:\d+[.)]))?[ \t]*accepted:[ \t]*(\S.*?)[ \t]*$/i;
/** A text that reports the work was not done: the marker anywhere, or a line that reports it. */
const NOT_MEASURED = /\[not measured\]/i;
const NOT_RUN = /^[ \t]*(?:(?:[-*+>])|(?:\d+[.)]))?[ \t]*(not run)\b/im;
/** A text without its inline code spans: the markers are looked for in the prose, where a report is written. */
const withoutCode = text => text.replace(/`[^`\n]*`/g, ' ');

/** The words of a piece of text as they are compared: lowercased, without punctuation (`\`pnpm test\`` is two words). */
export const evidenceWords = text => String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** The accept lines of a task's text (its evidence it must show), in order, as written. */
export const acceptLines = text => String(text ?? '').split(/\r?\n/).map(l => ACCEPT.exec(l)?.[1]).filter(Boolean);
/** The lines of a task's text that show evidence, as written. */
export const acceptedLines = text => String(text ?? '').split(/\r?\n/).map(l => ACCEPTED.exec(l)?.[1]).filter(Boolean);
/** Whether some accepted line shows `accept`: it holds every word the accept line names. */
export const shown = (accept, lines = []) => {
    const want = evidenceWords(accept);
    return lines.some(line => {
        const have = new Set(evidenceWords(line));
        return want.length > 0 && want.every(w => have.has(w));
    });
};

/**
 * Why a task's text is not evidence that the task is done, or null when it is: `{ code, accept }` for an accept line
 * nothing shows, `{ code, marker }` for the report of work not done. The first problem in the text's order.
 */
export function doneRefusal(text) {
    const body = String(text ?? '');
    const shownLines = acceptedLines(body);
    for (const accept of acceptLines(body)) if (!shown(accept, shownLines)) return { code: 'accept-not-shown', accept };
    const prose = withoutCode(body);
    const measured = NOT_MEASURED.exec(prose);
    if (measured) return { code: 'not-measured', marker: measured[0] };
    const unrun = NOT_RUN.exec(prose);
    if (unrun) return { code: 'not-run', marker: unrun[1] };
    return null;
}

/**
 * THE REVIEW'S OPERATIONS, declared once (docs/operations-and-tools.md § the shell; docs/testing.md § test review):
 * what a person writes on a run while reviewing it. `pin` is a note of their own at a moment of the run, with a place
 * on the picture or without one. `reply` is their words or a chosen option on an annotation: an answer while it waits
 * for one, a comment otherwise (one record shape; which of the two it is follows from the annotation's state).
 *
 * The run replay composes both in place (editors/run-review.js): the moment is the playhead, the place is where the
 * person pressed the picture, the annotation is the list item written in. Those are pointed at, not typed, so there is
 * no op panel. The composers still apply these declarations as a panel's Apply does: the layer checks the params
 * against `params`, then `run` writes.
 *
 * The record and its bounds have one definition, ./annotations.js (`annotationRecord`, `replyRecord`, `TEXT_MAX` …):
 * the schemas here read its constants, `run` builds through its builders, and every reader (`annotationsOf`: the
 * replay, tests/workbench/ux/evidence.mjs, scripts/workbench/annotations.mjs) is the same module's.
 *
 *   ctx.scope              the scope of an annotation id: the run's case (a recorded journey's `test.case`), else its id
 *   ctx.from               who writes: `person:<id>`
 *   ctx.now()              the ISO time of the write
 *   ctx.annotations()      the run's annotations now (annotationsOf)
 *   ctx.append(build)      appends `build()` (the record without `seq` and `hlc`) as one line of the writer's strand,
 *                          streams/chat@<replica>/records.jsonl → the conversation (every strand, merged) after it
 *   ctx.say(key, english, values)
 *                          a refusal in the reader's language (key `workbench.review.errors.<key>`)
 *
 * No agent tool is made from these: a pin is a person's (annotationRecord refuses another principal's), and an agent
 * writes its annotations in a journey (`annotate`, tests/workbench/ux/journey-run.mjs) and reads the replies with
 * scripts/workbench/annotations.mjs.
 *
 * Pure: no DOM, no network, no import of the layer (./declared.js).
 */
import { TEXT_MAX, REPLY_MAX, OPTION_MAX, ANNOTATION_ID, annotationId, annotationRecord, replyRecord } from './annotations.js';

export const REVIEW_ROOT = 'workbench.review';

export const REVIEW_MESSAGES = {
    operations: {
        pin: {
            label: 'Pin',
            description: 'Pin a note of your own on the run at a moment of its timeline, with a place on the picture or without one.',
            params: { text: 'Note', moment: 'Moment', at: 'Place' },
        },
        reply: {
            label: 'Reply',
            description: 'Answer an annotation that waits for an answer, or comment on one: words, one of its options, or both.',
            params: { re: 'Annotation', text: 'Words', option: 'Option' },
        },
    },
    errors: {
        noAnnotation: 'This run has no annotation {id}',
        notAnOption: '{option} is not an option of this annotation',
        empty: 'A reply is an option or words',
    },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, REVIEW_MESSAGES.errors[key], values) : REVIEW_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${REVIEW_ROOT}.operations.${id}.label`;
/** Text of at most `max` characters; `some`: with a character that is not white space. */
const words = (max, some) => `^${some ? '(?=[\\s\\S]*\\S)' : ''}[\\s\\S]{0,${max}}$`;
/** A moment as `Date.prototype.toISOString` writes it. */
const ISO = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$';
const FRACTION = { type: 'number', minimum: 0, maximum: 1 };

export const pinOperation = Object.freeze({
    id: 'pin',
    label: label('pin'),
    // Composed in place (editors/run-review.js): no op panel and no palette entry.
    form: false,
    params: {
        type: 'object',
        properties: {
            text: { type: 'string', pattern: words(TEXT_MAX, true), 'x-widget': 'multiline', description: `What matters here: 1 to ${TEXT_MAX} characters.` },
            moment: { type: 'string', pattern: ISO, description: 'Where the pin sits on the run\'s timeline: an ISO time in UTC.' },
            at: {
                type: 'object',
                properties: { x: { ...FRACTION, description: 'From the left edge, as a fraction of the width.' }, y: { ...FRACTION, description: 'From the top edge, as a fraction of the height.' } },
                required: ['x', 'y'],
                additionalProperties: false,
                description: 'The place in the picture. Absent: the pin has a moment only.',
            },
        },
        required: ['text', 'moment'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const text = p.text.trim();
        // The moment is part of the id, so two pins with the same words stay two (annotationId).
        const id = await annotationId(ctx.scope, `${p.moment}\n${text}`);
        const records = await ctx.append(() => annotationRecord({ id, from: ctx.from, text, moment: p.moment, t: ctx.now(), pin: true, ...(p.at ? { at: p.at } : {}) }));
        return { id, records };
    },
});

export const replyOperation = Object.freeze({
    id: 'reply',
    label: label('reply'),
    // Composed in place (editors/run-review.js): no op panel and no palette entry.
    form: false,
    params: {
        type: 'object',
        properties: {
            re: { type: 'string', pattern: ANNOTATION_ID.source, 'x-pick': 'annotation', description: 'The annotation: its id.' },
            text: { type: 'string', pattern: words(REPLY_MAX, false), 'x-widget': 'multiline', description: `The words: at most ${REPLY_MAX} characters. Absent: the option alone.` },
            option: { type: 'string', pattern: words(OPTION_MAX, true), description: 'One of the annotation\'s options, as it is written there.' },
        },
        required: ['re'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const a = ctx.annotations().find(x => x.id === p.re), text = p.text?.trim() ?? '', option = p.option?.trim();
        if (!a)
            throw refused(ctx, 'noAnnotation', { id: p.re });
        if (option !== undefined && !a.options.includes(option))
            throw refused(ctx, 'notAnOption', { option });
        if (!text && option === undefined)
            throw refused(ctx, 'empty', {});
        const records = await ctx.append(() => replyRecord({ re: p.re, from: ctx.from, text, ...(option === undefined ? {} : { option }), t: ctx.now() }));
        return { re: p.re, records };
    },
});

export const REVIEW_OPERATIONS = [pinOperation, replyOperation];
/** This module as the shell's index lists it (./declared.js). */
export const REVIEW = { root: REVIEW_ROOT, messages: REVIEW_MESSAGES, operations: REVIEW_OPERATIONS, agents: [] };

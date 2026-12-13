/**
 * THE PHONE EDITOR'S OPERATIONS, declared once (docs/operations-and-tools.md § the shell; docs/phone.md). The editor
 * (workbench/editors/phone.js) draws each form from its declaration; `run` asks the platform's `/phone-lines` API
 * through the page's door. Each field has the name and the constraint of the route's body (api-worker
 * routes/phone-lines.ts, data/standing-grants.ts `validatePhoneBounds`), so a value the form takes is one the route
 * takes.
 *
 *   sendText          a first text to a number, from the line (POST /phone-lines/:id/messages)
 *   searchNumbers     numbers free to buy, each with its charge (GET /phone-lines/available): it reads only. Buying is
 *                     not an operation: it stays a button on a found number, behind its confirmation with the charge
 *   updateLine        the line's label and forward-to number (PATCH /phone-lines/:id)
 *   confirmForwardTo  the code sent to a new forward-to number (POST /phone-lines/:id/forward-to/verify)
 *   grantLine         an agent may text and call from the line, within bounds (POST /accounts/me/standing-grants).
 *                     It MAKES AUTHORITY, `authority: true`: a proven principal's act, a person's or an agent's alike
 *                     (owner decision 2026-10-31); the route refuses a program's token (`requirePrincipal`)
 *   useLine           a member of the account that owns the line may read and send from it
 *                     (POST /phone-lines/:id/grants). It MAKES AUTHORITY: `authority: true`
 *   answerLine        the realtime agent that answers the line's calls: the account's setting `phone.answer`
 *                     (PATCH /accounts/:account/settings). `authority: true`; the route refuses a program's token
 *
 * `updateLine` and `confirmForwardTo` are also refused to a program's token by their routes. They make no authority: they
 * say where the line's calls ring.
 *
 * An agent reaches one of them: the platform's `send_text` takes `sendText`'s params beside the line (`PHONE_AGENT`;
 * api-worker routes/mcp/phone-lines.ts makes its schema with `operationAppTool` and runs this `run`). It quotes and
 * calls with the platform's other tools (`quote_phone_number`, `place_call`), and no tool configures or grants a line.
 *
 * A length is counted in characters (Unicode code points) on both sides: the patterns here count them, and the routes
 * count with `characters` and the limits below.
 *
 *   ctx.line                 the line: { id, e164, label?, forwardTo? } (every operation but searchNumbers)
 *   ctx.api(path, { method?, body? })
 *                            one call to the platform API (`/v1<path>`) → its JSON. A refusal throws an error with the
 *                            HTTP `status` and the API's `code`; no answer throws an error with no `status`. It never
 *                            retries
 *   ctx.explain?(error)      a refusal in the reader's words (default: the error's message)
 *
 * Pure: no DOM, no network, no import of the layer (./declared.js).
 */
export const PHONE_ROOT = 'workbench.phone';

/** The English catalog of these declarations (es and zh-Hans are in the shell's catalogs). */
export const PHONE_MESSAGES = {
    operations: {
        sendText: {
            label: 'New text',
            description: 'Send a text from this line to a number. It is recorded in the conversation file before the provider is asked, and it is never sent a second time.',
            params: { to: 'Their number (E.164)', body: 'Text message', media: 'Files to send (paths in your drive)' },
        },
        searchNumbers: {
            label: 'Search numbers',
            description: 'The numbers a provider has free to buy, each with its charge. A search costs nothing and buys nothing.',
            params: { provider: 'Provider', country: 'Country (ISO code)', areaCode: 'Area code (optional)' },
        },
        updateLine: {
            label: 'Line settings',
            description: 'The line\'s label, and the phone its calls ring. A code goes to a new forward-to number, and the number is used only after the code comes back.',
            params: { label: 'Label', forwardTo: 'Forward calls to (E.164)' },
        },
        confirmForwardTo: {
            label: 'Confirm the forward-to number',
            description: 'Type the code that was sent to the new forward-to number. Calls ring that phone only after this.',
            params: { code: 'The code sent to that phone' },
        },
        grantLine: {
            label: 'Let an agent use the line',
            description: 'Give an agent of your account a phone grant on this line: it may text, call or both, up to a count each day, to numbers that start with the prefixes you name. You can revoke it.',
            params: { principal: 'Agent', text: 'May text', call: 'May call', perDay: 'Texts a day', callMinutesPerDay: 'Call minutes a day', to: 'To numbers starting with' },
        },
        useLine: {
            label: 'Let a member use the line',
            description: 'Give a person of the account that owns this line its use: they may read its conversations, text and call from it. Use is revocable; the line and its history stay the account\'s.',
            params: { member: 'The member who may use the line' },
        },
        answerLine: {
            label: 'An agent answers the line',
            description: 'A realtime agent of your account answers this line\'s calls. The phone system first tells the caller that an AI agent answers for you. The transcript goes to a new thread.',
            params: { agent: 'The agent that answers' },
        },
    },
    errors: {
        noVerb: 'Let the agent text, call, or both.',
        noWords: 'A text needs words or a file.',
    },
};

/** E.164 as the routes read it (`@commandagi/core` isE164), and a prefix of one (standing-grants.ts E164_PREFIX). */
export const E164 = '^\\+[1-9]\\d{6,14}$';
const E164_PREFIX = '^\\+[1-9]\\d{0,14}$';
/** The most characters of a text and of a line's label, and the most files of one text (routes/phone-lines.ts, data/phone-media.ts). */
export const TEXT_MAX = 1600, LABEL_MAX = 80, MEDIA_MAX = 10;
/** How long a text is, as every limit of these operations and of their routes counts it: in Unicode code points. */
export const characters = text => [...String(text)].length;
/** The provider did not say what happened to a send (routes/phone-lines.ts `sendAnswer`, CARRIER_STATUS). */
const OUTCOME_UNKNOWN = new Set(['provider_outcome_unknown', 'carrier_outcome_unknown']);

const label = id => `${PHONE_ROOT}.operations.${id}.label`;
/** The line's ACCOUNT, as `/accounts/:id/...` names it: the account that owns the line (a person's or an organisation's). */
const accountOf = line => enc(line.owner ?? 'me');
const enc = encodeURIComponent;
const said = (ctx, key) => Object.assign(Error(ctx.say ? ctx.say(key, PHONE_MESSAGES.errors[key]) : PHONE_MESSAGES.errors[key]), { human: true });
/** The call, with a refusal told in the reader's words: the panel shows the error's message. */
async function asked(ctx, path, options) {
    try {
        return await ctx.api(path, options);
    }
    catch (e) {
        throw ctx.explain ? Object.assign(Error(ctx.explain(e)), { status: e?.status, code: e?.code, human: true }) : e;
    }
}

export const sendTextOperation = Object.freeze({
    id: 'sendText',
    label: label('sendText'),
    icon: 'message-square',
    params: {
        type: 'object',
        properties: {
            to: { type: 'string', pattern: E164, 'x-widget': 'tel', description: 'The number to text, in E.164: + then the country code and the number (+15125550111).' },
            // A text with files (an MMS) may have no words, so an empty body fits; `run` refuses a text with neither.
            body: { type: 'string', pattern: `^[\\s\\S]{0,${TEXT_MAX}}$`, default: '', 'x-widget': 'multiline', description: `The words of the text: ${TEXT_MAX} characters at most. A text with no file needs words.` },
            media: { type: 'array', items: { type: 'string', pattern: '\\S' }, maxItems: MEDIA_MAX, default: [], description: `Files to send with the text (an MMS): paths in the account's drive, such as photos/receipt.png. ${MEDIA_MAX} at most.` },
        },
        required: ['to'],
        additionalProperties: false,
    },
    /**
     * → { to, outcome: 'accepted' | 'unknown', record? }. A send with no answer, or one the provider did not answer,
     * is NOT a failure to apply: the text may have gone. It returns `unknown`, and nothing sends it again.
     */
    async run(p, ctx) {
        const body = p.body ?? '', media = p.media ?? [];
        if (!body.trim() && !media.length)
            throw said(ctx, 'noWords');
        try {
            const res = await ctx.api(`/phone-lines/${enc(ctx.line.id)}/messages`, { method: 'POST', body: { to: p.to, body, ...(media.length ? { media } : {}) } });
            return { to: p.to, outcome: 'accepted', record: res?.record ?? null };
        }
        catch (e) {
            if (e?.status === undefined || OUTCOME_UNKNOWN.has(e?.code))
                return { to: p.to, outcome: 'unknown' };
            throw ctx.explain ? Object.assign(Error(ctx.explain(e)), { status: e.status, code: e.code, human: true }) : e;
        }
    },
});

export const searchNumbersOperation = Object.freeze({
    id: 'searchNumbers',
    label: label('searchNumbers'),
    icon: 'search',
    readOnly: true,
    params: {
        type: 'object',
        properties: {
            // An empty provider or area code is an absent one, as the route reads its query.
            provider: { type: 'string', 'x-pick': 'provider', default: '', description: 'The provider to search. Empty: the one your settings name (phone.provider).' },
            country: { type: 'string', pattern: '^\\s*[A-Za-z]{2}\\s*$', default: 'US', description: 'The country, as its ISO 3166-1 alpha-2 code (US).' },
            areaCode: { type: 'string', default: '', description: 'Only numbers with this area code. Empty: any.' },
        },
        required: ['country'],
        additionalProperties: false,
    },
    /** → { provider, country, numbers: [{ e164, locality?, region?, capabilities?, quote }], usage } as the route gives them. */
    async run(p, ctx) {
        const country = p.country.trim().toUpperCase();
        const query = [['country', country], ['areaCode', p.areaCode?.trim()], ['provider', p.provider]].filter(([, v]) => v).map(([k, v]) => `${k}=${enc(v)}`).join('&');
        const res = await asked(ctx, `/phone-lines/available?${query}`);
        return { provider: res.provider, country, numbers: res.numbers ?? [], usage: res.usage ?? null };
    },
});

export const updateLineOperation = Object.freeze({
    id: 'updateLine',
    label: label('updateLine'),
    icon: 'settings',
    params: {
        type: 'object',
        properties: {
            // Empty clears it: the route takes null.
            label: { type: 'string', pattern: `^[\\s\\S]{0,${LABEL_MAX}}$`, default: '', description: `A name for the line: ${LABEL_MAX} characters at most. Empty: no label.` },
            forwardTo: { type: 'string', pattern: `(${E164})|^$`, 'x-widget': 'tel', default: '', description: 'Your phone, in E.164. Incoming calls ring it, and a call you start rings it first. Empty: calls ring no phone.' },
        },
        additionalProperties: false,
    },
    defaults: ctx => ({ label: ctx.line?.label ?? '', forwardTo: ctx.line?.forwardTo ?? '' }),
    /** → { line, pending }: `pending` is the number a code went to (not the line's forward-to number yet), or null. */
    async run(p, ctx) {
        const res = await asked(ctx, `/phone-lines/${enc(ctx.line.id)}`, { method: 'PATCH', body: { label: p.label?.trim() || null, forwardTo: p.forwardTo || null } });
        return { line: res.line ?? null, pending: res.forwardTo?.pending ?? null };
    },
});

export const confirmForwardToOperation = Object.freeze({
    id: 'confirmForwardTo',
    label: label('confirmForwardTo'),
    icon: 'check',
    params: { type: 'object', properties: { code: { type: 'string', pattern: '\\S', description: 'The code in the text that went to the new forward-to number.' } }, required: ['code'], additionalProperties: false },
    async run(p, ctx) {
        const res = await asked(ctx, `/phone-lines/${enc(ctx.line.id)}/forward-to/verify`, { method: 'POST', body: { code: p.code.trim() } });
        return { line: res.line ?? null };
    },
});

export const grantLineOperation = Object.freeze({
    id: 'grantLine',
    label: label('grantLine'),
    icon: 'key',
    authority: true,
    params: {
        type: 'object',
        properties: {
            principal: { type: 'string', pattern: '^agent:[A-Za-z0-9._@:+-]{1,128}$', 'x-pick': 'agent', description: 'The agent that may use the line: agent:<id>, an agent of your account.' },
            // The route's `phone.verbs` is a list of "text" and "call": one switch each.
            text: { type: 'boolean', default: true, description: 'The agent may send texts from the line.' },
            call: { type: 'boolean', default: true, description: 'The agent may place calls from the line.' },
            perDay: { type: 'integer', minimum: 1, maximum: 10000, default: 50, 'x-showIf': { text: [true] }, description: 'The most texts the agent sends in a day.' },
            callMinutesPerDay: { type: 'integer', minimum: 1, maximum: 1440, default: 30, 'x-showIf': { call: [true] }, description: 'The most minutes of calls the agent makes in a day.' },
            to: { type: 'array', items: { type: 'string', pattern: E164_PREFIX }, minItems: 1, maxItems: 200, default: ['+1'], description: 'The agent texts and calls only numbers that start with one of these: +1 for every US and Canada number, +44 for the UK, a whole number for one person.' },
        },
        required: ['principal', 'to'],
        additionalProperties: false,
    },
    /** → { grant }. A bound of a verb that is not given is not sent. */
    async run(p, ctx) {
        const verbs = [p.text !== false ? 'text' : null, p.call !== false ? 'call' : null].filter(Boolean);
        if (!verbs.length)
            throw said(ctx, 'noVerb');
        const phone = { lines: [ctx.line.id], verbs, ...(p.text !== false && p.perDay !== undefined ? { perDay: p.perDay } : {}), ...(p.call !== false && p.callMinutesPerDay !== undefined ? { callMinutesPerDay: p.callMinutesPerDay } : {}), to: p.to };
        // The grant is the LINE's account's act: a personal line's is the person's, an organisation's line's is the
        // organisation's, and the route refuses a grant naming a line the account does not own.
        const res = await asked(ctx, `/accounts/${accountOf(ctx.line)}/standing-grants`, { method: 'POST', body: { principal: p.principal, phone } });
        return { grant: res.grant ?? null };
    },
});

export const useLineOperation = Object.freeze({
    id: 'useLine',
    label: label('useLine'),
    icon: 'users',
    // One person's use of the account's line is the account's own act (the route refuses an agent key).
    authority: true,
    params: {
        type: 'object',
        properties: {
            member: { type: 'string', pattern: '^[A-Za-z0-9._@:+-]{1,128}$', 'x-pick': 'member', description: 'The member who may read and send from the line: a person of the account that owns it.' },
        },
        required: ['member'],
        additionalProperties: false,
    },
    /** → { ok }. Use, never ownership: the line and its history stay with the account, and revoking it ends it. */
    async run(p, ctx) {
        return await asked(ctx, `/phone-lines/${enc(ctx.line.id)}/grants`, { method: 'POST', body: { operatorUserId: p.member } });
    },
});

/** The setting that names each line's answering agent (settings.js `phone.answer`: line number → `agent:<id>`). */
const ANSWER = 'phone.answer';

export const answerLineOperation = Object.freeze({
    id: 'answerLine',
    label: label('answerLine'),
    icon: 'phone-incoming',
    // An agent that answers talks for the account and spends its credits. The settings route refuses a program's token
    // (`requirePrincipal`); a person and an agent pass alike.
    authority: true,
    params: {
        type: 'object',
        properties: {
            agent: { type: 'string', pattern: '^(agent:[A-Za-z0-9._:-]{1,128})?$', 'x-pick': 'agent', default: '', description: 'The realtime agent that answers this line\'s calls. The phone system first says that an AI agent answers. Empty: calls ring the forward-to number, or the line says it takes texts only.' },
        },
        additionalProperties: false,
    },
    defaults: ctx => ({ agent: ctx.answer ?? '' }),
    /**
     * → { agent }: the account's own `phone.answer` gets this line's entry (or loses it). The other lines' entries stay,
     * and a level above the account is not copied into it.
     */
    async run(p, ctx) {
        const path = `/accounts/${accountOf(ctx.line)}/settings`;
        const read = await asked(ctx, path);
        const own = (read.levels ?? []).find(l => l.account && l.account === read.account)?.file?.[ANSWER];
        const next = { ...(own && typeof own === 'object' ? own : {}) };
        if (p.agent)
            next[ctx.line.e164] = p.agent;
        else
            delete next[ctx.line.e164];
        await asked(ctx, path, { method: 'PATCH', body: { [ANSWER]: Object.keys(next).length ? next : null } });
        return { agent: p.agent || null };
    },
});

/** The agent that answers a line now (`agent:<id>`), from the account's merged settings, or '' (none). */
export async function answeringAgent(ctx) {
    const read = await ctx.api(`/accounts/${accountOf(ctx.line)}/settings`);
    const ref = read.settings?.[ANSWER]?.value?.[ctx.line.e164];
    return typeof ref === 'string' ? ref : '';
}

export const PHONE_OPERATIONS = [sendTextOperation, searchNumbersOperation, updateLineOperation, confirmForwardToOperation, grantLineOperation, useLineOperation, answerLineOperation];

/**
 * How an agent sends a text: the platform's `send_text` takes the line (`lineId`) beside `sendText`'s params. The tool
 * keeps its name and its permission class there; its description and its schema are this declaration's.
 */
export const PHONE_AGENT = {
    prefix: 'phone', root: PHONE_ROOT, messages: PHONE_MESSAGES,
    target: { properties: { lineId: { type: 'string', pattern: '\\S', description: 'The line the text goes from: its id (list_phone_lines gives it).' } }, required: ['lineId'] },
    note: 'An agent needs a phone grant on the line from its owner\'s account, covering the destination and the day\'s count; the refusal says how the account grants it. An answer with outcome "unknown" means the text may have gone: read the conversation before you send again. Business conversation only, never advertising.',
};

/**
 * This module as the shell's index lists it (./declared.js). `sendText` is the platform's tool (`tool` names it); no
 * agent tool searches numbers, configures a line or grants one.
 */
export const PHONE = { root: PHONE_ROOT, messages: PHONE_MESSAGES, operations: PHONE_OPERATIONS, agents: [{ op: sendTextOperation, agent: PHONE_AGENT, tool: 'send_text' }] };

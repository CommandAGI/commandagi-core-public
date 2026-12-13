/**
 * The conversation family (docs/records.md § 2, docs/mirrors.md § 3): what a mirror of the account's own conversations
 * on a platform observes. Each record is an observation from one way of reading (an API, a notification mail, a linked
 * device, an app's screen); `consolidate` groups the observations of one message into one event by the class's
 * `identity` (docs/mirrors.md § 1).
 *
 * `about` is `conversation:<platform>:<conversation id>`. A field that a way does not show is null: a notification mail
 * has no message id, a chat list shows the last message only (`excerpt: true`).
 *
 * `identity` lists the rules that say two observations are of one event, best first. A rule is a list of data fields;
 * a field written `<name>@1m` compares a time to the minute (a notification mail's time and the API's time of one
 * message differ by seconds). A rule applies when every field it names is present.
 */

const platform = { type: 'string', u: 'exact', semantic: 'code', describe: 'the platform: its id in docs/mirrors.md § 3 (telegram, ebay, aliexpress …)' };
const account = { type: 'string?', u: 'exact', semantic: 'id', describe: 'the account\'s own id on the platform (its handle, number or user id) when the way shows it' };
const conversation = { type: 'string', u: 'exact', semantic: 'id', describe: 'the platform\'s conversation id (a chat id, an order\'s or a listing\'s thread); a way that shows none derives one from the counterparty' };
const messageId = { type: 'string?', u: 'exact', semantic: 'id', describe: 'the platform\'s message id; null when the way shows none (a notification mail, a chat list)' };
const money = { type: 'number?', unit: 'money', semantic: 'money', u: 'exact', describe: 'an amount as the platform printed it, in data.currency' };
const currency = { type: 'string?', u: 'exact', semantic: 'currency', describe: 'ISO 4217' };
const way = {
    type: ['api', 'webhook', 'user-api', 'linked-device', 'email-notification', 'browser', 'app-screen', 'vision', 'export'],
    u: 'exact',
    semantic: 'code',
    describe: 'how the observation was read (docs/mirrors.md § 3, ways to read; `export`: the account\'s own data export, docs/importers.md); the record\'s provenance says the path',
};

const message = direction => ({
    describe: direction === 'received'
        ? 'A message the account received in one conversation, as one way of reading showed it'
        : 'A message the account sent in one conversation, as one way of reading showed it',
    subject: 'conversation',
    at: 'sentAt: the platform\'s time of the message (a notification mail\'s Date when the platform prints none)',
    key: '<platform>:<conversation>:<messageId>, else <platform>:<conversation>:<sentAt>:<hash of the text>',
    identity: [['platform', 'messageId'], ['platform', 'conversation', 'sentAt@1m']],
    fields: {
        platform,
        account,
        conversation,
        messageId,
        from: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the sender\'s id on the platform (handle, number, user id), when shown' },
        fromName: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the sender\'s display name as shown' },
        to: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the recipient\'s id on the platform, when shown' },
        text: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the message text as shown, clipped to 4000 characters (an export\'s, by its importer: up to 20000); null for a message with no text (a sticker, a photo)' },
        excerpt: { type: 'boolean', u: 'exact', describe: 'true when the text is a preview (a notification, a chat list), not the whole message' },
        sentAt: { type: 'time', u: 'exact', semantic: 'time' },
        order: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the order the conversation is about, by the platform\'s number' },
        listing: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the listing or item the conversation is about, by the platform\'s id' },
        attachments: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'how many attachments the message shows' },
        url: { type: 'string?', u: 'exact', semantic: 'url', describe: 'the conversation\'s page on the platform' },
        way,
        // What an export's importer says beyond the fields above (docs/importers.md): kept so the record reads back as
        // the importer's event.
        kind: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the importer\'s finer kind (dm, dm.group, chat.user, email.sent …)' },
        people: { type: 'string[]?', u: 'exact', semantic: 'text', describe: 'everyone in it besides the account, normalised (lower case, no @), as the importer found them' },
        title: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the conversation\'s or the message\'s title (a chat\'s name, a mail\'s subject)' },
        parents: { type: 'string[]?', u: 'exact', semantic: 'id', describe: 'the keys of the messages it answers' },
        native: { type: 'object?', u: 'exact', describe: 'what the export said beyond these fields, as it came' },
        importContext: { type: 'object?', u: 'exact', describe: 'Explicit observation lineage: sourceRef, accountRef and archiveRef are ordinary file refs, observedAt is the read time, inputVersion/inputSha256 pin the read bytes, and completeness { state: complete|partial, reasons: string[] } records truncation. This evidence metadata neither grants connection authority nor identifies actor="me" as a person.' },
    },
    quality: { assertion: 'reported' },
});

const commerce = (describe, kinds, extra = {}) => ({
    describe,
    subject: 'conversation',
    at: 'the platform\'s time of the message or notice that stated it',
    key: '<platform>:<order or conversation>:<kind>:<at>',
    identity: [['platform', 'order', 'kind'], ['platform', 'conversation', 'kind', 'at@1m']],
    fields: {
        platform,
        account,
        conversation,
        kind: { type: kinds, u: 'exact', semantic: 'code' },
        at: { type: 'time', u: 'exact', semantic: 'time', describe: 'when the platform says it happened' },
        order: { type: 'string?', u: 'exact', semantic: 'id' },
        listing: { type: 'string?', u: 'exact', semantic: 'id' },
        item: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the item as the platform names it' },
        amount: money,
        currency,
        by: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the party that stated it, by its id on the platform' },
        message: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the key of the message record this was read from, in the same thread' },
        ...extra,
    },
    quality: { assertion: 'reported' },
});

export default {
    'message.received': message('received'),
    'message.sent': message('sent'),
    'message.edited': {
        describe: 'A message of a conversation was edited: its new text',
        subject: 'conversation',
        at: 'editedAt',
        key: '<platform>:<conversation>:<messageId>:edit:<editedAt>',
        identity: [['platform', 'messageId', 'editedAt@1m']],
        fields: { platform, account, conversation, messageId: { ...messageId, type: 'string' }, text: { type: 'string?', u: 'exact', semantic: 'text' }, editedAt: { type: 'time', u: 'exact', semantic: 'time' }, way },
        quality: { assertion: 'reported' },
    },
    'message.deleted': {
        describe: 'A message of a conversation was deleted (by its sender, for everyone)',
        subject: 'conversation',
        at: 'deletedAt, else when the deletion was seen',
        key: '<platform>:<conversation>:<messageId>:deleted',
        identity: [['platform', 'messageId']],
        fields: { platform, account, conversation, messageId: { ...messageId, type: 'string' }, deletedAt: { type: 'time?', u: 'exact', semantic: 'time' }, by: { type: 'string?', u: 'exact', semantic: 'id' }, way },
        quality: { assertion: 'reported' },
    },
    'conversation.participant': {
        describe: 'Someone in a conversation: the counterparty of a one-to-one chat, or a member of a group, as a way shows them',
        subject: 'conversation',
        at: 'when they joined or left, else when the way showed them',
        key: '<platform>:<conversation>:<participant>:<event>',
        identity: [['platform', 'conversation', 'participant', 'event']],
        fields: {
            platform,
            account,
            conversation,
            participant: { type: 'string', u: 'exact', semantic: 'id', describe: 'their id on the platform (handle, number, user id, a store\'s id)' },
            name: { type: 'string?', u: 'exact', semantic: 'text', describe: 'their display name as shown' },
            role: { type: ['buyer', 'seller', 'member', 'admin', 'owner', 'contact', null], u: 'exact', semantic: 'code' },
            event: { type: ['seen', 'joined', 'left'], u: 'exact', semantic: 'code' },
            way,
        },
        quality: { assertion: 'reported' },
    },
    'commerce.offer': commerce('An offer in a conversation: a price for an item, as a party stated it', ['offer'], {
        quantity: { type: 'number?', u: 'exact', semantic: 'quantity' },
        expiresAt: { type: 'time?', u: 'exact', semantic: 'time' },
    }),
    'commerce.counteroffer': commerce('A counteroffer in a conversation: another price for the same item', ['counteroffer'], {
        quantity: { type: 'number?', u: 'exact', semantic: 'quantity' },
        expiresAt: { type: 'time?', u: 'exact', semantic: 'time' },
    }),
    'commerce.commitment': commerce('A commitment a party made: an order placed, an offer accepted, a payment, a promise of a date', ['order', 'acceptance', 'payment', 'promise'], {
        due: { type: 'time?', u: 'exact', semantic: 'time', describe: 'the date promised, when one is' },
    }),
    'commerce.fulfillment': commerce('What happened to an order after it was made: shipped, delivered, disputed, returned, refunded, cancelled', ['shipment', 'delivery', 'dispute', 'return', 'refund', 'cancellation'], {
        carrier: { type: 'string?', u: 'exact', semantic: 'text' },
        tracking: { type: 'string?', u: 'exact', semantic: 'id' },
        status: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the platform\'s own words for the state' },
    }),
};

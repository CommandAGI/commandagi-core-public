/**
 * A person's own events as their data exports state them (docs/importers.md): the posts they published, the photos and
 * videos they took, the files they wrote, where they were, and what else a platform logged of them (a like, a search,
 * a calendar entry). Their messages are the conversation family's `message.sent` and `message.received`
 * (schemas/conversation.js, `way: "export"`). `@commandagi/importers` writes all of them (`recordOf`) and reads them
 * back as Exocortex's event (`lifeEventOf`).
 *
 * `about` is `platform:<platform>`. The key is the importer's own id (an FNV-1a hash of the platform and the export's
 * native id; a photo's or a video's, of the sha256 of its bytes), so a second import of the same export, in CommandAGI
 * or in Exocortex, writes the same keys. `native` holds what the export said beyond these fields, as it came.
 */

const platform = { type: 'string', u: 'exact', semantic: 'code', describe: 'where it happened: the importer\'s source id (x, google, facebook, instagram, linkedin, notion, files …)' };
const kind = { type: 'string', u: 'exact', semantic: 'code', describe: 'the export\'s finer kind (tweet, reply, like, photo, page, event …)' };
const actor = { type: 'string?', u: 'exact', semantic: 'text', describe: '"me" for the person, else the name or handle the export gives' };
const people = { type: 'string[]?', u: 'exact', semantic: 'text', describe: 'everyone it involves besides the person, normalised (lower case, no @)' };
const thread = { type: 'string?', u: 'exact', semantic: 'id', describe: 'the importer\'s thread key (a reply chain, a folder), when it has one' };
const title = { type: 'string?', u: 'exact', semantic: 'text', describe: 'its title as the export gives it' };
const text = { type: 'string?', u: 'exact', semantic: 'text', describe: 'its words as the export gives them, clipped by the importer' };
const parents = { type: 'string[]?', u: 'exact', semantic: 'id', describe: 'the keys of the records it answers or comes from (a reply\'s post)' };
const native = { type: 'object?', u: 'exact', describe: 'what the export said beyond these fields (counts, a model\'s name, a status), as it came' };
const url = { type: 'string?', u: 'exact', semantic: 'url', describe: 'its page on the platform' };
const places = { type: 'object[]', u: 'exact', semantic: 'position', describe: 'where: { at: [lat, lon] } in degrees (WGS 84), as a world event\'s places carry their label point; a move has two, from and to' };
const end = { type: 'time?', u: 'exact', semantic: 'time', describe: 'when it ended, when the export says' };
const importContext = { type: 'object?', u: 'exact', describe: 'Explicit observation lineage: sourceRef, accountRef and archiveRef are ordinary file refs; observedAt is the read time; inputVersion and inputSha256 pin the bytes read. Optional completeness { state: complete|partial, reasons: string[] } describes retained record truncation, not corpus coverage. This metadata neither authenticates an account nor resolves actor="me" to a person.' };
const excerpt = { type: 'boolean?', u: 'exact', describe: 'true when retained text is an excerpt; importContext.completeness records any omitted native fields or clipped text' };

const life = extra => ({ platform, kind, actor, people, thread, title, text, parents, ...extra, native, importContext, excerpt });

export default {
    'import.progress': {
        describe: 'A source archive import step or final processing receipt; it does not claim that the source is complete or the output is indexed',
        subject: 'platform:imports',
        at: 'when the importer recorded this receipt',
        key: 'the source file, pinned input bytes, and import unit or terminal phase; retries write the same key',
        fields: {
            inputRef: { type: 'string', u: 'exact', semantic: 'url', describe: 'the ordinary source file address, not a credential or an identity claim' },
            inputVersion: { type: 'string', u: 'exact', semantic: 'id', describe: 'the SHA-256 of the exact source bytes this invocation read' },
            inputBytes: { type: 'integer', u: 'exact', semantic: 'count' },
            phase: { type: ['unit', 'finished', 'stopped'], u: 'exact', semantic: 'code' },
            state: { type: ['complete', 'partial', 'blocked'], u: 'exact', semantic: 'code', describe: 'processing status for this phase; complete never asserts full upstream history, acquisition or indexing' },
            unit: { type: 'integer?', u: 'exact', semantic: 'count' },
            importer: { type: 'string?', u: 'exact', semantic: 'code' },
            totalUnits: { type: 'integer', u: 'exact', semantic: 'count' },
            completedUnits: { type: 'integer', u: 'exact', semantic: 'count' },
            accepted: { type: 'integer', u: 'exact', semantic: 'count', describe: 'Distinct native record keys admitted in this completed unit; terminal receipts sum those per-unit counts, not globally unique records. Stable across retries.' },
            appended: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'null: a lost acknowledgement prevents exact historical new-write attribution; transient attempt counters are not persisted as history' },
            duplicate: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'null: a retry cannot establish whether a key pre-existed the original attempt' },
            refused: { type: 'integer', u: 'exact', semantic: 'count' },
            truncated: { type: 'integer', u: 'exact', semantic: 'count' },
            reason: { type: 'string?', u: 'exact', semantic: 'text' },
        },
        quality: { assertion: 'reported' },
    },
    'post.published': {
        describe: 'Something the person published on a platform: a post, a reply, a repost, a comment, an article',
        subject: 'platform',
        at: 'when it was published, as the export says',
        key: 'the importer\'s id: a hash of the platform and the post\'s native id',
        fields: life({ url }),
        quality: { assertion: 'reported' },
    },
    'media.captured': {
        describe: 'A photo or a video the person took or kept, at the time it was taken',
        subject: 'platform',
        at: 'when it was taken: the export\'s record of it, else the file\'s own metadata (EXIF, a movie header), else the file\'s time',
        key: 'the importer\'s id: a hash of "media" and the sha256 of its bytes, so one picture from an export, a folder and a phone is one record',
        fields: life({
            sha256: { type: 'string', u: 'exact', semantic: 'id', describe: 'the sha256 of its bytes, in hex' },
            file: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the name its bytes are kept under (<sha256>.<ext>), when the import kept them' },
            name: { type: 'string', u: 'exact', semantic: 'text', describe: 'its file name in the export' },
            bytes: { type: 'integer', u: 'exact', semantic: 'count', describe: 'its size in bytes' },
            camera: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the camera\'s make and model, from its EXIF' },
            width: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'its width in pixels, from its EXIF' },
            height: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'its height in pixels, from its EXIF' },
            places: { ...places, type: 'object[]?' },
        }),
        quality: { assertion: 'reported' },
    },
    'file.changed': {
        describe: 'A file or page the person wrote or changed (a Notion page or database, a note)',
        subject: 'platform',
        at: 'when it was created or last changed, as the page or the export says',
        key: 'the importer\'s id: a hash of the platform and the file\'s native id',
        fields: life({ path: { type: 'string?', u: 'exact', semantic: 'id', describe: 'its path in the export' } }),
        quality: { assertion: 'reported' },
    },
    'activity.logged': {
        describe: 'Something else a platform logged of the person: a like, a search, a page visited, a calendar entry, a connection, a profile',
        subject: 'platform',
        at: 'when it happened, as the export says (a like: the liked post\'s time when the export gives no other)',
        key: 'the importer\'s id: a hash of the platform and the entry\'s native id or fields',
        fields: life({ url }),
        quality: { assertion: 'reported' },
    },
    'place.visit': {
        describe: 'A stay of the person at a place, as a location history states it (Google Timeline\'s placeVisit)',
        subject: 'platform',
        at: 'when the stay began',
        key: 'the importer\'s id: a hash of the platform, the place id and the start',
        fields: life({
            places,
            end,
            placeId: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the place\'s id at the platform (a Google Maps place id)' },
            address: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the place\'s address as the export gives it' },
        }),
        quality: { assertion: 'reported' },
    },
    'place.location': {
        describe: 'Where the person was at one moment (a fix), or a move from one point to another (Google Timeline\'s activitySegment)',
        subject: 'platform',
        at: 'the time of the fix, or when the move began',
        key: 'the importer\'s id: a hash of the platform, the time and the point',
        fields: life({
            places,
            end,
            accuracy: { type: 'number?', unit: 'm', semantic: 'quantity', u: 'exact', describe: 'the fix\'s horizontal accuracy as the export gives it' },
        }),
        quality: { assertion: 'reported' },
    },
};

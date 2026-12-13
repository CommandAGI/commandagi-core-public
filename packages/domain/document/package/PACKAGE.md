# The document a code file declares

`@commandagi/document/package` is the **physical layer under the universal op-graph** (`../graph`). The op-graph
says _what the nodes are and how they wire together_; this module says _what value a document is, and how it names
the bytes that are not code_.

**One idea:** _a document is the value its code file declares, and the few things that are not code are ordinary
files it names by relative path._ There is no archive, no manifest-inside-a-zip, no entry table, no content digest
and no reference by id. The format is described for users in `docs/formats.md` § editor documents.

## The shape (`types.ts` → `DocumentJson`)

```ts
interface DocumentJson<Body = unknown> {
  format: "commandagi-document";
  kind: string;            // "3d" | "draw" | "photo" | "video" | "music" | "eda" | "nodegraph" | "task" | …
  title?: string;
  meta?: Record<string, unknown>;
  body: Body;              // ONE value, meaning decided by `kind`: the whole op-graph (every node inline) for a
                           // graph editor, the editor's own state otherwise
}
```

A document's prose is its own `.md` file and a document's parts are their own files, named by relative path in
`body` (a task's `readme` and `subtasks`). The code file is the only form of the document; there is no reader of
any other shape.

## Referenced files (`PathRef`)

Anywhere in the value, `{ "$file": "<path relative to the document's folder>", mime?, encoding?, len? }` names
another file. `referencedPaths(doc)` lists them. The code layer reads each one through the editor's `readSibling`
and reports the ones it cannot read; it never substitutes an empty stand-in.

In memory an adapter works with `DocumentFiles = { document, files }`, where `files` holds the bytes of referenced
files keyed by the exact `$file` string. When an editor writes a new owned file it places it in the visible sibling
folder `<stem>.assets/` and writes the reference to that path.

## Helpers

- `referencedPaths`, `fileBytes`.
- `numbersToJson` / `numbersFromJson` — a numeric array inline when ≤ `INLINE_NUMBERS_MAX` (65,536) (NaN and
  ±Infinity as the strings `"NaN"`, `"Infinity"`, `"-Infinity"`), otherwise an owned `.f64` file (little-endian
  doubles, exact); `encodeF64` / `decodeF64`.
- `nodes.ts`: `graphToDocument` / `graphFromDocument` (the graph is the `body`), `isOpGraph`; `NODE_ASSET_PARAM`
  (the `__asset` port) and `NodeAssetParam { kind: "file", $file } | { kind: "url", url, streaming? }`, which say
  where a node's backing bytes live. The code layer reads those files through the editor's `readSibling`.

## Adapters

| kind | adapter | what is not code |
|---|---|---|
| `eda` | `applets/eda/src/model/package.ts` | nothing — attached KiCad sources are text, inline |
| `task` `project` `contract` `instance` | the api worker's `tasks.ts` / `record-document.ts`; the workbench's `react/apps/task-files.js` | the text (`<stem>.md`, `body.readme`); subtasks (`<stem>/*.task.tsx`, `body.subtasks`) |
| `nodegraph` | the node-graph applet's code source | nothing |

A drawing, a nest, a paint document, a photo, a video and a song are code as well
(`docs/formats.md` § 2D documents in code, § a video or a song in code), and their pixels and media are the files
the code names by `src`.

## Saving

A save is a whole-file write of the code. The host guards it with the ETag it loaded (`If-Match`), so a concurrent
writer's newer version is refused, never silently overwritten.

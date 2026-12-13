# @commandagi/document

The CommandAGI **document substrate**: what an app opens, how it evaluates, and how it becomes bytes.

```ts
import { Document, documentGraph } from "@commandagi/document";

const doc = new Document({
  kind: "drawing",
  body: { id: "g", nodes: { a: { id: "a", type: "rect", inputs: { w: 200 } } } },
});

const files = doc.toDocumentFiles(); // the value a code file declares: { document: { format, kind, body }, files }
const back = Document.fromDocument(files); // the same document, nodes intact
documentGraph(back); // the op-graph, because this body is one
```

## One shape

A document is `{ kind, title?, meta?, body }`, and `kind` alone decides what `body` means: the op-graph for a graph
editor's document (drawings, video, music, decks, the circuit, a node graph — rebuilt by evaluating it), the editor's
own state otherwise (a 3D part's features, a task's record). There are no subclasses and no second value slot. Prose
is a `.md` file and parts (a task's subtasks) are their own files, named by relative path in `body`.

## It names no addresses

A `Document` carries no file id, no path, no owner and no URL. `toDocumentFiles()` returns the declared value and writes
nothing — where they go is a separate concern (`documentSource`). A document built in memory is as
complete as one loaded from a drive, which is what makes generating documents in a script a
first-class path rather than a workaround.

## The op-graph is content-addressed

`evaluateGraph` memoizes on the **content hashes of upstream outputs**, not on node ids. Two
consequences: identical work is shared across nodes, across graphs and across documents; and the
invalidation cascade **stops where the data stops changing** — a node whose params moved but whose
output did not leaves every descendant's memo intact.

Values that cannot be seen into (a live handle, an opaque class instance) are **refused** rather than
guessed at, so a cache hit can never serve a stale value. `OpDef.hashOutputs` is the escape hatch for
a domain that already identifies its own big values.

## Building: the SDK checkout

The code layer (`code/`) imports the SDK's design primitives through the package's declared dependency
`commandagi` (`workspace:*`, the package `sdk/typescript` publishes), as `commandagi/src/*`: the SDK's own subpath onto
its TypeScript sources, which the code sandbox carries instead of a built copy. This package typechecks and bundles
only in a checkout with that submodule. A fresh clone or worktree needs:

```sh
git submodule update --init sdk/typescript sdk/python sdk/rust
```

A build without it says
so with that command rather than failing on an unresolved import (`scripts/workbench/bundle.mjs` `sdkMissing`, held by
`tests/workbench/bundle.test.mjs` § a checkout without the SDK submodules is told the command that fixes it). The 3D
applet (`packages/applets/3d-design`) imports the same files by relative path and has the same prerequisite. The 3D
service vendors the SDK sources beside the document package (`eval/scripts/prepare.mjs`), where its tsconfig maps
`commandagi/src/*`. `code/sdk-dependency.test.ts` holds the rule.

## The file

A task, a node graph … declare the **same document shape**,
different `kind`: one `body` (the whole graph inline, or the editor's state), with the few things that are not JSON
(pixels, media, very large numeric arrays) as ordinary files named by relative path — owned ones in
a visible `<stem>.assets/` folder beside the document. Writing is deterministic, so the same document
always writes the same text. See `package/PACKAGE.md` and `docs/formats.md`.

MIT © CommandAGI

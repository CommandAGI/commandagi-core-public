import test from "node:test";
import assert from "node:assert/strict";
import { makeMemoryFs, createShellSession, runShellLine, textBytes, readText } from "./index";

test("byte reads seek inside UTF-8 and cp preserves arbitrary bytes", async () => {
  const fs = makeMemoryFs({ ".commandagi/computers/id/screen.structure.jsonl": "é😀\n" });
  assert.deepEqual(
    await fs.read(".commandagi/computers/id/screen.structure.jsonl", { offset: 1, length: 3 }),
    new Uint8Array([0xa9, 0xf0, 0x9f]),
  );
  const bytes = new Uint8Array([0xff, 0x00, 0x80]);
  await fs.write("binary", bytes);
  const session = createShellSession("");
  assert.equal((await runShellLine("cp binary copy", session, fs)).status, 0);
  assert.deepEqual(await fs.read("copy"), bytes);
  assert.equal(
    (
      await runShellLine(
        "cp .commandagi/computers/id/screen.structure.jsonl ~/backup.jsonl",
        session,
        fs,
      )
    ).status,
    0,
  );
  assert.equal(await readText(fs, "backup.jsonl"), "é😀\n");
  const wc = await runShellLine("wc -c backup.jsonl", session, fs);
  assert.match(wc.out[0]!.text, /7\s+backup.jsonl/);
  assert.match((await runShellLine("ls -l backup.jsonl", session, fs)).out[0]!.text, /  7  /);
});

test("append redirection and tee call append without reading prior contents", async () => {
  const fs = makeMemoryFs({ target: "first\n" });
  const session = createShellSession("");
  session.initialized = true;
  let appends = 0;
  const append = fs.append.bind(fs);
  fs.append = async (path, bytes) => {
    appends++;
    await append(path, bytes);
  };
  const read = fs.read.bind(fs);
  fs.read = async () => {
    throw new Error("append must not read");
  };
  assert.equal(
    (await runShellLine("echo second >> target; echo third | tee -a target", session, fs)).status,
    0,
  );
  assert.equal(appends, 2);
  assert.equal(new TextDecoder().decode(await read("target")), "first\nsecond\nthird\n");
});

test("tail follows a growing regular file by byte offset and cancels, including split UTF-8 writes", async () => {
  const path = ".commandagi/cameras/id/cam.interaction.jsonl";
  const fs = makeMemoryFs({ [path]: "old\n" });
  const session = createShellSession("");
  session.initialized = true;
  const abort = new AbortController();
  let output = "";
  let reads = 0;
  const read = fs.read.bind(fs);
  fs.read = async (path, options) => {
    reads++;
    return read(path, options);
  };
  const done = runShellLine(
    `tail -n 0 -f ${path}; echo forbidden > should-not-exist`,
    session,
    fs,
    {
      signal: abort.signal,
      emitStdout: (text) => {
        output += text;
        if (output === "😀\n") abort.abort();
      },
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  await fs.append(path, new Uint8Array([0xf0, 0x9f]));
  await new Promise((resolve) => setTimeout(resolve, 130));
  await fs.append(path, new Uint8Array([0x98, 0x80, 10]));
  const timeout = setTimeout(() => abort.abort(), 2000);
  assert.equal((await done).status, 130);
  clearTimeout(timeout);
  assert.equal(output, "😀\n");
  assert.equal(fs.exists("should-not-exist"), false);
  const stopped = reads;
  await fs.append(path, textBytes("later\n"));
  await new Promise((resolve) => setTimeout(resolve, 130));
  assert.equal(reads, stopped);
});

test("cp and cat consult stat for paths absent from the cached synchronous index", async () => {
  const fs = makeMemoryFs({ ".commandagi/computers/id/screen.structure.jsonl": "frame\n" });
  const exists = fs.exists.bind(fs);
  // Model a provider entry that is discovered on demand instead of during initial home listing.
  fs.exists = (path) => !path.startsWith(".commandagi/") && exists(path);
  const stat = fs.stat.bind(fs);
  fs.stat = async (path) => {
    fs.exists = exists;
    try {
      return await stat(path);
    } finally {
      fs.exists = (p) => !p.startsWith(".commandagi/") && exists(p);
    }
  };
  const session = createShellSession("");
  session.initialized = true;
  assert.equal(
    (
      await runShellLine(
        "cp .commandagi/computers/id/screen.structure.jsonl ~/backup.jsonl",
        session,
        fs,
      )
    ).status,
    0,
  );
  assert.equal(await readText(fs, "backup.jsonl"), "frame\n");
  assert.equal(
    (await runShellLine("cat .commandagi/computers/id/screen.structure.jsonl", session, fs)).out[0]!
      .text,
    "frame",
  );
});

test("cd and wildcard expansion discover directories without the synchronous cache", async () => {
  const fs = makeMemoryFs({ "mounted/data.txt": "data" });
  const stat = fs.stat.bind(fs);
  const readdir = fs.readdir.bind(fs);
  const directory = fs.isDir.bind(fs);
  fs.stat = async (path) => {
    fs.isDir = directory;
    try {
      return await stat(path);
    } finally {
      fs.isDir = () => false;
    }
  };
  fs.readdir = async (path) => {
    fs.isDir = directory;
    try {
      return await readdir(path);
    } finally {
      fs.isDir = () => false;
    }
  };
  fs.isDir = () => false;
  fs.glob = () => {
    throw new Error("cached glob must not run");
  };
  const session = createShellSession("");
  session.initialized = true;
  const result = await runShellLine("cd mounted; echo *.txt", session, fs);
  assert.equal(result.status, 0);
  assert.equal(result.out[0]?.text, "data.txt");
});

test("recursive copy preserves refined directory types and empty nested directories", async () => {
  const fs = makeMemoryFs({ "camera/frame.txt": "frame" });
  await fs.mkdir("camera", { type: "camera" });
  await fs.mkdir("camera/empty", { type: "repo" });
  const session = createShellSession("");
  session.initialized = true;
  assert.equal((await runShellLine("cp -r camera backup", session, fs)).status, 0);
  assert.equal((await fs.stat("backup")).type, "camera");
  assert.equal((await fs.stat("backup/empty")).type, "repo");
  assert.equal(await readText(fs, "backup/frame.txt"), "frame");
});

test("recursive copy refuses a descendant before creating it", async () => {
  const fs = makeMemoryFs({ "source/file": "contents" });
  const session = createShellSession("");
  session.initialized = true;
  assert.equal((await runShellLine("cp -r source source/backup", session, fs)).status, 1);
  assert.equal(fs.exists("source/backup"), false);
  assert.equal(await readText(fs, "source/file"), "contents");
});

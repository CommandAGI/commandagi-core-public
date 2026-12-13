import test from "node:test";
import assert from "node:assert/strict";
import { Filesystem, FsOperationError, mountForPath, normalizePath, type FsStore } from "./index";

function store(id: string): FsStore {
  const data = new Map<string, Uint8Array>();
  return {
    id,
    capabilities: {
      read: true,
      write: true,
      append: true,
      mkdir: true,
      move: true,
      remove: true,
      share: false,
      offline: true,
      range: true,
    },
    async stat(path) {
      const body = data.get(path);
      return body
        ? { id: id + path, name: path, path, type: "text", size: body.length, mtime: 0, etag: null }
        : null;
    },
    async readdir() {
      return [];
    },
    async read(path, options) {
      const all = data.get(path);
      if (!all) throw new Error("not_found");
      const offset = options?.offset ?? 0;
      const body = all.slice(
        offset,
        options?.length === undefined ? undefined : offset + options.length,
      );
      return { body, size: all.length, etag: null, range: { offset, length: body.length } };
    },
    async write(path, body) {
      data.set(path, body.slice());
    },
    async append(path, bytes) {
      const old = data.get(path) ?? new Uint8Array();
      const all = new Uint8Array(old.length + bytes.length);
      all.set(old);
      all.set(bytes, old.length);
      data.set(path, all);
    },
    async mkdir() {},
    async move(from, to) {
      const body = data.get(from);
      if (!body) throw new Error("not_found");
      data.set(to, body);
      data.delete(from);
    },
    async remove(path) {
      data.delete(path);
    },
  };
}

test("longest mount prefix respects segment boundaries and normalizes before lookup", () => {
  const mounts = [
    { id: "root", prefix: "/" },
    { id: "nested", prefix: "/mnt/data" },
  ];
  assert.deepEqual(mountForPath(mounts, "/mnt/data/a/../b"), { mount: mounts[1], path: "/b" });
  assert.equal(mountForPath(mounts, "/mnt/database/x").mount.id, "root");
  assert.equal(normalizePath("../../x", "/a"), "/x");
  assert.throws(() => mountForPath([...mounts, { id: "duplicate", prefix: "/mnt/data/" }], "/"));
  assert.throws(() => normalizePath("bad\0path"));
});

test("the same byte verbs dispatch across independent mounted stores", async () => {
  const a = store("a"),
    b = store("b");
  const fs = new Filesystem([
    { id: "a", prefix: "/", store: a },
    { id: "b", prefix: "/mounted", store: b },
  ]);
  await fs.write("/mounted/file", new Uint8Array([0xf0, 0x9f, 0x98, 0x80]));
  assert.equal(await a.stat("/mounted/file"), null);
  assert.deepEqual(
    (await fs.read("/mounted/file", { offset: 1, length: 2 })).body,
    new Uint8Array([0x9f, 0x98]),
  );
  await fs.append("/mounted/file", new Uint8Array([10]));
  assert.equal((await fs.stat("/mounted/file"))?.size, 5);
  await fs.copy("/mounted/file", "/backup", async (read) => read.body);
  assert.deepEqual((await fs.read("/backup")).body, new Uint8Array([0xf0, 0x9f, 0x98, 0x80, 10]));
  await fs.move("/mounted/file", "/mounted/renamed");
  assert.equal(await fs.stat("/mounted/file"), null);
  await assert.rejects(fs.move("/mounted/renamed", "/other"), FsOperationError);
  await fs.remove("/mounted/renamed");
  assert.equal(await fs.stat("/mounted/renamed"), null);
});

test("invalid byte positions and declared operation refusals fail before store mutation", async () => {
  const backing = store("read-only");
  backing.capabilities.write = false;
  const fs = new Filesystem([{ id: "ro", prefix: "/", store: backing }]);
  await assert.rejects(fs.write("/x", new Uint8Array([1])), { code: "unsupported" });
  for (const offset of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(fs.read("/x", { offset }), { code: "invalid_range" });
  assert.equal(await backing.stat("/x"), null);
});

test("dynamic mount discovery still uses the common prefix precedence", async () => {
  const backing = store("remote");
  let calls = 0;
  const fs = new Filesystem({
    mountsForPath: async (path) => {
      calls++;
      assert.equal(path, "/remote/x");
      return [{ id: "remote", prefix: "/remote", store: backing }];
    },
  });
  await fs.write("remote/./x", new Uint8Array([1]));
  assert.equal((await fs.read("/remote/x")).body[0], 1);
  assert.equal(calls, 2);
});

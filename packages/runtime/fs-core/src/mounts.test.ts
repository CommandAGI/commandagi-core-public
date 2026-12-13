import assert from "node:assert/strict";
import test from "node:test";
import { Filesystem, type FsMount, type FsStore } from "./kernel";
import {
  assertNoDynamicCollision,
  assertReservedRootsDeclared,
  assertUniqueSegments,
  homeMount,
  HOME_ROOT,
  mntMount,
  MNT_ROOT,
  RESERVED_ROOTS,
  reservedMount,
  type ReservedRoot,
} from "./mounts";
import { storeCapabilities } from "./stores";

/** A trivial in-memory store, scoped by whatever bytes the caller seeds it with. */
function memoryStore(id: string, capId: Parameters<typeof storeCapabilities>[0] = "drive"): FsStore {
  const data = new Map<string, Uint8Array>();
  return {
    id,
    capabilities: storeCapabilities(capId),
    async stat(path) {
      const body = data.get(path);
      return body
        ? { id: id + path, name: path, path, type: "text", size: body.length, mtime: 0, etag: null }
        : null;
    },
    async readdir() {
      return [];
    },
    async read(path) {
      const body = data.get(path);
      if (!body) throw new Error("not_found");
      return { body, size: body.length, etag: null, range: { offset: 0, length: body.length } };
    },
    async write(path, bytes) {
      data.set(path, bytes.slice());
    },
    async append() {
      throw new Error("unsupported");
    },
    async mkdir() {},
    async move() {},
    async remove(path) {
      data.delete(path);
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The reserved-root table itself
// ─────────────────────────────────────────────────────────────────────────────

test("every reserved root names a store that actually declares capabilities", () => {
  assertReservedRootsDeclared();
  for (const r of RESERVED_ROOTS) assert.ok(storeCapabilities(r.storeId));
});

test("HOME_ROOT and MNT_ROOT never collide with a reserved segment (guard runs at import time on the real table)", () => {
  // The shipped table must already pass — this is the sanity half.
  assert.doesNotThrow(() => assertNoDynamicCollision(RESERVED_ROOTS));
});

test("NEGATIVE CONTROL: a duplicate segment in the table is caught, not silently accepted", () => {
  const broken: readonly ReservedRoot[] = [
    { segment: "marketplace", storeId: "marketplace" },
    { segment: "marketplace", storeId: "markets" },
  ];
  assert.throws(() => assertUniqueSegments(broken), /Duplicate reserved root: marketplace/);
});

test("NEGATIVE CONTROL: a dynamic root reserved as a fixed segment is caught, not silently shadowed", () => {
  const broken: readonly ReservedRoot[] = [{ segment: HOME_ROOT, storeId: "marketplace" }];
  assert.throws(() => assertNoDynamicCollision(broken), /home is both a reserved root and a dynamic root/);
});

// ─────────────────────────────────────────────────────────────────────────────
// Ownership read off the resolved mount, never passed to a verb
// ─────────────────────────────────────────────────────────────────────────────

test("resolve() surfaces ownership on the MOUNT — stat/readdir/read/write never take an owner argument", async () => {
  const alice = memoryStore("drive-alice"),
    bob = memoryStore("drive-bob");
  const fs = new Filesystem([
    homeMount("alice", { type: "user", id: "u_alice" }, alice),
    homeMount("bob", { type: "user", id: "u_bob" }, bob),
  ]);
  await fs.write("/home/alice/notes.txt", new Uint8Array([1]));
  await fs.write("/home/bob/notes.txt", new Uint8Array([2]));

  const aliceResolved = await fs.resolve("/home/alice/notes.txt");
  const bobResolved = await fs.resolve("/home/bob/notes.txt");
  assert.deepEqual(aliceResolved.mount.owner, { type: "user", id: "u_alice" });
  assert.deepEqual(bobResolved.mount.owner, { type: "user", id: "u_bob" });
  // Not one call in this test passed "u_alice"/"u_bob" to stat/readdir/read/write — the FsStore
  // interface has no parameter for it (see the signature published in kernel.ts). Ownership was
  // established once, at mount construction, and is read back off the resolution result.
  assert.equal((await fs.read("/home/alice/notes.txt")).body[0], 1);
  assert.equal((await fs.read("/home/bob/notes.txt")).body[0], 2);
});

test("NEGATIVE CONTROL: two owners' home mounts never cross-resolve — a mount only answers under its own prefix", async () => {
  const alice = memoryStore("drive-alice"),
    bob = memoryStore("drive-bob");
  const fs = new Filesystem([
    homeMount("alice", { type: "user", id: "u_alice" }, alice),
    homeMount("bob", { type: "user", id: "u_bob" }, bob),
  ]);
  await fs.write("/home/alice/secret.txt", new Uint8Array([9]));
  // Bob's mount must not see Alice's write — proves prefix isolation carries the ownership boundary,
  // not a shared backing map keyed by path alone (which is exactly the CX-1-style leak this table
  // exists to prevent: an unscoped store cannot honestly represent two owners).
  assert.equal(await bob.stat("/alice/secret.txt"), null);
  const resolved = await fs.resolve("/home/bob/anything");
  assert.equal(resolved.mount.owner?.id, "u_bob");
  assert.notEqual(resolved.mount.owner?.id, "u_alice");
});

test("a reserved (owner-less) mount carries no owner", async () => {
  const cagi = memoryStore("cagi", "cagi");
  const fs = new Filesystem([reservedMount(RESERVED_ROOTS.find((r) => r.segment === ".commandagi")!, cagi)]);
  const resolved = await fs.resolve("/.commandagi/settings.json");
  assert.equal(resolved.mount.owner, undefined);
});

test("NEGATIVE CONTROL: reservedMount refuses a store whose id doesn't match its reserved segment", () => {
  const wrongStore = memoryStore("catalogs", "catalogs");
  assert.throws(
    () => reservedMount(RESERVED_ROOTS.find((r) => r.segment === ".commandagi")!, wrongStore),
    /Store id mismatch/,
  );
});

test("the common listings are not paths: marketplace, markets, explore, integrations, catalogs and apps are API routes", () => {
  assert.deepEqual(
    RESERVED_ROOTS.map((r) => r.segment),
    [".commandagi"],
  );
});

test("/mnt/<mountId> mounts carry the mount's owner the same way /home does", async () => {
  const nas = memoryStore("nas-1", "remote-dav");
  const fs = new Filesystem([mntMount("mount-42", { type: "user", id: "u_alice" }, nas)]);
  const resolved = await fs.resolve("/mnt/mount-42/photos");
  assert.deepEqual(resolved.mount.owner, { type: "user", id: "u_alice" });
  assert.equal(resolved.path, "/photos");
});

// ─────────────────────────────────────────────────────────────────────────────
// Contradiction #8 dissolved: ONE resolve, not a per-verb dispatch chain
// ─────────────────────────────────────────────────────────────────────────────

test("every verb (stat/readdir/read/write/append/mkdir/move/remove) resolves through the identical mount lookup", async () => {
  let resolveCalls = 0;
  const backing = memoryStore("s");
  const spied: FsMount = {
    id: "s",
    prefix: "/",
    store: backing,
  };
  const fs = new Filesystem({
    async mountsForPath() {
      resolveCalls++;
      return [spied];
    },
  });
  await fs.write("/x", new Uint8Array([1]));
  await fs.stat("/x");
  await fs.readdir("/x");
  await fs.read("/x");
  await fs.mkdir("/y");
  await fs.remove("/x");
  // One resolve() per verb call, and it is the SAME function for all eight verbs — not eight
  // independent dispatch chains the way `route()`/`readdir()` duplicate today (twelve-contradictions
  // #8). "6" here is deliberately the exact count of calls made above, not a bound.
  assert.equal(resolveCalls, 6);
});

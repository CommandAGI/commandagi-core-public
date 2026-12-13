/**
 * **Sending a pack as a stream** — what `git-upload-pack` answers a clone or a fetch with, made object
 * by object from the stored packs, so the answer is never held in memory.
 *
 *  - **A clone** (no common objects) gets every stored pack's objects as they are stored, one ranged read
 *    per pack, in one pack stream: the packs' headers and checksums are dropped, the object count is
 *    the sum, and the checksum is computed as the bytes pass. An offset delta's distance is rewritten
 *    (an object stored in two packs is sent once, which moves what follows). Loose objects follow.
 *    Objects no ref reaches are sent too; a clone keeps them as dangling objects, which git allows.
 *  - **A fetch** (the client has some commits) gets only the objects the new commits add: each new
 *    commit's tree is compared with its parents' trees by path, and only what differs is sent. An object
 *    is copied as stored when it is whole or when its delta base was sent before it; else it is rebuilt
 *    whole and deflated again (the client may not have the base).
 */
import { deflate } from "pako";
import {
  OBJ_OFS_DELTA,
  OBJ_REF_DELTA,
  OidTable,
  TYPE_NAME,
  hex,
  type BaseType,
} from "./packfile";
import { MAX_HEADER, parseEntryHeader, type PackIndex, type Packs } from "./packs";

/** A copy longer than this is streamed, not read into memory. */
const STREAM_COPY = 1024 * 1024;

export interface PackPlan {
  /** Objects in the pack (its header). */
  count: number;
  /** The pack's object entries, in order (no header, no checksum). */
  entries: () => AsyncGenerator<Uint8Array>;
}

/** An entry's type and size: 4 bits of type, then the size in groups of 7 bits. */
function typeSize(kind: number, size: number): number[] {
  const out: number[] = [];
  let c = (kind << 4) | (size % 16);
  let rest = Math.floor(size / 16);
  while (rest > 0) {
    out.push(c | 0x80);
    c = rest % 128;
    rest = Math.floor(rest / 128);
  }
  out.push(c);
  return out;
}

/** An offset delta's distance back to its base, as git writes it. */
function ofsDistance(rel: number): number[] {
  const out = [rel % 128];
  let n = Math.floor(rel / 128);
  while (n > 0) {
    n -= 1;
    out.unshift(0x80 | n % 128);
    n = Math.floor(n / 128);
  }
  return out;
}

function deltaHeader(size: number, rel: number | null, base: Uint8Array): Uint8Array {
  if (rel !== null) return Uint8Array.from([...typeSize(OBJ_OFS_DELTA, size), ...ofsDistance(rel)]);
  const head = typeSize(OBJ_REF_DELTA, size);
  const out = new Uint8Array(head.length + 20);
  out.set(head);
  out.set(base, head.length);
  return out;
}

/** A whole object as a pack entry. */
function wholeEntry(type: string, data: Uint8Array): Uint8Array[] {
  return [
    Uint8Array.from(typeSize(TYPE_NAME.indexOf(type as never) as BaseType, data.length)),
    deflate(data, { level: 1 }),
  ];
}

/**
 * Every object of the stored packs (each once) and the given loose objects. `ofsDelta` is whether the
 * client takes offset deltas; without it they are sent as ref deltas.
 */
export function planAll(packs: Packs, loose: string[], ofsDelta: boolean): PackPlan {
  const list = packs.packs;
  const first: number[] = [];
  let total = 0;
  for (const p of list) {
    first.push(total);
    total += p.count;
  }
  // Oids in send order, to send an object stored in two packs once.
  const oids = new Uint8Array(total * 20);
  for (let p = 0; p < list.length; p++) {
    const { positions } = list[p]!.order();
    for (let k = 0; k < positions.length; k++)
      oids.set(list[p]!.oidAt(positions[k]!), (first[p]! + k) * 20);
  }
  const table = new OidTable(oids, total);
  const canon = new Int32Array(total);
  let unique = 0;
  for (let g = 0; g < total; g++) {
    const f = table.find(oids.subarray(g * 20, g * 20 + 20));
    if (f < 0) {
      table.add(g);
      canon[g] = g;
      unique++;
    } else canon[g] = f;
  }
  const looseOnly = loose.filter((oid) => !packs.locate(oid));

  return {
    count: unique + looseOnly.length,
    async *entries() {
      const outPos = new Float64Array(total);
      let out = 12;
      for (let p = 0; p < list.length; p++) {
        const pack = list[p]!;
        if (!pack.count) continue;
        const { offsets } = pack.order();
        const end = pack.packSize - 20;
        const src = await packs.stream(pack, offsets[0]!, end);
        for (let k = 0; k < offsets.length; k++) {
          const g = first[p]! + k;
          const length = (k + 1 < offsets.length ? offsets[k + 1]! : end) - offsets[k]!;
          if (canon[g] !== g) {
            await src.discard(length);
            continue;
          }
          outPos[g] = out;
          const raw = await src.bytes(Math.min(length, MAX_HEADER));
          const head = parseEntryHeader(raw, offsets[k]!);
          if (head.kind === OBJ_OFS_DELTA) {
            const base = canon[first[p]! + pack.rankOf(head.baseOffset!)]!;
            const rewritten = deltaHeader(
              head.size,
              ofsDelta ? out - outPos[base]! : null,
              oids.subarray(base * 20, base * 20 + 20),
            );
            out += rewritten.length;
            yield rewritten;
            const rest = raw.subarray(head.length);
            out += rest.length;
            yield rest;
          } else {
            out += raw.length;
            yield raw;
          }
          let left = length - raw.length;
          out += left;
          while (left > 0) {
            const v = await src.view();
            if (!v.length) throw new Error(`${pack.packKey} ends early`);
            const take = Math.min(left, v.length);
            yield v.subarray(0, take);
            src.skip(take);
            left -= take;
          }
        }
      }
      for (const oid of looseOnly) {
        const obj = await packs.readLoose(oid);
        if (!obj) throw new Error(`loose object ${oid} is gone`);
        yield* wholeEntry(obj.type, obj.data);
      }
    },
  };
}

/** The given objects (each once), in pack order so a delta's base in the set is sent before it. */
export function planObjects(packs: Packs, oids: string[], ofsDelta: boolean): PackPlan {
  const placed = oids.map((oid) => ({ oid, at: packs.locate(oid) }));
  placed.sort((a, b) =>
    !a.at || !b.at
      ? (a.at ? 0 : 1) - (b.at ? 0 : 1)
      : a.at.pack.id - b.at.pack.id || a.at.offset - b.at.offset,
  );
  return {
    count: placed.length,
    async *entries() {
      const sent = new Map<string, number>();
      let out = 12;
      for (const { oid, at } of placed) {
        sent.set(oid, out);
        if (!at) {
          const obj = await packs.readLoose(oid);
          if (!obj) throw new Error(`the repository lacks ${oid}`);
          for (const part of wholeEntry(obj.type, obj.data)) {
            out += part.length;
            yield part;
          }
          continue;
        }
        const { pack, offset } = at;
        const end = pack.endOf(offset);
        const head = await packs.header(pack, offset);
        let copyFrom = offset;
        if (head.kind === OBJ_OFS_DELTA || head.kind === OBJ_REF_DELTA) {
          const baseOid =
            head.kind === OBJ_OFS_DELTA ? pack.oidAtOffset(head.baseOffset!) : head.baseOid!;
          const base = sent.get(hex(baseOid));
          if (base === undefined) {
            // The client may not have the base: send the object whole.
            const obj = await packs.readAt(pack, offset);
            for (const part of wholeEntry(obj.type, obj.data)) {
              out += part.length;
              yield part;
            }
            continue;
          }
          const rewritten = deltaHeader(head.size, ofsDelta ? out - base : null, baseOid);
          out += rewritten.length;
          yield rewritten;
          copyFrom = offset + head.length;
        }
        for await (const part of copy(packs, pack, copyFrom, end)) {
          out += part.length;
          yield part;
        }
      }
    },
  };
}

async function* copy(
  packs: Packs,
  pack: PackIndex,
  start: number,
  end: number,
): AsyncGenerator<Uint8Array> {
  if (end - start <= STREAM_COPY) {
    yield await packs.bytes(pack, start, end);
    return;
  }
  const src = await packs.stream(pack, start, end);
  let left = end - start;
  while (left > 0) {
    const v = await src.view();
    if (!v.length) throw new Error(`${pack.packKey} ends early`);
    const take = Math.min(left, v.length);
    yield v.subarray(0, take);
    src.skip(take);
    left -= take;
  }
}

// ─── which objects a fetch needs ────────────────────────────────────────────────

const dec = new TextDecoder();

export interface CommitInfo {
  tree: string;
  parents: string[];
  time: number;
}

export function parseCommit(data: Uint8Array): CommitInfo {
  const text = dec.decode(data.subarray(0, findBody(data)));
  const tree = /^tree ([0-9a-f]{40})/m.exec(text)?.[1] ?? "";
  const parents = [...text.matchAll(/^parent ([0-9a-f]{40})/gm)].map((m) => m[1]!);
  const time = Number(/^committer .* (\d+) [+-]\d{4}$/m.exec(text)?.[1] ?? 0);
  return { tree, parents, time };
}

/** Where a commit's headers end (the blank line before its message). */
function findBody(data: Uint8Array): number {
  for (let i = 0; i + 1 < data.length; i++)
    if (data[i] === 10 && data[i + 1] === 10) return i;
  return data.length;
}

interface TreeEntry {
  name: string;
  mode: string;
  oid: string;
}

function parseTree(data: Uint8Array): TreeEntry[] {
  const out: TreeEntry[] = [];
  let i = 0;
  while (i < data.length) {
    const sp = data.indexOf(32, i);
    const nul = data.indexOf(0, sp);
    out.push({
      mode: dec.decode(data.subarray(i, sp)),
      name: dec.decode(data.subarray(sp + 1, nul)),
      oid: hex(data.subarray(nul + 1, nul + 21)),
    });
    i = nul + 21;
  }
  return out;
}

/**
 * The objects reachable from `wants` that the client lacks, given `commons`: commits the client has
 * (with all their history). Commits are walked newest first until no commit left to look at is new;
 * each new commit's tree is compared with its parents' trees by path.
 */
export async function objectsToSend(
  packs: Packs,
  wants: string[],
  commons: string[],
  /** Commits whose parents are not walked: the repo's shallow boundary and the client's. */
  shallow: Set<string> = new Set(),
): Promise<string[]> {
  const send: string[] = [];
  const sent = new Set<string>();
  const add = (oid: string) => {
    if (sent.has(oid)) return false;
    sent.add(oid);
    send.push(oid);
    return true;
  };
  const read = async (oid: string) => {
    const obj = await packs.read(oid);
    if (!obj) throw new Error(`the repository lacks ${oid}`);
    return obj;
  };

  /** A tag's target, peeled to a commit; tags on the way are sent when `want`. */
  const peel = async (oid: string, want: boolean): Promise<string | null> => {
    for (;;) {
      const obj = want ? await read(oid) : await packs.read(oid);
      if (!obj) return null;
      if (obj.type === "commit") return oid;
      if (want && obj.type === "tree") await walkTree(oid, []);
      else if (want) add(oid);
      if (obj.type !== "tag") return null;
      oid = /^object ([0-9a-f]{40})/m.exec(dec.decode(obj.data))![1]!;
    }
  };

  const commits = new Map<string, CommitInfo>();
  const commit = async (oid: string): Promise<CommitInfo | null> => {
    let info = commits.get(oid);
    if (!info) {
      const obj = await packs.read(oid);
      if (!obj || obj.type !== "commit") return null;
      info = parseCommit(obj.data);
      commits.set(oid, info);
    }
    return info;
  };

  const UNINTERESTING = 1;
  const QUEUED = 2;
  const flags = new Map<string, number>();
  const heap: Array<{ oid: string; time: number }> = [];
  let interesting = 0;
  const pushHeap = (item: { oid: string; time: number }) => {
    heap.push(item);
    for (let i = heap.length - 1; i > 0; ) {
      const up = (i - 1) >> 1;
      if (heap[up]!.time >= heap[i]!.time) break;
      [heap[up], heap[i]] = [heap[i]!, heap[up]!];
      i = up;
    }
  };
  const popHeap = () => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]!.time > heap[m]!.time) m = l;
        if (r < heap.length && heap[r]!.time > heap[m]!.time) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };
  /** Mark a commit the client has, and the known commits below it. */
  const markHave = (oid: string) => {
    const stack = [oid];
    while (stack.length) {
      const o = stack.pop()!;
      const f = flags.get(o);
      if (f === undefined || f & UNINTERESTING) continue;
      flags.set(o, f | UNINTERESTING);
      if (f & QUEUED) interesting--;
      if (!shallow.has(o)) for (const p of commits.get(o)?.parents ?? []) stack.push(p);
    }
  };
  const enqueue = async (oid: string, have: boolean) => {
    const f = flags.get(oid);
    if (f !== undefined) {
      if (have) markHave(oid);
      return;
    }
    const info = await commit(oid);
    if (!info) {
      if (!have) throw new Error(`the repository lacks commit ${oid}`);
      return;
    }
    flags.set(oid, QUEUED | (have ? UNINTERESTING : 0));
    if (!have) interesting++;
    pushHeap({ oid, time: info.time });
  };

  for (const c of commons) {
    const peeled = await peel(c, false);
    if (peeled) await enqueue(peeled, true);
  }
  for (const w of wants) {
    const peeled = await peel(w, true);
    if (peeled) await enqueue(peeled, false);
  }
  const fresh: string[] = [];
  while (heap.length && interesting > 0) {
    const { oid } = popHeap();
    const f = flags.get(oid)!;
    flags.set(oid, f & ~QUEUED);
    const have = !!(f & UNINTERESTING);
    if (!have) {
      interesting--;
      fresh.push(oid);
    }
    if (shallow.has(oid)) continue;
    for (const p of commits.get(oid)!.parents) await enqueue(p, have);
  }

  const treeOf = async (oid: string) => (await commit(oid))?.tree ?? null;
  const entriesOf = async (oid: string) => {
    const obj = await packs.read(oid);
    return new Map(obj && obj.type === "tree" ? parseTree(obj.data).map((e) => [e.name, e]) : []);
  };
  /** Send `tree` and what in it differs from every one of `bases` (the same path in the parents). */
  async function walkTree(tree: string, bases: string[]): Promise<void> {
    if (bases.includes(tree) || !add(tree)) return;
    const own = await read(tree);
    if (own.type !== "tree") throw new Error(`${tree} is not a tree`);
    const baseEntries: Array<Map<string, TreeEntry>> = [];
    for (const b of bases) baseEntries.push(await entriesOf(b));
    for (const e of parseTree(own.data)) {
      if (e.mode === "160000") continue; // a submodule's commit is not in this repository
      const same = baseEntries.map((b) => b.get(e.name));
      if (same.some((x) => x?.oid === e.oid)) continue;
      if (e.mode === "40000")
        await walkTree(
          e.oid,
          same.filter((x): x is TreeEntry => !!x && x.mode === "40000").map((x) => x.oid),
        );
      else add(e.oid);
    }
  }

  for (const oid of fresh) {
    if ((flags.get(oid)! & UNINTERESTING) !== 0) continue;
    add(oid);
    const info = commits.get(oid)!;
    const bases: string[] = [];
    for (const p of info.parents) {
      const t = await treeOf(p);
      if (t) bases.push(t);
    }
    await walkTree(info.tree, bases);
  }
  return send;
}

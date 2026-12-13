/**
 * A PORTABLE GIF DECODER, for the first frame: what a document shows when a GIF is placed in it as a picture.
 *
 * What it reads: GIF87a and GIF89a; the global colour table and a frame's local one; the graphic control extension's
 * transparent index; interlaced frames; LZW with growing code sizes, clear codes, and the deferred clear (a full
 * table that the encoder keeps using at 12 bits).
 *
 * The first frame is drawn on the logical screen at its offset. Every pixel it does not cover, and every pixel of the
 * transparent index, is transparent black. The background colour index is not painted: browsers do not paint it
 * either. Later frames of an animation are not read.
 */

import { createSurface, defaultDescriptor, setSample, type Sample, type Surface2D, type SurfaceDescriptor } from "../surface.js";

export function isGif(bytes: Uint8Array): boolean {
  // "GIF87a" or "GIF89a"
  return (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  );
}

const MAX_CODES = 4096;

/**
 * Undo GIF's LZW into `count` colour indexes. `at` is the minimum-code-size byte; the data follows it in sub-blocks.
 */
function unpackLzw(bytes: Uint8Array, at: number, count: number): Uint8Array {
  const minimum = bytes[at++]!;
  if (minimum < 1 || minimum > 11) throw new Error(`gif: an LZW minimum code size of ${minimum} is not valid`);
  const clear = 1 << minimum;
  const end = clear + 1;
  const out = new Uint8Array(count);
  // Each code is the string of its prefix code followed by one index; `first` is the first index of that string.
  const prefix = new Uint16Array(MAX_CODES);
  const suffix = new Uint8Array(MAX_CODES);
  const first = new Uint8Array(MAX_CODES);
  const length = new Uint16Array(MAX_CODES);
  for (let code = 0; code < clear; code++) {
    suffix[code] = code;
    first[code] = code;
    length[code] = 1;
  }

  let size = minimum + 1;
  let next = end + 1;
  let previous = -1;
  let written = 0;
  let hold = 0;
  let held = 0;
  for (let block = bytes[at++]; block; block = bytes[at++]) {
    if (at + block > bytes.length) throw new Error("gif: the image data is truncated");
    for (const stop = at + block; at < stop; ) {
      hold |= bytes[at++]! << held;
      held += 8;
      while (held >= size) {
        const code = hold & ((1 << size) - 1);
        hold >>>= size;
        held -= size;
        if (code === clear) {
          size = minimum + 1;
          next = end + 1;
          previous = -1;
          continue;
        }
        if (code === end) return finish(out, written);
        // A code may name the entry that this very step adds: the previous string plus its own first index.
        if (code > next || (code === next && previous < 0)) throw new Error(`gif: LZW code ${code} is not in the table`);
        if (previous >= 0 && next < MAX_CODES) {
          prefix[next] = previous;
          first[next] = first[previous]!;
          suffix[next] = code === next ? first[previous]! : first[code]!;
          length[next] = length[previous]! + 1;
          next++;
          // The code size grows when the table fills it, and stays at 12 bits when the table is full: the encoder
          // may go on with the full table until it sends a clear code.
          if (next === 1 << size && size < 12) size++;
        }
        // Write the string from its last index back to its first. Pixels past the frame are dropped.
        const span = length[code]!;
        let to = written + span - 1;
        for (let walk = code; to >= written; walk = prefix[walk]!, to--) {
          if (to < count) out[to] = suffix[walk]!;
        }
        written += span;
        previous = code;
        if (written >= count) return out;
      }
    }
  }
  return finish(out, written);
}

function finish(out: Uint8Array, written: number): Uint8Array {
  if (written < out.length) throw new Error(`gif: the image data ends after ${written} of ${out.length} pixels`);
  return out;
}

/** Skip a chain of data sub-blocks; returns the offset after its terminator. */
function skipBlocks(bytes: Uint8Array, at: number): number {
  while (at < bytes.length && bytes[at]) at += bytes[at]! + 1;
  return at + 1;
}

/**
 * Decode the first frame of a GIF into a {@link Surface2D} the size of the logical screen.
 *
 * An animation gives its first frame; nothing here says so, because a still GIF and the first frame of an animation
 * are the same bytes.
 */
export function decodeGif(bytes: Uint8Array, descriptor?: SurfaceDescriptor): Surface2D {
  if (!isGif(bytes)) throw new Error("not a GIF");
  if (bytes.length < 13) throw new Error("gif: the file ends inside its header");
  const u16 = (at: number): number => bytes[at]! | (bytes[at + 1]! << 8);
  const width = u16(6);
  const height = u16(8);
  if (!width || !height) throw new Error("gif: the logical screen has no size");
  let at = 13;
  let table: Uint8Array | null = null;
  if (bytes[10]! & 0x80) {
    const size = 3 << ((bytes[10]! & 7) + 1);
    table = bytes.subarray(at, at + size);
    at += size;
  }

  let transparent = -1;
  while (at < bytes.length) {
    const kind = bytes[at++]!;
    if (kind === 0x3b) break; // trailer
    if (kind === 0x21) {
      const label = bytes[at++]!;
      // Graphic control: a flags byte, a delay, and the transparent index. It applies to the image that follows.
      if (label === 0xf9 && bytes[at] === 4) transparent = bytes[at + 1]! & 1 ? bytes[at + 4]! : -1;
      at = skipBlocks(bytes, at);
      continue;
    }
    if (kind !== 0x2c) throw new Error(`gif: block type 0x${kind.toString(16)} is not known`);

    const left = u16(at);
    const top = u16(at + 2);
    const frameWidth = u16(at + 4);
    const frameHeight = u16(at + 6);
    const flags = bytes[at + 8]!;
    at += 9;
    if (flags & 0x80) {
      const size = 3 << ((flags & 7) + 1);
      table = bytes.subarray(at, at + size);
      at += size;
    }
    if (!table) throw new Error("gif: the first frame has no colour table");
    const colours = Math.floor(table.length / 3);
    const indexes = unpackLzw(bytes, at, frameWidth * frameHeight);

    // An interlaced frame stores its rows in four passes: every 8th from 0, every 8th from 4, every 4th from 2,
    // every 2nd from 1.
    const rows = new Uint32Array(frameHeight);
    if (flags & 0x40) {
      let n = 0;
      for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]] as const) {
        for (let y = start; y < frameHeight; y += step) rows[n++] = y;
      }
    } else for (let y = 0; y < frameHeight; y++) rows[y] = y;

    const base = descriptor ?? defaultDescriptor(width, height);
    const out = createSurface({ ...base, extent: { width, height } });
    const px: Sample = [0, 0, 0, 1];
    for (let row = 0; row < frameHeight; row++) {
      const y = top + rows[row]!;
      for (let x = 0; x < frameWidth; x++) {
        const index = indexes[row * frameWidth + x]!;
        if (index === transparent) continue;
        if (index >= colours) throw new Error(`gif: colour index ${index} is outside the ${colours}-entry colour table`);
        px[0] = table[index * 3]! / 255;
        px[1] = table[index * 3 + 1]! / 255;
        px[2] = table[index * 3 + 2]! / 255;
        // A frame that reaches past the logical screen is cut at its edge: `setSample` ignores what is outside.
        setSample(out, left + x, y, px);
      }
    }
    return out;
  }
  throw new Error("gif: the file has no image");
}

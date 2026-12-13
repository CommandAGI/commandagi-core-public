import { constants } from "node:fs";
import { open } from "node:fs/promises";

/** The native decoder is untrusted. Never follow its result symlink in the unsandboxed parent,
 * and read a bounded regular inode through the same descriptor that was checked. */
export async function readBlenderResult(path: string, maximum: number): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > maximum)
      throw new Error("Blender result must be a bounded private regular file");
    const bytes = Buffer.alloc(maximum + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maximum) throw new Error("Decoded Blender scene exceeds the output budget");
    return JSON.parse(bytes.subarray(0, length).toString("utf8"));
  } finally {
    await file.close();
  }
}

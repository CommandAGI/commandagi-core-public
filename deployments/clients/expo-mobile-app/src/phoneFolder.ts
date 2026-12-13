/**
 * The phone's offered folder (docs/addresses.md § mounts and clones): one folder of the app's own documents,
 * `<documents>/Offered/`, that the person offers their account. While the phone is online it is the folder
 * `cloud://home/<account>/<phone>/Files/`, read live from here through the `home_*` controls; while it is offline
 * the account lists it as offline and refuses reads. iOS and Android give an app no other folder it may serve without
 * a picker grant that lapses, so the offered folder is the app's own: what the person puts in it (the Files app on
 * iOS, a share into the app) is what the account sees.
 *
 * A path that leaves the folder (`..`) is refused as `not_exported`, as the desktop broker does.
 */
import * as FileSystem from "expo-file-system";
import type { FileBroker, FileBrokerEntry, FileBrokerStat, OfferedFolder } from "@commandagi/host-core";

/** The offered folder's id on the wire (`home_*` controls' `mountId`) and its name in the account's home. */
export const PHONE_FOLDER: OfferedFolder = { mountId: "phone-files", name: "Files" };
/** The most bytes one read answers, as the desktop broker caps a read. */
export const READ_MAX = 4 * 1024 * 1024;

/** The part of expo-file-system the broker uses (a test gives its own). */
export interface PhoneFiles {
  documentDirectory: string | null;
  getInfoAsync(uri: string, options?: { size?: boolean }): Promise<{ exists: boolean; isDirectory?: boolean; size?: number; modificationTime?: number }>;
  readDirectoryAsync(uri: string): Promise<string[]>;
  readAsStringAsync(uri: string, options: { encoding: "base64"; position?: number; length?: number }): Promise<string>;
  writeAsStringAsync(uri: string, contents: string, options: { encoding: "base64" }): Promise<void>;
  makeDirectoryAsync(uri: string, options: { intermediates: boolean }): Promise<void>;
}

/** A path inside the offered folder, `a/b` form, or a throw when it would leave it. */
export function insideFolder(path: string): string {
  // A leading slash names the folder's own root, as the platform's relay sends it.
  const parts = path.split("/").filter((p) => p && p !== ".");
  if (parts.some((p) => p === ".." || p.includes("\\"))) throw new Error("not_exported");
  return parts.join("/");
}

const decodedLength = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

export class PhoneFolderBroker implements FileBroker {
  private readonly fs: PhoneFiles;
  private readonly writable: boolean;

  constructor({ fs = FileSystem as unknown as PhoneFiles, writable = false }: { fs?: PhoneFiles; writable?: boolean } = {}) {
    this.fs = fs;
    this.writable = writable;
  }

  /** The folder's uri; made the first time it is asked for. */
  private async root(): Promise<string> {
    if (!this.fs.documentDirectory) throw new Error("not_exported");
    const root = `${this.fs.documentDirectory}Offered/`;
    const info = await this.fs.getInfoAsync(root);
    if (!info.exists) await this.fs.makeDirectoryAsync(root, { intermediates: true });
    return root;
  }

  private async uri(path: string): Promise<string> {
    const rel = insideFolder(path);
    return `${await this.root()}${rel.split("/").map(encodeURIComponent).join("/")}`;
  }

  available(): boolean {
    return !!this.fs.documentDirectory;
  }

  async stat(path: string): Promise<FileBrokerStat> {
    const info = await this.fs.getInfoAsync(await this.uri(path), { size: true });
    if (!info.exists) return { exists: false, isDir: false, size: 0, mtime: 0 };
    return { exists: true, isDir: !!info.isDirectory, size: info.size ?? 0, mtime: Math.floor((info.modificationTime ?? 0) * 1000) };
  }

  async list(path: string): Promise<FileBrokerEntry[]> {
    const dir = await this.uri(path);
    const info = await this.fs.getInfoAsync(dir);
    if (!info.exists || !info.isDirectory) throw new Error("not_found");
    const base = dir.endsWith("/") ? dir : `${dir}/`;
    const out: FileBrokerEntry[] = [];
    for (const name of await this.fs.readDirectoryAsync(dir)) {
      const s = await this.fs.getInfoAsync(`${base}${encodeURIComponent(name)}`, { size: true }).catch(() => null);
      if (!s?.exists) continue;
      out.push({ name, isDir: !!s.isDirectory, size: s.isDirectory ? 0 : (s.size ?? 0), mtime: Math.floor((s.modificationTime ?? 0) * 1000) });
    }
    return out;
  }

  async read(path: string, opts: { offset?: number; length?: number } = {}): Promise<{ base64: string; size: number; eof: boolean }> {
    const uri = await this.uri(path);
    const info = await this.fs.getInfoAsync(uri, { size: true });
    if (!info.exists || info.isDirectory) throw new Error("not_found");
    const size = info.size ?? 0, offset = Math.max(0, opts.offset ?? 0), length = Math.min(opts.length ?? READ_MAX, READ_MAX, Math.max(0, size - offset));
    const base64 = length > 0 ? await this.fs.readAsStringAsync(uri, { encoding: "base64", position: offset, length }) : "";
    return { base64, size, eof: offset + length >= size };
  }

  async write(path: string, base64: string): Promise<{ ok: boolean; bytes: number }> {
    if (!this.writable) throw new Error("not_writable");
    await this.fs.writeAsStringAsync(await this.uri(path), base64, { encoding: "base64" });
    return { ok: true, bytes: decodedLength(base64) };
  }

  async tail(path: string, opts: { after?: number; maxBytes?: number } = {}): Promise<{ base64: string; next: number; eof: boolean }> {
    const after = Math.max(0, opts.after ?? 0);
    const r = await this.read(path, { offset: after, length: opts.maxBytes ?? READ_MAX });
    return { base64: r.base64, next: after + decodedLength(r.base64), eof: r.eof };
  }
}

/**
 * Canonical bytes and digests for the coordination contract.
 *
 * Every hash the contract publishes (kernel, law, engine, RFC, determination) is sha256 over a domain tag and the
 * canonical JSON of the object: keys sorted, no whitespace, integers only where money or votes are involved. Anyone
 * can recompute it from the record alone. Pure, Worker + Node (Web Crypto).
 */

/** Canonical JSON: object keys sorted recursively; refuses undefined, NaN, ±Infinity, functions and symbols. */
export function canonicalJson(value: unknown): string {
  return write(value, "$");
}

function write(v: unknown, path: string): string {
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean":
      return v ? "true" : "false";
    case "number":
      if (!Number.isFinite(v)) throw new Error(`canonicalJson: non-finite number at ${path}`);
      return JSON.stringify(v);
    case "string":
      return JSON.stringify(v);
    case "object": {
      if (Array.isArray(v)) return `[${v.map((x, i) => write(x, `${path}[${i}]`)).join(",")}]`;
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o)
        .filter((k) => o[k] !== undefined)
        .sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${write(o[k], `${path}.${k}`)}`).join(",")}}`;
    }
    default:
      throw new Error(`canonicalJson: unsupported ${typeof v} at ${path}`);
  }
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `sha256("cc:<domain>:v4\n" + canonicalJson(value))`, lowercase hex. */
export function contractHash(domain: string, value: unknown): Promise<string> {
  return sha256Hex(`cc:${domain}:v4\n${canonicalJson(value)}`);
}

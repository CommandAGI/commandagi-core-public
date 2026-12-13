// External HTTP ingress validation for the ANSUR reference bake.
// Header validation prevents accepting a 200 HTML error page as published source data.
export async function fetchReferenceBytes(baseUrl: string, name: string, expectType: string): Promise<Buffer> {
  const res = await fetch(`${baseUrl}/${name}`);
  if (!res.ok) throw new Error(`GET ${name} → ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  // The http:// host answers 200 with an SPA shell for every path. A status check alone would take it.
  if (!type.includes(expectType))
    throw new Error(`GET ${name} → content-type ${type}, expected ${expectType}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 100_000) throw new Error(`GET ${name} → only ${buf.length} bytes`);
  return buf;
}


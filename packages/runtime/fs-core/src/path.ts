/** Canonical UNIX path, independent of host OS. Parent traversal cannot escape the namespace root. */
export function normalizePath(path: string, cwd = "/"): string {
  if (path.includes("\0")) throw new Error("A filesystem path cannot contain NUL");
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : `${cwd}/${path}`).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
}
export function pathWithin(path: string, prefix: string): boolean {
  return prefix === "/" || path === prefix || path.startsWith(prefix + "/");
}

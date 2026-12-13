/** Keyword search over a tool catalog (search_tools): types for tool-search.js. */
export interface SearchedTool {
    name: string;
    tier: "hot" | "sdk";
    summary: string;
    argKeys: string[];
    required: string[];
}
export declare function searchToolCatalog(
    tools: readonly { name: string; description: string; inputSchema?: unknown }[],
    query: string,
    opts?: { limit?: number; exclude?: ReadonlySet<string>; tierOf?: (name: string) => "hot" | "sdk" },
): SearchedTool[];

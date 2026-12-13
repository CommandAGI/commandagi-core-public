/** Types for markdown.js: the block and inline nodes a caller outside the shell reads (headings, paragraphs, their text). */
export interface MarkdownNode {
  type: string;
  value?: string;
  level?: number;
  children?: MarkdownNode[];
  [key: string]: unknown;
}
export declare function parseMarkdown(source: string): { children: MarkdownNode[]; [key: string]: unknown };

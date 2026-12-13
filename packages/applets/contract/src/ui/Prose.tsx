/**
 * WORDS A PARTY WROTE (an RFC's body, a submission, a response), drawn as Markdown.
 *
 * The text is another party's, so it is untrusted: `MarkdownTree` makes elements from text only, loads no image and
 * links only http, https and mailto (its header). A line break the writer typed stays a line break.
 */
import { useMemo } from "react";
import { MarkdownTree } from "@commandagi/ui";
import { parseMarkdown } from "@commandagi/world/markdown.js";

export function Prose({ text, className }: { text: string; className?: string }) {
  const tree = useMemo(() => parseMarkdown(text), [text]);
  return <MarkdownTree tree={tree} className={className} />;
}

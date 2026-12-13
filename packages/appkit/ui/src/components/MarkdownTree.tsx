import * as React from "react";

/**
 * MARKDOWN FOR THE APPLETS: draws the node tree of `parseMarkdown` (`@commandagi/world/markdown.js`) as React
 * elements, in the `.ca-md` look of the web app's `Markdown` (its globals.css; the workbench's app stylesheet takes
 * the same rules).
 *
 * The kit depends on no parser, so the caller parses: `<MarkdownTree tree={parseMarkdown(text)} />`. A package that
 * has the web app's `Markdown` (react-markdown, code colours, Mermaid) uses that one instead.
 *
 * SAFE FOR UNTRUSTED TEXT (a submission, a listing, another party's words). The parser never yields HTML: raw HTML
 * in the source is literal text, and every node here is an element React makes from text. A link is an anchor only
 * for http, https and mailto; any other address is drawn as its words. An image is never loaded: a remote address
 * would tell its server who read the page, so it is drawn as a link with the image's alt text.
 */
/** A node as the parser types it (`@commandagi/world/markdown.d.ts`): the fields every node has, the rest unnamed. */
export interface MarkdownNode {
  type: string;
  value?: string;
  level?: number;
  children?: MarkdownNode[];
  [key: string]: unknown;
}
/** The fields this file reads (markdown.js's header comment lists them by node). */
interface Node {
  type: string;
  children?: Node[];
  value?: string;
  level?: number;
  text?: string;
  ordered?: boolean;
  start?: number;
  tight?: boolean;
  items?: Node[];
  task?: boolean | null;
  align?: (string | null)[];
  head?: Node[][];
  rows?: Node[][][];
  href?: string;
  src?: string;
  alt?: string;
  title?: string;
}

const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

function link(href: string | undefined, title: string | undefined, children: React.ReactNode, key: number) {
  if (!href || !SAFE_LINK.test(href.trim())) return <React.Fragment key={key}>{children}</React.Fragment>;
  return (
    <a key={key} href={href.trim()} title={title} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  );
}

function inline(nodes: Node[] | undefined): React.ReactNode[] {
  return (nodes ?? []).map((n, i) => {
    switch (n.type) {
      case "text":
        return n.value ?? "";
      case "strong":
        return <strong key={i}>{inline(n.children)}</strong>;
      case "em":
        return <em key={i}>{inline(n.children)}</em>;
      case "del":
        return <del key={i}>{inline(n.children)}</del>;
      case "code":
        return <code key={i}>{n.value}</code>;
      case "break":
        return <br key={i} />;
      case "link":
        return link(n.href, n.title, inline(n.children), i);
      case "image":
        return link(n.src, n.title, n.alt || n.src || "", i);
      default:
        return n.value ?? inline(n.children);
    }
  });
}

/** A tight list's item holds one paragraph: its words go straight into the `<li>`, as Markdown draws it. */
function item(n: Node, tight: boolean): React.ReactNode {
  const kids = n.children ?? [];
  const body = kids.map((k, i) => (tight && k.type === "paragraph" ? <React.Fragment key={i}>{inline(k.children)}</React.Fragment> : block(k, i)));
  if (n.task === true || n.task === false)
    return (
      <>
        <input type="checkbox" checked={n.task} readOnly disabled /> {body}
      </>
    );
  return body;
}

function block(n: Node, key: number): React.ReactNode {
  switch (n.type) {
    case "heading": {
      const Tag = `h${Math.min(6, Math.max(1, n.level ?? 1))}` as "h1";
      return <Tag key={key}>{inline(n.children)}</Tag>;
    }
    case "paragraph":
      // A line break a person typed stays a line break: most of this text is written as plain lines, not as Markdown.
      return (
        <p key={key} style={{ whiteSpace: "pre-line" }}>
          {inline(n.children)}
        </p>
      );
    case "code":
      return (
        <pre key={key} className="ca-md-pre">
          <code>{n.text}</code>
        </pre>
      );
    case "blockquote":
      return <blockquote key={key}>{(n.children ?? []).map(block)}</blockquote>;
    case "hr":
      return <hr key={key} />;
    case "list": {
      const tight = n.tight !== false;
      const items = (n.items ?? []).map((it, i) => <li key={i}>{item(it, tight)}</li>);
      return n.ordered ? (
        <ol key={key} start={n.start && n.start !== 1 ? n.start : undefined}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case "table": {
      const align = (i: number) => {
        const a = n.align?.[i];
        return a === "left" || a === "right" || a === "center" ? { textAlign: a } as React.CSSProperties : undefined;
      };
      return (
        <table key={key}>
          <thead>
            <tr>
              {(n.head ?? []).map((c, i) => (
                <th key={i} style={align(i)}>
                  {inline(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(n.rows ?? []).map((r, ri) => (
              <tr key={ri}>
                {r.map((c, i) => (
                  <td key={i} style={align(i)}>
                    {inline(c)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    default:
      return n.children ? <div key={key}>{n.children.map(block)}</div> : null;
  }
}

export function MarkdownTree({ tree, className }: { tree: { children?: MarkdownNode[] }; className?: string }) {
  return <div className={className ? `ca-md ${className}` : "ca-md"}>{((tree.children ?? []) as Node[]).map(block)}</div>;
}

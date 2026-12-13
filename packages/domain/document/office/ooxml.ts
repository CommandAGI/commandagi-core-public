// OFFICE OPEN XML, READ — the little that reading a `.docx` or a `.pptx` needs, and nothing DOM.
//
// A Word or PowerPoint file is a ZIP of XML parts. The archive is the caller's business (a browser unzips with
// `fflate`, a Worker with the same); this file reads ONE part's text: elements of a tag, their attributes, and their
// text, without a parser tree to walk and without a dependency. It is deliberately small — the parts these readers
// need (a document's paragraphs, a slide's shapes) are flat lists of elements, not a general XML API.
//
// Names come with their prefix as written (`w:p`, `a:t`), because an Office part uses several at once and `w:val` on
// one element is not `a:val` on another. An attribute is looked up by that same written name.

/** The entities an Office part uses. Numeric ones (`&#233;`, `&#x00E9;`) are read too. */
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** An XML text with its entities decoded. */
export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[e] ?? whole;
  });
}

/** One element of a part: its attributes, the text inside it, and where it sits in the part. */
export interface XmlElement {
  /** The tag as written, prefix and all (`w:p`). */
  tag: string;
  /** Its attributes by their written names (`w:val`, `r:id`, `xml:space`). */
  attrs: Record<string, string>;
  /** The part between its tags (empty for a self-closing element). */
  inner: string;
}

const ATTR = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** A start tag's text (`<w:p a="1">` or `<w:p/>`) as its attributes. */
export function attributes(tagText: string): Record<string, string> {
  const out: Record<string, string> = {};
  const body = tagText.replace(/^<\s*[^\s/>]+/, "").replace(/\/?>\s*$/, "");
  for (const m of body.matchAll(ATTR)) out[m[1]!] = decodeXml(m[2] ?? m[3] ?? "");
  return out;
}

/** Whether the start tag of `tagText` closes itself (`<w:br/>`). */
const selfClosing = (tagText: string): boolean => /\/\s*>$/.test(tagText);

/**
 * Every element of `tag` in `xml`, in the order the part writes them, nesting respected (a `w:p` inside a table
 * cell is a `w:p`; a `w:tbl` inside a `w:tbl`'s cell is not the outer one twice). A self-closing element has an
 * empty `inner`.
 */
export function elements(xml: string, tag: string): XmlElement[] {
  const out: XmlElement[] = [];
  const name = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<${name}(?=[\\s/>])[^>]*>|</${name}\\s*>`, "g");
  let open: { attrs: Record<string, string>; at: number } | null = null;
  let depth = 0;
  for (const m of xml.matchAll(re)) {
    const text = m[0]!;
    if (text.startsWith("</")) {
      depth--;
      if (depth === 0 && open) {
        out.push({ tag, attrs: open.attrs, inner: xml.slice(open.at, m.index) });
        open = null;
      }
    } else if (selfClosing(text)) {
      if (depth === 0) out.push({ tag, attrs: attributes(text), inner: "" });
    } else if (depth++ === 0) {
      open = { attrs: attributes(text), at: m.index + text.length };
    }
  }
  // A part cut off mid-element still yields what it opened.
  if (open) out.push({ tag, attrs: open.attrs, inner: xml.slice(open.at) });
  return out;
}

/** The first element of `tag`, or undefined. */
export const first = (xml: string, tag: string): XmlElement | undefined => elements(xml, tag)[0];

/** The text an element (or a whole fragment) holds, tags dropped and entities decoded — what a `w:t` or `a:t` says. */
export function textOf(xml: string): string {
  return decodeXml(xml.replace(/<[^>]*>/g, ""));
}

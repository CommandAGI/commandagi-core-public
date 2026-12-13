import { parseDataUrlImage } from "./transport/dataUrlImage.js";
// DOCX backend — structural. The `docx` library builds a real OOXML tree from Paragraph/TextRun
// objects; it cannot consume HTML. So this backend walks the SAME render plan the PDF path uses
// (@commandagi/app-docs/render-model → docRenderPlan) and maps each parsed InlineRun to a
// TextRun, each block to a Paragraph — one model, two backends, no fork. The result is a genuine,
// editable Word document (not an image or a PDF-in-a-zip): real headings, lists, links, code, and
// embedded (data-URL) images.
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ExternalHyperlink,
  ImageRun,
  HeadingLevel,
  AlignmentType,
  BorderStyle,
  LevelFormat,
  convertInchesToTwip,
  type IParagraphOptions,
  type ISectionOptions,
  type ILevelsOptions,
} from "docx";
import type {
  DocRenderPlan,
  DocRenderOptions,
  InlineRun,
  RenderNode,
} from "@commandagi/app-docs/render-model";

const CODE_FONT = "Consolas";
const MONO_SHADING = { type: "clear" as const, fill: "F0F0F0", color: "auto" };

// ── Inline runs → docx runs ────────────────────────────────────────────────────────
function inlineRun(r: InlineRun, opts: { code?: boolean } = {}): TextRun {
  if (r.break) return new TextRun({ break: 1 });
  const isCode = r.code || opts.code;
  return new TextRun({
    text: r.text,
    bold: r.bold || undefined,
    italics: r.italic || undefined,
    underline: r.underline ? {} : undefined,
    strike: r.strike || undefined,
    ...(isCode ? { font: CODE_FONT, shading: MONO_SHADING } : {}),
    ...(r.href ? { style: "Hyperlink" } : {}),
  });
}

/** Map a run list to docx inline children, wrapping linked runs in an ExternalHyperlink. */
function inlineChildren(runs: InlineRun[]): (TextRun | ExternalHyperlink)[] {
  const out: (TextRun | ExternalHyperlink)[] = [];
  for (const r of runs) {
    if (r.href && !r.break)
      out.push(new ExternalHyperlink({ children: [inlineRun(r)], link: r.href }));
    else out.push(inlineRun(r));
  }
  if (out.length === 0) out.push(new TextRun(""));
  return out;
}

const MAX_IMG_W = 600; // px — content width at 1in margins on letter (~6.5in @96dpi)

function imageParagraph(node: RenderNode): Paragraph {
  const info = parseDataUrlImage(node.src);
  if (!info) {
    // Remote/link image (can't fetch headless) — mirror the browser's pre-resolve placeholder as text.
    return new Paragraph({
      children: [
        new TextRun({
          text: `[image${node.alt ? `: ${node.alt}` : ""}]`,
          italics: true,
          color: "888888",
        }),
      ],
      spacing: { after: 160 },
    });
  }
  const scale = info.width > MAX_IMG_W ? MAX_IMG_W / info.width : 1;
  return new Paragraph({
    children: [
      new ImageRun({
        type: info.type,
        data: info.data,
        transformation: {
          width: Math.round(info.width * scale),
          height: Math.round(info.height * scale),
        },
        altText: node.alt ? { title: node.alt, description: node.alt, name: node.alt } : undefined,
      }),
    ],
    spacing: { after: 160 },
  });
}

// ── Block nodes → docx paragraphs ──────────────────────────────────────────────────
const HEADING = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
} as const;

/** Build the section children + the ordered-list numbering configs used. Each consecutive run of
 *  ordered list items gets its own numbering reference so numbering RESTARTS per list. */
function build(plan: DocRenderPlan): {
  children: Paragraph[];
  numbering: { reference: string; levels: ILevelsOptions[] }[];
} {
  const children: Paragraph[] = [];
  const numbering: { reference: string; levels: ILevelsOptions[] }[] = [];
  let olGroup = -1;
  let prevOrdered = false;

  for (const n of plan.nodes) {
    if (!(n.kind === "listItem" && n.ordered)) prevOrdered = false;

    switch (n.kind) {
      case "heading":
        children.push(
          new Paragraph({
            heading: HEADING[n.level ?? 1],
            children: inlineChildren(n.runs),
            spacing: { before: 160, after: 80 },
          }),
        );
        break;
      case "listItem":
        if (n.ordered) {
          if (!prevOrdered) {
            olGroup += 1;
            numbering.push({
              reference: `ol-${olGroup}`,
              levels: [
                {
                  level: 0,
                  format: LevelFormat.DECIMAL,
                  text: "%1.",
                  alignment: AlignmentType.START,
                  style: {
                    paragraph: {
                      indent: {
                        left: convertInchesToTwip(0.5),
                        hanging: convertInchesToTwip(0.25),
                      },
                    },
                  },
                },
              ],
            });
          }
          prevOrdered = true;
          children.push(
            new Paragraph({
              numbering: { reference: `ol-${olGroup}`, level: 0 },
              children: inlineChildren(n.runs),
              spacing: { after: 40 },
            } as IParagraphOptions),
          );
        } else {
          children.push(
            new Paragraph({
              bullet: { level: 0 },
              children: inlineChildren(n.runs),
              spacing: { after: 40 },
            }),
          );
        }
        break;
      case "todo":
        children.push(
          new Paragraph({
            children: [new TextRun({ text: n.checked ? "☑ " : "☐ " }), ...inlineChildren(n.runs)],
            spacing: { after: 40 },
          }),
        );
        break;
      case "quote":
        children.push(
          new Paragraph({
            children: inlineChildren(n.runs),
            indent: { left: convertInchesToTwip(0.35) },
            border: { left: { style: BorderStyle.SINGLE, size: 18, space: 12, color: "CCCCCC" } },
            spacing: { after: 120 },
          }),
        );
        break;
      case "code": {
        const lines = (n.codeText ?? "").split("\n");
        const runs: TextRun[] = [];
        lines.forEach((line, i) => {
          if (i > 0) runs.push(new TextRun({ break: 1 }));
          runs.push(new TextRun({ text: line, font: CODE_FONT }));
        });
        children.push(
          new Paragraph({
            children: runs.length ? runs : [new TextRun("")],
            shading: MONO_SHADING,
            spacing: { after: 120 },
            border: {
              top: { style: BorderStyle.SINGLE, size: 4, color: "E0E0E0", space: 6 },
              bottom: { style: BorderStyle.SINGLE, size: 4, color: "E0E0E0", space: 6 },
              left: { style: BorderStyle.SINGLE, size: 4, color: "E0E0E0", space: 8 },
              right: { style: BorderStyle.SINGLE, size: 4, color: "E0E0E0", space: 8 },
            },
          }),
        );
        break;
      }
      case "divider":
        children.push(
          new Paragraph({
            border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "D8D8D8", space: 1 } },
            spacing: { before: 120, after: 120 },
            children: [],
          }),
        );
        break;
      case "image":
        children.push(imageParagraph(n));
        break;
      default:
        children.push(new Paragraph({ children: inlineChildren(n.runs), spacing: { after: 120 } }));
        break;
    }
  }
  if (children.length === 0) children.push(new Paragraph({ children: [new TextRun("")] }));
  return { children, numbering };
}

/** Export a document render-plan to DOCX bytes. */
export async function exportDocx(
  plan: DocRenderPlan,
  opts: DocRenderOptions = {},
): Promise<Buffer> {
  const { children, numbering } = build(plan);
  const margin = convertInchesToTwip(1);
  const section: ISectionOptions = {
    properties: {
      page: {
        size:
          opts.pageSize === "a4"
            ? { width: convertInchesToTwip(8.27), height: convertInchesToTwip(11.69) }
            : { width: convertInchesToTwip(8.5), height: convertInchesToTwip(11) },
        margin: { top: margin, bottom: margin, left: margin, right: margin },
      },
    },
    children,
  };
  const doc = new Document({
    title: opts.title ?? plan.title,
    numbering: { config: numbering },
    sections: [section],
  });
  return Packer.toBuffer(doc);
}

import { Resvg } from '@resvg/resvg-js';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

import { UserFacingError } from '../util/errors.js';

/** A Yoto card is the standard ID-1 size: 54 x 85.6 mm with ~3.2 mm corners. */
export const CARD_MM = { width: 54, height: 85.6, radius: 3.2 } as const;
/** 1 mm smaller on every side by default, so a label stuck by hand never overhangs. */
export const LABEL_INSET_MM = 1;

const A4_MM = { width: 210, height: 297 } as const;
const GAP_MM = 6;
const PT_PER_MM = 72 / 25.4;
const DPI = 300;
const PX_PER_MM = DPI / 25.4;

export type LabelSize = 'sticker' | 'exact';

export interface LabelArt {
  bytes: Uint8Array;
  mimeType: string;
  /** Shown in the preview and the PDF title list only. */
  name: string;
}

export interface Layout {
  width: number;
  height: number;
  radius: number;
  columns: number;
  rows: number;
  perPage: number;
  /** Top-left corner of each slot on a page, in mm from the page's top-left. */
  slots: { x: number; y: number }[];
}

export function labelLayout(size: LabelSize): Layout {
  const inset = size === 'sticker' ? LABEL_INSET_MM : 0;
  const width = CARD_MM.width - inset * 2;
  const height = CARD_MM.height - inset * 2;
  const radius = Math.max(1, CARD_MM.radius - inset / 2);
  const columns = Math.floor((A4_MM.width - 2 * GAP_MM + GAP_MM) / (width + GAP_MM));
  const rows = Math.floor((A4_MM.height - 2 * GAP_MM - 12 + GAP_MM) / (height + GAP_MM)); // 12 mm kept for the printing note
  const gridW = columns * width + (columns - 1) * GAP_MM;
  const gridH = rows * height + (rows - 1) * GAP_MM;
  const left = (A4_MM.width - gridW) / 2;
  const top = (A4_MM.height - 12 - gridH) / 2;
  const slots = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) slots.push({ x: left + c * (width + GAP_MM), y: top + r * (height + GAP_MM) });
  return { width, height, radius, columns, rows, perPage: columns * rows, slots };
}

const dataUri = (art: LabelArt) => `data:${art.mimeType};base64,${Buffer.from(art.bytes).toString('base64')}`;

/** One label as a 300 dpi PNG: the art cropped to fill, corners rounded (transparent outside). */
export function renderLabel(art: LabelArt, layout: Layout): Uint8Array {
  const w = Math.round(layout.width * PX_PER_MM);
  const h = Math.round(layout.height * PX_PER_MM);
  const r = layout.radius * PX_PER_MM;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}">` +
    `<clipPath id="c"><rect width="${w}" height="${h}" rx="${r}"/></clipPath>` +
    `<rect width="${w}" height="${h}" rx="${r}" fill="#ffffff"/>` +
    `<image width="${w}" height="${h}" clip-path="url(#c)" preserveAspectRatio="xMidYMid slice" xlink:href="${dataUri(art)}"/></svg>`;
  try {
    return new Resvg(svg).render().asPng();
  } catch (error) {
    throw new UserFacingError('bad_image', `Could not draw the label for "${art.name}": ${(error as Error).message}`);
  }
}

const roundedRectPath = (w: number, h: number, r: number) =>
  `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} H ${r} A ${r} ${r} 0 0 1 0 ${h - r} V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`;

/**
 * An A4 PDF, labels at exact physical size with a thin grey outline to cut
 * along, and a printing note at the bottom of every page.
 */
export async function labelsPdf(arts: LabelArt[], size: LabelSize): Promise<{ pdf: Uint8Array; pages: number; layout: Layout }> {
  if (arts.length === 0) throw new UserFacingError('no_labels', 'There is nothing to print.');
  const layout = labelLayout(size);
  const doc = await PDFDocument.create();
  doc.setTitle('Yoto card labels');
  doc.setCreator('cards-for-yoto-mcp (independent, works with Yoto)');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pageW = A4_MM.width * PT_PER_MM;
  const pageH = A4_MM.height * PT_PER_MM;
  const w = layout.width * PT_PER_MM;
  const h = layout.height * PT_PER_MM;
  const r = layout.radius * PT_PER_MM;
  let page;
  for (const [i, art] of arts.entries()) {
    const slot = layout.slots[i % layout.perPage]!;
    if (i % layout.perPage === 0) {
      page = doc.addPage([pageW, pageH]);
      const note =
        `Print at 100% / "Actual size" (not "Fit to page") on A4 sticker paper. Each label is ${layout.width} x ${layout.height} mm; ` +
        'cut along the grey lines.';
      page.drawText(note, { x: 10 * PT_PER_MM, y: 8 * PT_PER_MM, size: 7.5, font, color: rgb(0.45, 0.45, 0.5), maxWidth: pageW - 20 * PT_PER_MM });
    }
    const image = await doc.embedPng(renderLabel(art, layout));
    const x = slot.x * PT_PER_MM;
    const y = pageH - slot.y * PT_PER_MM - h;
    page!.drawImage(image, { x, y, width: w, height: h });
    // drawSvgPath measures from the top-left with y pointing down.
    page!.drawSvgPath(roundedRectPath(w, h, r), { x, y: y + h, borderColor: rgb(0.72, 0.72, 0.76), borderWidth: 0.4 });
  }
  return { pdf: await doc.save(), pages: doc.getPageCount(), layout };
}

/** A small picture of the first page, so the parent can check it before printing. */
export function labelsPreview(arts: LabelArt[], size: LabelSize): Uint8Array {
  const layout = labelLayout(size);
  const scale = 3; // px per mm
  const items = arts
    .slice(0, layout.perPage)
    .map((art, i) => {
      const s = layout.slots[i]!;
      return (
        `<clipPath id="c${i}"><rect x="${s.x * scale}" y="${s.y * scale}" width="${layout.width * scale}" height="${layout.height * scale}" rx="${layout.radius * scale}"/></clipPath>` +
        `<image x="${s.x * scale}" y="${s.y * scale}" width="${layout.width * scale}" height="${layout.height * scale}" clip-path="url(#c${i})" preserveAspectRatio="xMidYMid slice" xlink:href="${dataUri(art)}"/>` +
        `<rect x="${s.x * scale}" y="${s.y * scale}" width="${layout.width * scale}" height="${layout.height * scale}" rx="${layout.radius * scale}" fill="none" stroke="#b8b8c2" stroke-width="1"/>`
      );
    })
    .join('');
  const W = A4_MM.width * scale;
  const H = A4_MM.height * scale;
  return new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#ffffff" stroke="#d0d0d8" stroke-width="2"/>${items}</svg>`,
  )
    .render()
    .asPng();
}

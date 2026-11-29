import { Resvg } from '@resvg/resvg-js';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

import { directed, emWidth, escapeXml, fitText, FONT_FAMILY, isRtl, render } from '../covers/design.js';
import { UserFacingError } from '../util/errors.js';

/** A Yoto card is the standard ID-1 size: 54 x 85.6 mm with ~3.2 mm corners. */
export const CARD_MM = { width: 54, height: 85.6, radius: 3.2 } as const;
/** 1 mm smaller on every side by default, so a label stuck by hand never overhangs. */
export const LABEL_INSET_MM = 1;

export const PAPERS = { a4: { width: 210, height: 297, name: 'A4' }, letter: { width: 215.9, height: 279.4, name: 'US Letter' } } as const;
export type Paper = keyof typeof PAPERS;

/** Home printers cannot print right to the edge. */
const MARGIN_MM = 4;
/** Kept free at the bottom for the printing note and the size check. */
const NOTE_MM = 10;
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

export interface Slot {
  /** Top-left corner on the page, in mm from the page's top-left, and the space taken. */
  x: number;
  y: number;
  width: number;
  height: number;
  sideways: boolean;
}

export interface Layout {
  /** Of one label, standing upright. */
  width: number;
  height: number;
  radius: number;
  paper: Paper;
  perPage: number;
  /** In printing order: the upright ones first, then those lying on their side. */
  slots: Slot[];
}

/**
 * Two columns of upright labels with a column of sideways ones beside them,
 * which fits more per sheet than any single direction: 11 on A4, 10 on Letter.
 */
export function labelLayout(size: LabelSize, paper: Paper = 'a4'): Layout {
  const inset = size === 'sticker' ? LABEL_INSET_MM : 0;
  const width = CARD_MM.width - inset * 2;
  const height = CARD_MM.height - inset * 2;
  const radius = Math.max(1, CARD_MM.radius - inset / 2);
  const gap = size === 'sticker' ? 3 : 2;
  const page = PAPERS[paper];
  const usable = page.height - NOTE_MM - 2 * MARGIN_MM;
  const columns = 2;
  const rows = Math.floor((usable + gap) / (height + gap));
  const lying = Math.floor((usable + gap) / (width + gap));
  const blockWidth = columns * (width + gap) + height;
  const blockHeight = Math.max(rows * (height + gap), lying * (width + gap)) - gap;
  const left = (page.width - blockWidth) / 2;
  const top = (page.height - NOTE_MM - blockHeight) / 2;
  const slots: Slot[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) slots.push({ x: left + c * (width + gap), y: top + r * (height + gap), width, height, sideways: false });
  }
  for (let r = 0; r < lying; r++) slots.push({ x: left + columns * (width + gap), y: top + r * (width + gap), width: height, height: width, sideways: true });
  return { width, height, radius, paper, perPage: slots.length, slots };
}

const dataUri = (art: LabelArt) => `data:${art.mimeType};base64,${Buffer.from(art.bytes).toString('base64')}`;

/** One label as a 300 dpi PNG: the art cropped to fill, corners rounded (transparent outside). */
export function renderLabel(art: LabelArt, layout: Layout, sideways = false): Uint8Array {
  const w = Math.round(layout.width * PX_PER_MM);
  const h = Math.round(layout.height * PX_PER_MM);
  const r = layout.radius * PX_PER_MM;
  const turn = sideways ? ` transform="translate(${h} 0) rotate(90)"` : '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${sideways ? h : w}" height="${sideways ? w : h}">` +
    `<g${turn}><clipPath id="c"><rect width="${w}" height="${h}" rx="${r}"/></clipPath>` +
    `<rect width="${w}" height="${h}" rx="${r}" fill="#ffffff"/>` +
    `<image width="${w}" height="${h}" clip-path="url(#c)" preserveAspectRatio="xMidYMid slice" xlink:href="${dataUri(art)}"/></g></svg>`;
  try {
    return new Resvg(svg).render().asPng();
  } catch (error) {
    throw new UserFacingError('bad_image', `Could not draw the label for "${art.name}": ${(error as Error).message}`);
  }
}

const roundedRectPath = (w: number, h: number, r: number) =>
  `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} H ${r} A ${r} ${r} 0 0 1 0 ${h - r} V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`;

const LIST = { width: 614, height: 987 };

/** Cuts a line to `width` pixels at `size`, ending it with an ellipsis. */
function clipped(text: string, size: number, width: number): string {
  if (emWidth(text) * size <= width) return text;
  const chars = [...text];
  while (chars.length > 1 && emWidth(`${chars.join('')}…`) * size > width) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/** A label for the back of a card: its title and what is on it, track by track. */
export function trackListArt(title: string, tracks: string[]): LabelArt {
  const pad = 34;
  const heading = fitText(title, LIST.width - pad * 2, 56, 2);
  const lineHeight = Math.round(heading.size * 1.12);
  const headerHeight = heading.lines.length * lineHeight + 44;
  const room = LIST.height - headerHeight - 30;
  const rowHeight = Math.max(32, Math.min(58, Math.floor(room / Math.max(1, tracks.length))));
  const fits = Math.floor(room / rowHeight);
  const shown = tracks.length > fits ? fits - 1 : tracks.length;
  const size = Math.round(rowHeight * 0.62);
  const rtl = isRtl(title);
  // Everything is centred on a measured middle: the meaning of "start" and "end" flips with each line's direction.
  const line = (text: string, middle: number, y: number, fontSize: number, fill: string) =>
    `<text x="${middle.toFixed(1)}" y="${y}" font-family="${FONT_FAMILY}" font-size="${fontSize}" fill="${fill}" text-anchor="middle"${isRtl(text) ? ' direction="rtl" unicode-bidi="embed"' : ''}>${escapeXml(directed(text))}</text>`;
  /** A line that begins `inset` from the reading side of the label. */
  const fromSide = (text: string, inset: number, y: number, fill: string) => {
    const half = (emWidth(text) * size) / 2;
    return line(text, rtl ? LIST.width - inset - half : inset + half, y, size, fill);
  };
  const header = heading.lines.map((text, i) => line(text, LIST.width / 2, 22 + Math.round(heading.size * 0.9) + i * lineHeight, heading.size, '#ffffff')).join('');
  const rows = tracks.slice(0, shown).map((name, i) => {
    const y = headerHeight + 16 + i * rowHeight + Math.round(rowHeight * 0.66);
    const indent = pad + Math.round(size * 1.9);
    return fromSide(String(i + 1), pad, y, '#6a5acd') + fromSide(clipped(name, size, LIST.width - indent - pad), indent, y, '#26222e');
  });
  if (shown < tracks.length) rows.push(line(`+ ${tracks.length - shown}`, LIST.width / 2, headerHeight + 16 + shown * rowHeight + Math.round(rowHeight * 0.66), size, '#6a6478'));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${LIST.width}" height="${LIST.height}">` +
    `<rect width="${LIST.width}" height="${LIST.height}" fill="#ffffff"/><rect width="${LIST.width}" height="${headerHeight}" fill="#3b2f7a"/>${header}${rows.join('')}</svg>`;
  return { bytes: render(svg, LIST.width), mimeType: 'image/png', name: `${title} (tracks)` };
}

export interface SheetOptions {
  paper?: Paper;
  /** Places already used on a half-printed sticker sheet; the first page starts after them. */
  skip?: number;
}

/**
 * A PDF with labels at exact physical size, a thin grey outline to cut along,
 * and at the foot of every page a printing note and a 5 cm line to check the scale.
 */
export async function labelsPdf(arts: LabelArt[], size: LabelSize, { paper = 'a4', skip = 0 }: SheetOptions = {}): Promise<{ pdf: Uint8Array; pages: number; layout: Layout; nextSkip: number }> {
  if (arts.length === 0) throw new UserFacingError('no_labels', 'There is nothing to print.');
  const layout = labelLayout(size, paper);
  if (skip >= layout.perPage) throw new UserFacingError('bad_skip', `A sheet has ${layout.perPage} places, so skip can be at most ${layout.perPage - 1}.`);
  const doc = await PDFDocument.create();
  doc.setTitle('Yoto card labels');
  doc.setCreator('yoto-cards-mcp (independent, works with Yoto)');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pageW = PAPERS[paper].width * PT_PER_MM;
  const pageH = PAPERS[paper].height * PT_PER_MM;
  const grey = rgb(0.45, 0.45, 0.5);
  let page;
  for (const [i, art] of arts.entries()) {
    const place = (skip + i) % layout.perPage;
    if (i === 0 || place === 0) {
      page = doc.addPage([pageW, pageH]);
      const note = `Print at 100% / "Actual size" (not "Fit to page") on ${PAPERS[paper].name} sticker paper, then cut along the grey lines.`;
      page.drawText(note, { x: 8 * PT_PER_MM, y: 5 * PT_PER_MM, size: 7, font, color: grey });
      const right = pageW - 8 * PT_PER_MM;
      const from = right - 50 * PT_PER_MM;
      const y = 4.5 * PT_PER_MM;
      page.drawLine({ start: { x: from, y }, end: { x: right, y }, thickness: 0.6, color: grey });
      for (const x of [from, right]) page.drawLine({ start: { x, y: y - 3 }, end: { x, y: y + 3 }, thickness: 0.6, color: grey });
      page.drawText('this line is 5 cm when printed right', { x: from, y: y + 4, size: 6, font, color: grey });
    }
    const slot = layout.slots[place]!;
    const w = slot.width * PT_PER_MM;
    const h = slot.height * PT_PER_MM;
    const x = slot.x * PT_PER_MM;
    const y = pageH - slot.y * PT_PER_MM - h;
    page!.drawImage(await doc.embedPng(renderLabel(art, layout, slot.sideways)), { x, y, width: w, height: h });
    // drawSvgPath measures from the top-left with y pointing down.
    page!.drawSvgPath(roundedRectPath(w, h, layout.radius * PT_PER_MM), { x, y: y + h, borderColor: rgb(0.72, 0.72, 0.76), borderWidth: 0.4 });
  }
  return { pdf: await doc.save(), pages: doc.getPageCount(), layout, nextSkip: (skip + arts.length) % layout.perPage };
}

/** A small picture of the first page, so the parent can check it before printing. */
export function labelsPreview(arts: LabelArt[], size: LabelSize, { paper = 'a4', skip = 0 }: SheetOptions = {}): Uint8Array {
  const layout = labelLayout(size, paper);
  const scale = 3; // px per mm
  const items = layout.slots
    .map((s, place) => {
      const box = `x="${s.x * scale}" y="${s.y * scale}" width="${s.width * scale}" height="${s.height * scale}" rx="${layout.radius * scale}"`;
      if (place < skip) return `<rect ${box} fill="#e4e2ea"/>`;
      const art = arts[place - skip];
      if (!art) return `<rect ${box} fill="none" stroke="#d6d4de" stroke-width="1" stroke-dasharray="6 6"/>`;
      const label = Buffer.from(renderLabel(art, layout, s.sideways)).toString('base64');
      return `<image ${box} preserveAspectRatio="none" xlink:href="data:image/png;base64,${label}"/><rect ${box} fill="none" stroke="#b8b8c2" stroke-width="1"/>`;
    })
    .join('');
  const W = Math.round(PAPERS[paper].width * scale);
  const H = Math.round(PAPERS[paper].height * scale);
  return new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#ffffff" stroke="#d0d0d8" stroke-width="2"/>${items}</svg>`,
  )
    .render()
    .asPng();
}

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Resvg } from '@resvg/resvg-js';

import { notoFilename, type SvgSource } from '../icons/emoji.js';
import { UserFacingError } from '../util/errors.js';

/** Portrait Make Your Own cover, as Yoto's "default" cover type expects. */
export const COVER_WIDTH = 638;
export const COVER_HEIGHT = 1011;

export const COVER_STYLES = ['poster', 'framed', 'playful'] as const;
export type CoverStyle = (typeof COVER_STYLES)[number];

export interface CoverInput {
  title: string;
  subtitle?: string;
  /** The show's own picture (PNG/JPEG/GIF/WebP bytes), placed as is, never redrawn. */
  artwork?: { bytes: Uint8Array; mimeType: string };
  /** Used as the main picture when there is no artwork. */
  heroEmoji?: string;
  /** A few emoji scattered as decoration: things from the content. */
  decorations?: string[];
  colors?: { background?: string; accent?: string; text?: string };
}

type Rgb = [number, number, number];

const FONT_FAMILY = 'Varela Round';

function fontFile(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [join(here, '..', '..', 'assets', 'fonts'), join(here, '..', 'assets', 'fonts')]) {
    const file = join(candidate, 'VarelaRound-Regular.ttf');
    if (existsSync(file)) return file;
  }
  throw new UserFacingError('font_missing', 'The cover font is missing from this installation (assets/fonts).');
}

const escapeXml = (s: string) => s.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
const hex = ([r, g, b]: Rgb) => `#${[r, g, b].map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
const parseHex = (value: string): Rgb | undefined => {
  const m = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return undefined;
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const luminance = ([r, g, b]: Rgb) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const saturation = ([r, g, b]: Rgb) => (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
const WHITE: Rgb = [255, 255, 255];
const INK: Rgb = [38, 34, 46];

function render(svg: string, width: number): Uint8Array {
  return new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { fontFiles: [fontFile()], loadSystemFonts: false, defaultFontFamily: FONT_FAMILY },
  })
    .render()
    .asPng();
}

const dataUri = (bytes: Uint8Array, mimeType: string) => `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;

/** The two or three colours that best represent the artwork: one lively accent and the overall tone. */
export function artworkPalette(artwork: CoverInput['artwork']): { accent: Rgb; tone: Rgb } | undefined {
  if (!artwork) return undefined;
  const size = 24;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${size}" height="${size}"><image width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice" xlink:href="${dataUri(artwork.bytes, artwork.mimeType)}"/></svg>`;
  const pixels = new Resvg(svg).render().pixels;
  const buckets = new Map<number, { n: number; sum: Rgb }>();
  let total: Rgb = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3]! < 200) continue;
    const c: Rgb = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
    total = [total[0] + c[0], total[1] + c[1], total[2] + c[2]];
    count++;
    const key = ((c[0] >> 5) << 6) | ((c[1] >> 5) << 3) | (c[2] >> 5);
    const b = buckets.get(key) ?? { n: 0, sum: [0, 0, 0] as Rgb };
    b.n++;
    b.sum = [b.sum[0] + c[0], b.sum[1] + c[1], b.sum[2] + c[2]];
    buckets.set(key, b);
  }
  if (!count) return undefined;
  const colours = [...buckets.values()].map(b => ({ n: b.n, c: [b.sum[0] / b.n, b.sum[1] / b.n, b.sum[2] / b.n] as Rgb }));
  // Accent: frequent and colourful, not near-white or near-black.
  const lively = colours
    .filter(x => luminance(x.c) > 0.15 && luminance(x.c) < 0.9)
    .sort((a, b) => b.n * (0.2 + saturation(b.c)) - a.n * (0.2 + saturation(a.c)));
  const tone: Rgb = [total[0] / count, total[1] / count, total[2] / count];
  return { accent: lively[0]?.c ?? tone, tone };
}

interface Theme {
  background: Rgb;
  accent: Rgb;
  text: Rgb;
}

function theme(input: CoverInput): Theme {
  const fromArt = artworkPalette(input.artwork);
  const accent = parseHex(input.colors?.accent ?? '') ?? fromArt?.accent ?? [255, 138, 101];
  // Children's covers stay light and cheerful: a pale tint of the accent.
  const background = parseHex(input.colors?.background ?? '') ?? mix(accent, WHITE, 0.78);
  const text = parseHex(input.colors?.text ?? '') ?? INK;
  return { background, accent, text };
}

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LTR = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]/;
function isRtl(text: string): boolean {
  for (const ch of text) {
    if (RTL.test(ch)) return true;
    if (LTR.test(ch)) return false;
  }
  return false;
}

/** Breaks a title into at most `maxLines` lines and picks the largest size that fits `width`. */
export function fitText(text: string, width: number, maxSize: number, maxLines = 3): { lines: string[]; size: number } {
  const words = text.trim().split(/\s+/);
  for (let size = maxSize; size >= 22; size -= 2) {
    const perLine = Math.max(1, Math.floor(width / (size * 0.56)));
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if ([...next].length <= perLine) line = next;
      else {
        if (line) lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
    if (lines.length <= maxLines && lines.every(l => [...l].length <= perLine)) return { lines, size };
  }
  const size = 22;
  const perLine = Math.floor(width / (size * 0.56));
  const flat = words.join(' ');
  return { lines: [`${[...flat].slice(0, perLine * maxLines - 1).join('')}…`], size };
}

function textBlock(text: string, opts: { x: number; y: number; width: number; maxSize: number; maxLines?: number; fill: Rgb; outline?: Rgb }): { svg: string; height: number } {
  const { lines, size } = fitText(text, opts.width, opts.maxSize, opts.maxLines);
  const lineHeight = Math.round(size * 1.18);
  const svg = lines
    .map((line, i) => {
      const dir = isRtl(line) ? ' direction="rtl" unicode-bidi="embed"' : '';
      const stroke = opts.outline ? ` stroke="${hex(opts.outline)}" stroke-width="${Math.round(size / 6)}" stroke-linejoin="round" paint-order="stroke"` : '';
      return `<text x="${opts.x}" y="${opts.y + size + i * lineHeight}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="${size}" fill="${hex(opts.fill)}"${stroke}${dir}>${escapeXml(line)}</text>`;
    })
    .join('');
  return { svg, height: lines.length * lineHeight };
}

async function emojiImages(list: string[] | undefined, source: SvgSource): Promise<string[]> {
  const out: string[] = [];
  for (const e of (list ?? []).slice(0, 6)) {
    try {
      const svg = await source(notoFilename(e));
      if (svg) out.push(dataUri(Buffer.from(svg), 'image/svg+xml'));
    } catch {
      /* a decoration that cannot be found is simply left out */
    }
  }
  return out;
}

function picture(href: string, x: number, y: number, w: number, h: number, clipId: string, radius: number): string {
  return (
    `<clipPath id="${clipId}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}"/></clipPath>` +
    `<image x="${x}" y="${y}" width="${w}" height="${h}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice" xlink:href="${href}"/>`
  );
}

const sticker = (href: string, x: number, y: number, size: number, rotate: number) =>
  `<g transform="rotate(${rotate} ${x + size / 2} ${y + size / 2})"><image x="${x}" y="${y}" width="${size}" height="${size}" xlink:href="${href}"/></g>`;

function wrap(body: string, defs = ''): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${COVER_WIDTH}" height="${COVER_HEIGHT}" viewBox="0 0 ${COVER_WIDTH} ${COVER_HEIGHT}"><defs>${defs}</defs>${body}</svg>`;
}

/**
 * Builds one cover as SVG. Every layout keeps important content 28px inside
 * the edge, because a printed sticker loses a little at the rounded corners.
 */
async function coverSvg(style: CoverStyle, input: CoverInput, emojiSource: SvgSource): Promise<string> {
  const t = theme(input);
  const decorations = await emojiImages(input.decorations, emojiSource);
  const [hero] = input.artwork ? [] : await emojiImages(input.heroEmoji ? [input.heroEmoji] : (input.decorations ?? []).slice(0, 1), emojiSource);
  const art = input.artwork ? dataUri(input.artwork.bytes, input.artwork.mimeType) : undefined;
  const cx = COVER_WIDTH / 2;
  const onAccent = luminance(t.accent) > 0.6 ? INK : WHITE;

  if (style === 'poster') {
    // The picture fills the top; a solid band carries the title.
    const band = 380;
    const top = COVER_HEIGHT - band;
    const title = textBlock(input.title, { x: cx, y: top + 46, width: COVER_WIDTH - 90, maxSize: 70, fill: onAccent });
    const sub = input.subtitle ? textBlock(input.subtitle, { x: cx, y: top + 66 + title.height, width: COVER_WIDTH - 110, maxSize: 38, maxLines: 2, fill: onAccent }) : undefined;
    const main = art
      ? `<image x="0" y="0" width="${COVER_WIDTH}" height="${top + 40}" preserveAspectRatio="xMidYMid slice" xlink:href="${art}"/>`
      : `<rect width="${COVER_WIDTH}" height="${top + 40}" fill="${hex(t.background)}"/>` + (hero ? sticker(hero, cx - 190, 120, 380, 0) : '');
    const row = decorations.slice(0, 4).map((d, i, all) => sticker(d, cx - (all.length * 86) / 2 + i * 86 + 8, top - 52, 70, (i % 2 ? 1 : -1) * 8)).join('');
    return wrap(
      `${main}<path d="M0 ${top} Q ${cx} ${top - 60} ${COVER_WIDTH} ${top} V ${COVER_HEIGHT} H 0 Z" fill="${hex(t.accent)}"/>${row}${title.svg}${sub?.svg ?? ''}`,
    );
  }

  if (style === 'framed') {
    // A storybook page: title on top, the picture framed in the middle, things from the content around it.
    const title = textBlock(input.title, { x: cx, y: 54, width: COVER_WIDTH - 80, maxSize: 66, fill: WHITE, outline: t.text });
    const frameY = Math.max(250, 70 + title.height + 40);
    const frame = 430;
    const fx = cx - frame / 2;
    const inner = art ? picture(art, fx + 16, frameY + 16, frame - 32, frame - 32, 'framed-art', 26) : hero ? sticker(hero, fx + 45, frameY + 45, frame - 90, 0) : '';
    const corners: [number, number, number][] = [
      [fx - 52, frameY - 50, -14],
      [fx + frame - 62, frameY - 56, 12],
      [fx - 58, frameY + frame - 70, 10],
      [fx + frame - 56, frameY + frame - 64, -12],
      [cx - 46, frameY + frame + 26, 0],
      [cx - 46, frameY - 100, 0],
    ];
    const deco = decorations.map((d, i) => (corners[i] ? sticker(d, corners[i]![0], corners[i]![1], 104, corners[i]![2]) : '')).join('');
    const subY = Math.min(frameY + frame + (decorations.length > 4 ? 140 : 40), COVER_HEIGHT - 130);
    const sub = input.subtitle ? textBlock(input.subtitle, { x: cx, y: subY, width: COVER_WIDTH - 100, maxSize: 40, maxLines: 2, fill: t.text }) : undefined;
    return wrap(
      `<rect width="${COVER_WIDTH}" height="${COVER_HEIGHT}" fill="url(#bg)"/>` +
        `<rect x="${fx + 10}" y="${frameY + 16}" width="${frame}" height="${frame}" rx="40" fill="${hex(mix(t.accent, INK, 0.45))}" opacity="0.35"/>` +
        `<rect x="${fx}" y="${frameY}" width="${frame}" height="${frame}" rx="40" fill="#ffffff"/>${inner}${deco}${title.svg}${sub?.svg ?? ''}`,
      `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hex(mix(t.accent, WHITE, 0.25))}"/><stop offset="1" stop-color="${hex(t.background)}"/></linearGradient>`,
    );
  }

  // playful: polka dots, the picture in a round badge, stickers everywhere, title in a bubble.
  const dots = Array.from({ length: 18 }, (_, i) => {
    const x = ((i * 137) % 600) + 20;
    const y = ((i * 263) % 960) + 25;
    return `<circle cx="${x}" cy="${y}" r="${14 + (i % 4) * 7}" fill="${hex(mix(t.accent, WHITE, 0.55 + (i % 3) * 0.12))}"/>`;
  }).join('');
  const r = 200;
  const badgeY = 430;
  const badge = art
    ? `<clipPath id="round"><circle cx="${cx}" cy="${badgeY}" r="${r}"/></clipPath><circle cx="${cx}" cy="${badgeY}" r="${r + 16}" fill="${hex(t.accent)}"/><image x="${cx - r}" y="${badgeY - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#round)" preserveAspectRatio="xMidYMid slice" xlink:href="${art}"/>`
    : `<circle cx="${cx}" cy="${badgeY}" r="${r + 16}" fill="${hex(t.accent)}"/><circle cx="${cx}" cy="${badgeY}" r="${r}" fill="#ffffff"/>` +
      (hero ? sticker(hero, cx - 140, badgeY - 140, 280, 0) : '');
  const spots: [number, number, number, number][] = [
    [40, 60, 120, -12],
    [470, 70, 110, 14],
    [30, 520, 100, 10],
    [500, 500, 104, -10],
    [80, 210, 84, 18],
    [470, 250, 90, -16],
  ];
  const deco = decorations.map((d, i) => (spots[i] ? sticker(d, ...spots[i]!) : '')).join('');
  const titleText = textBlock(input.title, { x: cx, y: 690, width: COVER_WIDTH - 120, maxSize: 60, fill: onAccent });
  const bubbleH = titleText.height + 50;
  const sub = input.subtitle ? textBlock(input.subtitle, { x: cx, y: 690 + bubbleH + 16, width: COVER_WIDTH - 110, maxSize: 38, maxLines: 2, fill: t.text }) : undefined;
  return wrap(
    `<rect width="${COVER_WIDTH}" height="${COVER_HEIGHT}" fill="${hex(t.background)}"/>${dots}${badge}${deco}` +
      `<rect x="44" y="672" width="${COVER_WIDTH - 88}" height="${bubbleH}" rx="${Math.min(60, bubbleH / 2)}" fill="${hex(t.accent)}"/>${titleText.svg}${sub?.svg ?? ''}`,
  );
}

export interface RenderedCover {
  style: CoverStyle;
  png: Uint8Array;
}

export async function renderCovers(input: CoverInput, styles: readonly CoverStyle[], emojiSource: SvgSource): Promise<RenderedCover[]> {
  if (!input.title.trim()) throw new UserFacingError('bad_cover', 'A cover needs a title.');
  const out: RenderedCover[] = [];
  for (const style of styles) out.push({ style, png: render(await coverSvg(style, input, emojiSource), COVER_WIDTH) });
  return out;
}

/** The options side by side, numbered, small enough to send back in a chat. */
export function coverPreview(covers: RenderedCover[]): Uint8Array {
  const w = 300;
  const h = Math.round((w * COVER_HEIGHT) / COVER_WIDTH);
  const gap = 20;
  const width = covers.length * w + (covers.length + 1) * gap;
  const height = h + gap * 2 + 50;
  const items = covers
    .map((c, i) => {
      const x = gap + i * (w + gap);
      return (
        `<clipPath id="p${i}"><rect x="${x}" y="${gap}" width="${w}" height="${h}" rx="18"/></clipPath>` +
        `<image x="${x}" y="${gap}" width="${w}" height="${h}" clip-path="url(#p${i})" xlink:href="${dataUri(c.png, 'image/png')}"/>` +
        `<text x="${x + w / 2}" y="${gap + h + 40}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="30" fill="#26222e">${i + 1} · ${c.style}</text>`
      );
    })
    .join('');
  return render(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#f4f3f7"/>${items}</svg>`,
    width,
  );
}

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Resvg } from '@resvg/resvg-js';

import { notoFilename, type SvgSource } from '../icons/emoji.js';
import { UserFacingError } from '../util/errors.js';
import type { Drawing } from './drawing.js';

/** Portrait Make Your Own cover, as Yoto's "default" cover type expects. */
export const COVER_WIDTH = 638;
export const COVER_HEIGHT = 1011;
/** Where `coverPreview` puts each cover: side by side, `gap` apart. The picker view cuts them out by these. */
export const COVER_PREVIEW = { width: 300, height: Math.round((300 * COVER_HEIGHT) / COVER_WIDTH), gap: 20 };

export const COVER_STYLES = ['poster', 'framed', 'playful', 'arch'] as const;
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

export const FONT_FAMILY = 'Varela Round';

function fontFile(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [join(here, '..', '..', 'assets', 'fonts'), join(here, '..', 'assets', 'fonts')]) {
    const file = join(candidate, 'VarelaRound-Regular.ttf');
    if (existsSync(file)) return file;
  }
  throw new UserFacingError('font_missing', 'The cover font is missing from this installation (assets/fonts).');
}

export const escapeXml = (s: string) => s.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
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

/** Draws an SVG with the bundled font only. */
export function render(svg: string, width: number): Uint8Array {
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

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LTR = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]/;
export function isRtl(text: string): boolean {
  for (const ch of text) {
    if (RTL.test(ch)) return true;
    if (LTR.test(ch)) return false;
  }
  return false;
}

/**
 * Right-to-left text between right-to-left marks. The renderer lays a line out
 * left to right first, which would put a closing "?" or "…" on the wrong side.
 */
export const directed = (line: string) => (isRtl(line) ? `\u200F${line}\u200F` : line);

/** The font has one weight; titles are made chunky with a same-colour stroke of this share of the size. */
const BOLDEN = 0.05;
const widths = new Map<string, number>();

/** Width of a line in font-size units, measured with the real font. */
export function emWidth(line: string): number {
  let width = widths.get(line);
  if (width === undefined) {
    const direction = isRtl(line) ? ' direction="rtl"' : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="200"><text x="2000" y="140" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="100"${direction}>${escapeXml(line)}</text></svg>`;
    const box = new Resvg(svg, { font: { fontFiles: [fontFile()], loadSystemFonts: false, defaultFontFamily: FONT_FAMILY } }).getBBox();
    width = (box?.width ?? [...line].length * 60) / 100 + BOLDEN;
    if (widths.size > 500) widths.clear();
    widths.set(line, width);
  }
  return width;
}

/** Breaks a title into at most `maxLines` lines and picks the largest size that fits `width`. */
export function fitText(text: string, width: number, maxSize: number, maxLines = 3): { lines: string[]; size: number } {
  const words = text.trim().split(/\s+/);
  for (let size = maxSize; size >= 26; size -= 4) {
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (emWidth(next) * size <= width) line = next;
      else {
        if (line) lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
    if (lines.length <= maxLines && lines.every(l => emWidth(l) * size <= width)) return { lines, size };
  }
  // Too long even when small: cut it, with an ellipsis.
  const perLine = Math.max(4, Math.floor(width / (26 * 0.6)));
  const chars = [...words.join(' ')];
  const lines = Array.from({ length: maxLines }, (_, i) => chars.slice(i * perLine, (i + 1) * perLine).join('').trim()).filter(Boolean);
  if (chars.length > perLine * maxLines) lines[lines.length - 1] = `${[...lines[lines.length - 1]!].slice(0, -1).join('')}…`;
  return { lines, size: 26 };
}

interface TextLook {
  fill: string;
  /** A thick border around the letters, for reading over pictures. */
  outline?: string;
}

/** Chunky centred text; `y` is the top of the block. */
function textBlock(text: string, opts: { x: number; y: number; width: number; maxSize: number; maxLines?: number } & TextLook): { svg: string; height: number } {
  const { lines, size } = fitText(text, opts.width, opts.maxSize, opts.maxLines);
  const lineHeight = Math.round(size * 1.1);
  const tspan = (line: string, i: number, attributes: string) => {
    const dir = isRtl(line) ? ' direction="rtl" unicode-bidi="embed"' : '';
    return `<text x="${opts.x}" y="${opts.y + Math.round(size * 0.88) + i * lineHeight}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="${size}" ${attributes}${dir}>${escapeXml(directed(line))}</text>`;
  };
  const stroke = (colour: string, share: number) => `fill="${colour}" stroke="${colour}" stroke-width="${(size * share).toFixed(1)}" stroke-linejoin="round"`;
  const layers = [
    ...(opts.outline ? lines.map((l, i) => `<g transform="translate(0 ${Math.round(size * 0.08)})" opacity="0.35">${tspan(l, i, stroke('#000000', 0.24))}</g>`) : []),
    ...(opts.outline ? lines.map((l, i) => tspan(l, i, stroke(opts.outline!, 0.24))) : []),
    ...lines.map((l, i) => tspan(l, i, stroke(opts.fill, BOLDEN))),
  ];
  return { svg: layers.join(''), height: lines.length * lineHeight };
}

/** Background, scenery and text colours that belong together, with strong contrast for the title. */
interface Palette {
  top: string;
  bottom: string;
  title: string;
  outline: string;
  /** Labels behind the subtitle (and the storybook title). */
  label: string;
  labelText: string;
  hill: string;
  hillFront: string;
}

const PALETTES = {
  night: { top: '#141c46', bottom: '#4f5fb5', title: '#ffffff', outline: '#0d1233', label: '#ffd166', labelText: '#1d1640', hill: '#2c3a80', hillFront: '#1f2a62' },
  ocean: { top: '#0a6c7f', bottom: '#45c4b8', title: '#ffffff', outline: '#063f4b', label: '#ffe066', labelText: '#083f4a', hill: '#f5d58a', hillFront: '#eec266' },
  sunset: { top: '#e8434f', bottom: '#ffa45c', title: '#ffffff', outline: '#7a1730', label: '#fff4d6', labelText: '#7a1730', hill: '#7fb84a', hillFront: '#5a9a36' },
  berry: { top: '#4e2a8c', bottom: '#c74b9b', title: '#ffffff', outline: '#2d1253', label: '#ffe066', labelText: '#2d1253', hill: '#7b3fa6', hillFront: '#5c2b86' },
  sunny: { top: '#ffc531', bottom: '#ffe58a', title: '#3b1f5c', outline: '#ffffff', label: '#3b1f5c', labelText: '#ffffff', hill: '#8cc84b', hillFront: '#63a83a' },
  sky: { top: '#2f80ed', bottom: '#a7dcff', title: '#ffffff', outline: '#123f7a', label: '#ffffff', labelText: '#123f7a', hill: '#76c043', hillFront: '#549b2f' },
} satisfies Record<string, Palette>;

const NIGHT_SUBJECTS = /[🌙🌛🌜🌚🌝🌕⭐🌟✨🌌🌠🚀🪐🛸🦉😴💤🛌]/u;

function hue([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

const darker = (a: string, b: string) => (luminance(parseHex(a) ?? INK) <= luminance(parseHex(b) ?? INK) ? a : b);

type Palettes = [Palette, Palette, Palette, Palette];

/** Shades of one colour (the show's own artwork, or the one the parent asked for), one per layout. */
function shades(accent: Rgb): Palettes {
  const dark = hex(mix(accent, INK, 0.72));
  const onAccent = luminance(accent) > 0.62;
  const ground = { hill: hex(mix(accent, INK, 0.12)), hillFront: hex(mix(accent, INK, 0.3)) };
  return [
    { top: hex(accent), bottom: hex(mix(accent, INK, 0.35)), title: '#ffffff', outline: dark, label: '#ffffff', labelText: dark, ...ground },
    { top: hex(mix(accent, WHITE, onAccent ? 0.25 : 0.5)), bottom: hex(mix(accent, WHITE, 0.82)), title: '#ffffff', outline: dark, label: dark, labelText: '#ffffff', ...ground },
    { top: '#fff7e8', bottom: hex(mix(accent, WHITE, 0.7)), title: '#ffffff', outline: dark, label: hex(accent), labelText: onAccent ? dark : '#ffffff', ...ground },
    { top: hex(mix(accent, INK, 0.4)), bottom: hex(mix(accent, INK, 0.7)), title: '#ffffff', outline: dark, label: hex(mix(accent, WHITE, 0.75)), labelText: dark, ...ground },
  ];
}

/** Palettes that make the subject stand out: warm behind green, sunny behind blue, night for the sky. */
function palettesFor(input: CoverInput, heroSvg: Uint8Array | undefined): Palettes {
  const asked = parseHex(input.colors?.accent ?? '');
  const fromArt = artworkPalette(input.artwork)?.accent;
  let chosen: Palettes;
  if (asked ?? fromArt) chosen = shades((asked ?? fromArt)!);
  else {
    type Name = keyof typeof PALETTES;
    let names: [Name, Name, Name, Name] = ['ocean', 'sunset', 'berry', 'sky'];
    if (NIGHT_SUBJECTS.test(`${input.heroEmoji ?? ''}${input.decorations?.[0] ?? ''}`)) names = ['night', 'berry', 'ocean', 'sunset'];
    else if (heroSvg) {
      const colour = artworkPalette({ bytes: heroSvg, mimeType: 'image/svg+xml' })?.accent;
      const h = colour ? hue(colour) : -1;
      if (h >= 60 && h < 170) names = ['sunset', 'sky', 'sunny', 'berry'];
      else if (h >= 170 && h < 260) names = ['sunny', 'sunset', 'berry', 'night'];
      else if (h >= 260 && h < 330) names = ['sunny', 'sky', 'sunset', 'ocean'];
      else if (h >= 0) names = ['ocean', 'sky', 'berry', 'night'];
    }
    chosen = names.map(name => PALETTES[name]) as Palettes;
  }
  const background = parseHex(input.colors?.background ?? '');
  const text = parseHex(input.colors?.text ?? '');
  return chosen.map(p => ({ ...p, ...(background ? { top: hex(background), bottom: hex(background) } : {}), ...(text ? { title: hex(text) } : {}) })) as Palettes;
}

async function emojiSvg(emoji: string, source: SvgSource): Promise<Uint8Array | undefined> {
  try {
    const svg = await source(notoFilename(emoji));
    return svg ? Buffer.from(svg) : undefined;
  } catch {
    return undefined; // a picture that cannot be found is simply left out
  }
}

async function emojiImages(list: string[] | undefined, source: SvgSource): Promise<string[]> {
  const found = await Promise.all((list ?? []).slice(0, 6).map(e => emojiSvg(e, source)));
  return found.filter((s): s is Uint8Array => Boolean(s)).map(s => dataUri(s, 'image/svg+xml'));
}

/** A white die-cut edge with a soft shadow, like a sticker. */
const STICKER_FILTER = (id: string, edge: number) =>
  `<filter id="${id}" x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">` +
  `<feGaussianBlur in="SourceAlpha" stdDeviation="${(edge * 0.62).toFixed(1)}" result="soft"/>` +
  `<feComponentTransfer in="soft" result="grown"><feFuncA type="linear" slope="22" intercept="-1.4"/></feComponentTransfer>` +
  `<feGaussianBlur in="grown" stdDeviation="7" result="blur"/><feOffset in="blur" dy="10" result="offset"/>` +
  `<feFlood flood-color="#000000" flood-opacity="0.28"/><feComposite in2="offset" operator="in" result="shadow"/>` +
  `<feFlood flood-color="#ffffff"/><feComposite in2="grown" operator="in" result="rim"/>` +
  `<feMerge><feMergeNode in="shadow"/><feMergeNode in="rim"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;

const sticker = (href: string, x: number, y: number, size: number, rotate = 0, filter = 'cut') =>
  `<g transform="rotate(${rotate} ${x + size / 2} ${y + size / 2})"><g filter="url(#${filter})"><image x="${x}" y="${y}" width="${size}" height="${size}" xlink:href="${href}"/></g></g>`;

/** The show's artwork, never redrawn, in a white frame. */
const framed = (href: string, x: number, y: number, size: number, rotate: number, clipId: string) =>
  `<g transform="rotate(${rotate} ${x + size / 2} ${y + size / 2})">` +
  `<rect x="${x - 2}" y="${y + 12}" width="${size + 4}" height="${size + 4}" rx="44" fill="#000000" opacity="0.25"/>` +
  `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="42" fill="#ffffff"/>` +
  `<clipPath id="${clipId}"><rect x="${x + 16}" y="${y + 16}" width="${size - 32}" height="${size - 32}" rx="28"/></clipPath>` +
  `<image x="${x + 16}" y="${y + 16}" width="${size - 32}" height="${size - 32}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice" xlink:href="${href}"/></g>`;

function wrap(body: string, palette: Palette): string {
  const defs =
    `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${palette.top}"/><stop offset="1" stop-color="${palette.bottom}"/></linearGradient>` +
    STICKER_FILTER('cut', 9) +
    STICKER_FILTER('cut-big', 14);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${COVER_WIDTH}" height="${COVER_HEIGHT}" viewBox="0 0 ${COVER_WIDTH} ${COVER_HEIGHT}">` +
    `<defs>${defs}</defs><rect width="${COVER_WIDTH}" height="${COVER_HEIGHT}" fill="url(#bg)"/>${body}</svg>`
  );
}

/** A rounded label holding the subtitle, centred on `cx`, top at `y`. */
function labelled(text: string, cx: number, y: number, palette: Palette, maxWidth = 520): { svg: string; height: number } {
  const { lines, size } = fitText(text, maxWidth - 64, 48, 2);
  const width = Math.min(maxWidth, Math.max(...lines.map(l => emWidth(l) * size)) + 72);
  const block = textBlock(text, { x: cx, y: y + 14, width: maxWidth - 64, maxSize: 48, maxLines: 2, fill: palette.labelText });
  const height = block.height + 30;
  return { svg: `<rect x="${cx - width / 2}" y="${y}" width="${width}" height="${height}" rx="${Math.min(40, height / 2)}" fill="${palette.label}"/>${block.svg}`, height };
}

const labelHeight = (text: string) => {
  const { lines, size } = fitText(text, 456, 48, 2);
  return lines.length * Math.round(size * 1.1) + 30;
};

interface Pictures {
  hero?: string;
  art?: string;
  decorations: string[];
}

/** Long titles may use a fourth line rather than shrink further. */
const titleLines = (title: string) => ([...title].length > 30 ? 4 : 3);

/** Bold poster: a huge title, light rays, and one big subject. */
function poster(input: CoverInput, p: Palette, { hero, art, decorations }: Pictures): string {
  const cx = COVER_WIDTH / 2;
  const title = textBlock(input.title, { x: cx, y: 54, width: COVER_WIDTH - 90, maxSize: 124, maxLines: titleLines(input.title), fill: p.title, outline: p.outline });
  const bottom = input.subtitle ? COVER_HEIGHT - 44 - labelHeight(input.subtitle) : COVER_HEIGHT - 50;
  const top = 54 + title.height + 30;
  const size = Math.max(260, Math.min(art ? 520 : 470, bottom - top - (art ? 56 : 24)));
  const y = top + Math.max(0, (bottom - top - size) / 2);
  const middle = y + size / 2;
  const rays = Array.from({ length: 14 }, (_, i) => {
    const point = (a: number) => `${(cx + Math.cos(a) * 900).toFixed(0)} ${(middle + Math.sin(a) * 900).toFixed(0)}`;
    const from = (i * Math.PI * 2) / 14;
    return `<path d="M${cx} ${middle} L${point(from)} L${point(from + Math.PI / 14)} Z" fill="#ffffff" opacity="0.11"/>`;
  }).join('');
  const main = art ? framed(art, cx - size / 2, y, size, -2, 'poster-art') : hero ? sticker(hero, cx - size / 2, y, size, -4, 'cut-big') : '';
  const slots: [number, number, number][] = [
    [26, y + 6, -14],
    [COVER_WIDTH - 140, y + 30, 14],
    [30, y + size - 120, 12],
    [COVER_WIDTH - 144, y + size - 100, -12],
  ];
  const extras = decorations.slice(0, 4).map((d, i) => sticker(d, slots[i]![0], slots[i]![1], 112, slots[i]![2])).join('');
  const label = input.subtitle ? labelled(input.subtitle, cx, bottom, p).svg : '';
  return wrap(`${rays}${main}${extras}${title.svg}${label}`, p);
}

/** Storybook scene: the subject standing on rolling hills under a sky full of things from the story. */
function storybook(input: CoverInput, p: Palette, { hero, art, decorations }: Pictures): string {
  const cx = COVER_WIDTH / 2;
  const heading = fitText(input.title, COVER_WIDTH - 140, 96, titleLines(input.title));
  const cardHeight = heading.lines.length * Math.round(heading.size * 1.1) + 56;
  const title = textBlock(input.title, { x: cx, y: 62, width: COVER_WIDTH - 140, maxSize: 96, maxLines: titleLines(input.title), fill: p.labelText });
  const card = `<rect x="38" y="46" width="${COVER_WIDTH - 76}" height="${cardHeight}" rx="44" fill="#000000" opacity="0.22"/><rect x="38" y="36" width="${COVER_WIDTH - 76}" height="${cardHeight}" rx="44" fill="${p.label}"/>`;
  const ground = 770;
  const hills =
    `<path d="M0 ${ground - 40} C 150 ${ground - 150}, 330 ${ground - 20}, ${COVER_WIDTH} ${ground - 110} V ${COVER_HEIGHT} H 0 Z" fill="${p.hill}"/>` +
    `<path d="M0 ${ground + 50} C 220 ${ground - 60}, 420 ${ground + 130}, ${COVER_WIDTH} ${ground + 20} V ${COVER_HEIGHT} H 0 Z" fill="${p.hillFront}"/>`;
  const room = ground + 50 - (36 + cardHeight) - 40;
  const size = Math.max(240, Math.min(art ? 440 : 430, room));
  const y = ground + 50 - size;
  const main = art ? framed(art, cx - size / 2, y - 20, size, 0, 'story-art') : hero ? sticker(hero, cx - size / 2, y, size, 0, 'cut-big') : '';
  const sky = 36 + cardHeight + 16;
  const slots: [number, number, number, number][] = [
    [30, sky, 104, -10],
    [COVER_WIDTH - 140, sky + 22, 110, 10],
    [40, sky + 190, 78, 8],
    [COVER_WIDTH - 112, sky + 200, 76, -8],
    [22, ground + 4, 96, -6],
    [COVER_WIDTH - 118, ground + 4, 96, 6],
  ];
  const extras = decorations.map((d, i) => (slots[i] ? sticker(d, ...slots[i]!) : '')).join('');
  const label = input.subtitle ? labelled(input.subtitle, cx, COVER_HEIGHT - 44 - labelHeight(input.subtitle), p).svg : '';
  const twinkles = Array.from({ length: 22 }, (_, i) => `<circle cx="${((i * 173) % 600) + 19}" cy="${sky + ((i * 97) % 360)}" r="${2 + (i % 3) * 2}" fill="#ffffff" opacity="0.7"/>`).join('');
  return wrap(`${twinkles}${hills}${card}${title.svg}${extras}${main}${label}`, p);
}

/** Sticker collage: confetti, big tilted stickers and a title on a slanted block. */
function collage(input: CoverInput, p: Palette, { hero, art, decorations }: Pictures): string {
  const cx = COVER_WIDTH / 2;
  const heading = fitText(input.title, COVER_WIDTH - 130, 104, titleLines(input.title));
  const titleHeight = heading.lines.length * Math.round(heading.size * 1.1);
  const subtitleHeight = input.subtitle ? labelHeight(input.subtitle) + 18 : 0;
  const blockHeight = titleHeight + 60;
  const blockTop = COVER_HEIGHT - 40 - blockHeight - subtitleHeight;
  const colours = [p.label, p.hill, '#ff6b6b', '#4dc4ff', '#ffd23f'];
  const confetti = Array.from({ length: 46 }, (_, i) => {
    const x = (i * 151) % 610 + 14;
    const y = (i * 227) % 970 + 18;
    const colour = colours[i % colours.length];
    return i % 3 === 0
      ? `<circle cx="${x}" cy="${y}" r="${7 + (i % 4) * 3}" fill="${colour}"/>`
      : `<rect x="${x}" y="${y}" width="${12 + (i % 3) * 6}" height="${30 + (i % 2) * 8}" rx="6" fill="${colour}" transform="rotate(${(i * 47) % 180} ${x} ${y})"/>`;
  }).join('');
  const size = Math.max(250, Math.min(art ? 480 : 450, blockTop - 110));
  const y = Math.max(40, (blockTop - size) / 2);
  const main = art ? framed(art, cx - size / 2, y, size, -5, 'collage-art') : hero ? sticker(hero, cx - size / 2, y, size, -8, 'cut-big') : '';
  const slots: [number, number, number, number][] = [
    [28, 36, 132, -16],
    [COVER_WIDTH - 166, 44, 128, 15],
    [22, blockTop - 158, 124, 12],
    [COVER_WIDTH - 156, blockTop - 150, 132, -14],
  ];
  const extras = decorations.slice(0, 4).map((d, i) => sticker(d, ...slots[i]!)).join('');
  const block =
    `<g transform="rotate(-3 ${cx} ${blockTop + blockHeight / 2})"><rect x="30" y="${blockTop + 10}" width="${COVER_WIDTH - 60}" height="${blockHeight}" rx="34" fill="#000000" opacity="0.22"/>` +
    `<rect x="30" y="${blockTop}" width="${COVER_WIDTH - 60}" height="${blockHeight}" rx="34" fill="${darker(p.outline, p.title)}"/>` +
    textBlock(input.title, { x: cx, y: blockTop + 30, width: COVER_WIDTH - 130, maxSize: 104, maxLines: titleLines(input.title), fill: '#ffffff' }).svg +
    '</g>';
  const label = input.subtitle ? labelled(input.subtitle, cx, blockTop + blockHeight + 22, p).svg : '';
  return wrap(`${confetti}${main}${extras}${block}${label}`, p);
}

/** Window: the subject in a tall arch over a dotted wall, with the title underneath. */
function archWindow(input: CoverInput, p: Palette, { hero, art, decorations }: Pictures): string {
  const cx = COVER_WIDTH / 2;
  const heading = fitText(input.title, COVER_WIDTH - 90, 96, titleLines(input.title));
  const titleHeight = heading.lines.length * Math.round(heading.size * 1.1);
  const subtitleTop = input.subtitle ? COVER_HEIGHT - 44 - labelHeight(input.subtitle) : COVER_HEIGHT - 44;
  const titleTop = subtitleTop - titleHeight - (input.subtitle ? 24 : 10);
  const top = 44;
  const height = titleTop - 26 - top;
  const radius = Math.min(255, height * 0.6);
  const arch = (dy: number) =>
    `M${cx - radius} ${top + height + dy} V ${top + radius + dy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${top + radius + dy} V ${top + height + dy} Z`;
  const dots = Array.from({ length: 12 * 8 }, (_, i) => {
    const row = Math.floor(i / 8);
    return `<circle cx="${(i % 8) * 90 + (row % 2 ? 45 : 0) - 8}" cy="${row * 90 + 24}" r="12" fill="#ffffff" opacity="0.16"/>`;
  }).join('');
  const window = `<path d="${arch(12)}" fill="#000000" opacity="0.22"/><path d="${arch(0)}" fill="#fff7e8" stroke="${p.label}" stroke-width="14"/>`;
  const size = Math.max(200, Math.min(art ? 400 : 420, height - (art ? 130 : 70), radius * (art ? 1.6 : 1.75)));
  const y = top + (height - size) / 2 + Math.min(34, (height - size) / 4);
  const main = art ? framed(art, cx - size / 2, y, size, 0, 'arch-art') : hero ? sticker(hero, cx - size / 2, y, size, 0, 'cut-big') : '';
  const slots: [number, number, number, number][] = [
    [20, 34, 112, -12],
    [COVER_WIDTH - 132, 34, 112, 12],
    [16, top + height - 112, 104, 10],
    [COVER_WIDTH - 120, top + height - 112, 104, -10],
  ];
  const extras = decorations.slice(0, 4).map((d, i) => sticker(d, ...slots[i]!)).join('');
  const title = textBlock(input.title, { x: cx, y: titleTop, width: COVER_WIDTH - 90, maxSize: 96, maxLines: titleLines(input.title), fill: p.title, outline: p.outline });
  const label = input.subtitle ? labelled(input.subtitle, cx, subtitleTop, p).svg : '';
  return wrap(`${dots}${window}${main}${extras}${title.svg}${label}`, p);
}

/** A picture the agent drew for this card, with the title kept readable over it. */
export interface CoverDrawing {
  drawing: Drawing;
  /** A few words on the idea, shown under the option. */
  idea: string;
  titleAt?: 'top' | 'bottom';
}

function drawnCover(input: CoverInput, p: Palette, { drawing, titleAt = 'top' }: CoverDrawing, art: string | undefined): string {
  const cx = COVER_WIDTH / 2;
  const width = COVER_WIDTH - 80;
  const heading = fitText(input.title, width, 100, titleLines(input.title));
  const titleHeight = heading.lines.length * Math.round(heading.size * 1.1);
  const atTop = titleAt === 'top';
  const titleY = atTop ? 50 : COVER_HEIGHT - 50 - titleHeight;
  const title = textBlock(input.title, { x: cx, y: titleY, width, maxSize: 100, maxLines: titleLines(input.title), fill: '#ffffff', outline: '#1d1830' });
  const shade = (id: string, from: number, to: number) =>
    `<linearGradient id="${id}" x1="0" y1="${from}" x2="0" y2="${to}"><stop offset="0" stop-color="#000000" stop-opacity="0.45"/><stop offset="1" stop-color="#000000" stop-opacity="0"/></linearGradient>`;
  const shadeHeight = titleHeight + 130;
  const scrim =
    `<defs>${atTop ? shade('scrim', 0, 1) : shade('scrim', 1, 0)}</defs>` +
    `<rect x="0" y="${atTop ? 0 : COVER_HEIGHT - shadeHeight}" width="${COVER_WIDTH}" height="${shadeHeight}" fill="url(#scrim)"/>`;
  const label = input.subtitle ? labelled(input.subtitle, cx, atTop ? COVER_HEIGHT - 44 - labelHeight(input.subtitle) : 40, p).svg : '';
  const picture = `<svg x="0" y="0" width="${COVER_WIDTH}" height="${COVER_HEIGHT}" viewBox="${drawing.viewBox}" preserveAspectRatio="xMidYMid slice">${drawing.body}</svg>`;
  // The show's own artwork, when given, sits on the drawn scene and is never redrawn.
  const badge = art ? framed(art, cx - 170, atTop ? titleY + titleHeight + 60 : titleY - 400, 340, -3, 'drawn-art-frame') : '';
  return wrap(`${picture}${scrim}${badge}${title.svg}${label}`, p);
}

/**
 * Builds one cover option. Text and pictures stay at least about 24 px inside
 * the edge, because a printed sticker loses a little at the rounded corners.
 */
async function coverSvg(style: CoverStyle, input: CoverInput, emojiSource: SvgSource): Promise<string> {
  // Without artwork or a main emoji, the first decoration takes the main place.
  const heroEmoji = input.artwork ? undefined : (input.heroEmoji ?? input.decorations?.[0]);
  const heroSvg = heroEmoji ? await emojiSvg(heroEmoji, emojiSource) : undefined;
  const decorations = await emojiImages(input.heroEmoji || input.artwork ? input.decorations : input.decorations?.slice(1), emojiSource);
  const pictures: Pictures = {
    ...(heroSvg ? { hero: dataUri(heroSvg, 'image/svg+xml') } : {}),
    ...(input.artwork ? { art: dataUri(input.artwork.bytes, input.artwork.mimeType) } : {}),
    decorations,
  };
  const [first, second, third, fourth] = palettesFor(input, heroSvg);
  if (style === 'poster') return poster(input, first, pictures);
  if (style === 'framed') return storybook(input, second, pictures);
  if (style === 'playful') return collage(input, third, pictures);
  return archWindow(input, fourth, pictures);
}

export interface RenderedCover {
  style: CoverStyle | 'drawing';
  png: Uint8Array;
  idea?: string;
}

/** Drawn options first, then the built-in layouts. */
export async function renderCovers(input: CoverInput, styles: readonly CoverStyle[], emojiSource: SvgSource, drawings: readonly CoverDrawing[] = []): Promise<RenderedCover[]> {
  if (!input.title.trim()) throw new UserFacingError('bad_cover', 'A cover needs a title.');
  const out: RenderedCover[] = [];
  if (drawings.length) {
    const [palette] = palettesFor(input, undefined);
    const art = input.artwork ? dataUri(input.artwork.bytes, input.artwork.mimeType) : undefined;
    for (const one of drawings) {
      try {
        out.push({ style: 'drawing', idea: one.idea, png: render(drawnCover(input, palette, one, art), COVER_WIDTH) });
      } catch (error) {
        throw new UserFacingError('bad_drawing', `The drawing "${one.idea}" could not be drawn: ${(error as Error).message}`);
      }
    }
  }
  for (const style of styles) out.push({ style, png: render(await coverSvg(style, input, emojiSource), COVER_WIDTH) });
  return out;
}

const MAX_PREVIEW_BYTES = 650_000;
const shortened = (text: string, max: number) => ([...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text);

/** The options side by side, numbered, small enough to send back in a chat. */
export function coverPreview(covers: RenderedCover[]): Uint8Array {
  const { width: w, height: h, gap } = COVER_PREVIEW;
  const width = covers.length * w + (covers.length + 1) * gap;
  const height = h + gap * 2 + 50;
  const items = covers
    .map((c, i) => {
      const x = gap + i * (w + gap);
      return (
        `<clipPath id="p${i}"><rect x="${x}" y="${gap}" width="${w}" height="${h}" rx="18"/></clipPath>` +
        `<image x="${x}" y="${gap}" width="${w}" height="${h}" clip-path="url(#p${i})" xlink:href="${dataUri(c.png, 'image/png')}"/>` +
        `<text x="${x + w / 2}" y="${gap + h + 40}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="30" fill="#26222e">${i + 1} · ${escapeXml(shortened(c.idea ?? c.style, 18))}</text>`
      );
    })
    .join('');
  const sheet = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#f4f3f7"/>${items}</svg>`;
  let png = render(sheet, width);
  for (const scale of [0.75, 0.55]) {
    if (png.length <= MAX_PREVIEW_BYTES) break;
    png = render(sheet, Math.round(width * scale));
  }
  return png;
}

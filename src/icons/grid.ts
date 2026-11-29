import { Resvg } from '@resvg/resvg-js';

import { UserFacingError } from '../util/errors.js';
import { blank, drawScaled, encodePng, fillRect, type Rgba } from './png.js';

export const ICON_SIZE = 16;

/**
 * A 16x16 icon written as text, which an agent can read, draw and edit:
 * 16 rows of 16 characters, each character a palette key, `.` transparent.
 */
export interface PixelGrid {
  rows: string[];
  palette: Record<string, string>;
}

const KEY = /^[A-Za-z0-9#@$%&*+=?!~^]$/;
const HEX = /^#?([0-9a-fA-F]{6})$/;
const KEY_ORDER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function parseHex(value: string, key: string): [number, number, number] {
  const m = HEX.exec(value.trim());
  if (!m) throw new UserFacingError('bad_grid', `Palette colour for "${key}" must look like "#ff8800" (got "${value}").`);
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (r: number, g: number, b: number) => `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;

/** The 16x16 pixels of an icon picture (PNG or GIF bytes), kept crisp. */
export function iconPixels(bytes: Uint8Array, mimeType: string): Rgba {
  const href = `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${ICON_SIZE}" height="${ICON_SIZE}">` +
    `<image width="${ICON_SIZE}" height="${ICON_SIZE}" image-rendering="optimizeSpeed" xlink:href="${href}"/></svg>`;
  return { width: ICON_SIZE, height: ICON_SIZE, pixels: new Uint8Array(new Resvg(svg).render().pixels) };
}

/** Turns a text grid into pixels, with errors that say exactly which row and column is wrong. */
export function renderGrid(grid: PixelGrid): Rgba {
  if (grid.rows.length !== ICON_SIZE) {
    throw new UserFacingError('bad_grid', `An icon needs exactly ${ICON_SIZE} rows (got ${grid.rows.length}).`);
  }
  const colours = new Map<string, [number, number, number]>();
  for (const [key, value] of Object.entries(grid.palette)) {
    if (!KEY.test(key) || key === '.') throw new UserFacingError('bad_grid', `Palette keys must be single letters, digits or symbols other than "." (got "${key}").`);
    colours.set(key, parseHex(value, key));
  }
  const image = blank(ICON_SIZE, ICON_SIZE);
  grid.rows.forEach((row, y) => {
    const cells = [...row];
    if (cells.length !== ICON_SIZE) {
      throw new UserFacingError('bad_grid', `Row ${y + 1} has ${cells.length} characters; every row needs exactly ${ICON_SIZE}.`);
    }
    cells.forEach((cell, x) => {
      if (cell === '.') return;
      const rgb = colours.get(cell);
      if (!rgb) throw new UserFacingError('bad_grid', `Row ${y + 1}, column ${x + 1} uses "${cell}", which is not in the palette.`);
      const i = (y * ICON_SIZE + x) * 4;
      image.pixels.set([...rgb, 255], i);
    });
  });
  return image;
}

/**
 * Describes 16x16 pixels as a text grid, merging near-identical colours so the
 * palette stays small enough to edit by hand (at most `maxColours`).
 */
export function gridFromImage(image: Rgba, maxColours = 16): PixelGrid {
  type Bucket = { r: number; g: number; b: number; n: number };
  const buckets: Bucket[] = [];
  const assignment = new Array<number>(ICON_SIZE * ICON_SIZE).fill(-1);
  const distance = (a: Bucket, r: number, g: number, b: number) => (a.r / a.n - r) ** 2 + (a.g / a.n - g) ** 2 + (a.b / a.n - b) ** 2;

  for (let p = 0; p < ICON_SIZE * ICON_SIZE; p++) {
    const i = p * 4;
    if (image.pixels[i + 3]! < 128) continue;
    const [r, g, b] = [image.pixels[i]!, image.pixels[i + 1]!, image.pixels[i + 2]!];
    let best = buckets.findIndex(bucket => distance(bucket, r, g, b) < 24 ** 2);
    if (best < 0) {
      buckets.push({ r: 0, g: 0, b: 0, n: 0 });
      best = buckets.length - 1;
    }
    const bucket = buckets[best]!;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    bucket.n++;
    assignment[p] = best;
  }

  // Merge the two closest colours until the palette is small enough.
  const alive = buckets.map((_, i) => i);
  const parent = buckets.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  while (alive.length > maxColours) {
    let pair: [number, number] = [0, 1];
    let best = Infinity;
    for (let a = 0; a < alive.length; a++) {
      for (let b = a + 1; b < alive.length; b++) {
        const A = buckets[alive[a]!]!;
        const B = buckets[alive[b]!]!;
        const d = distance(A, B.r / B.n, B.g / B.n, B.b / B.n) * Math.min(A.n, B.n);
        if (d < best) {
          best = d;
          pair = [a, b];
        }
      }
    }
    const keep = buckets[alive[pair[0]]!]!;
    const drop = buckets[alive[pair[1]]!]!;
    keep.r += drop.r;
    keep.g += drop.g;
    keep.b += drop.b;
    keep.n += drop.n;
    parent[alive[pair[1]]!] = alive[pair[0]]!;
    alive.splice(pair[1], 1);
  }

  const keyOf = new Map<number, string>();
  const palette: Record<string, string> = {};
  // Most-used colour first, so keys read A = main colour, B = next, …
  const ordered = [...alive].sort((a, b) => buckets[b]!.n - buckets[a]!.n);
  ordered.forEach((index, n) => {
    const key = KEY_ORDER[n]!;
    const bucket = buckets[index]!;
    keyOf.set(index, key);
    palette[key] = toHex(Math.round(bucket.r / bucket.n), Math.round(bucket.g / bucket.n), Math.round(bucket.b / bucket.n));
  });
  const rows: string[] = [];
  for (let y = 0; y < ICON_SIZE; y++) {
    let row = '';
    for (let x = 0; x < ICON_SIZE; x++) {
      const a = assignment[y * ICON_SIZE + x]!;
      row += a < 0 ? '.' : keyOf.get(root(a))!;
    }
    rows.push(row);
  }
  return { rows, palette };
}

// 3x5 digits for the option numbers on preview sheets.
const DIGITS: Record<string, string[]> = {
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['##.', '..#', '.#.', '#..', '###'],
  '3': ['##.', '..#', '.#.', '..#', '##.'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '##.', '..#', '##.'],
  '6': ['.##', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '.#.', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '##.'],
};

/**
 * A preview the agent and the parent can actually look at: each icon 10x
 * larger on a dark tile (close to how the player's screen shows it), numbered
 * when there is more than one.
 */
export function previewSheet(icons: Rgba[]): Buffer {
  const scale = 10;
  const pad = 12;
  const tile = ICON_SIZE * scale + pad * 2;
  const gap = 8;
  const sheet = blank(icons.length * tile + (icons.length - 1) * gap, tile + (icons.length > 1 ? 24 : 0), [245, 245, 247], 255);
  icons.forEach((icon, i) => {
    const x = i * (tile + gap);
    fillRect(sheet, x, 0, tile, tile, [24, 24, 28]);
    drawScaled(sheet, icon, x + pad, pad, scale);
    if (icons.length > 1) {
      const digit = DIGITS[String(i + 1)];
      if (digit) {
        const dx = x + tile / 2 - 6;
        digit.forEach((line, row) =>
          [...line].forEach((c, col) => {
            if (c === '#') fillRect(sheet, dx + col * 4, tile + 3 + row * 4, 4, 4, [40, 40, 48]);
          }),
        );
      }
    }
  });
  return encodePng(sheet);
}

/**
 * Animated options as rows of frames (each 8x larger), numbered on the left,
 * so the movement can be checked even where images do not animate.
 */
export function motionSheet(rows: Rgba[][]): Buffer {
  const scale = 8;
  const tile = ICON_SIZE * scale + 12;
  const gap = 6;
  const label = rows.length > 1 ? 28 : 0;
  const columns = Math.max(...rows.map(r => r.length));
  const sheet = blank(label + columns * (tile + gap), rows.length * (tile + gap), [245, 245, 247], 255);
  rows.forEach((frames, r) => {
    const y = r * (tile + gap);
    if (rows.length > 1) {
      const digit = DIGITS[String(r + 1)];
      digit?.forEach((line, row) =>
        [...line].forEach((c, col) => {
          if (c === '#') fillRect(sheet, 6 + col * 4, y + tile / 2 - 10 + row * 4, 4, 4, [40, 40, 48]);
        }),
      );
    }
    frames.forEach((frame, f) => {
      const x = label + f * (tile + gap);
      fillRect(sheet, x, y, tile, tile, [24, 24, 28]);
      drawScaled(sheet, frame, x + 6, y + 6, scale);
    });
  });
  return encodePng(sheet);
}

export function iconPng(icon: Rgba): Buffer {
  return encodePng(icon);
}

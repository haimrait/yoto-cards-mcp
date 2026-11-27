import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Resvg } from '@resvg/resvg-js';

import { UserFacingError } from '../util/errors.js';
import { ICON_SIZE } from './grid.js';
import type { Rgba } from './png.js';

/**
 * Emoji artwork comes from Google's Noto Emoji (images under Apache 2.0),
 * pinned to one commit so an icon never changes underneath a family.
 */
export const NOTO_COMMIT = '99701e07d3d1fe1bdbcdb14964547f0fd592966f';
const NOTO_BASE = `https://raw.githubusercontent.com/googlefonts/noto-emoji/${NOTO_COMMIT}/2D/svg/`;

export type SvgSource = (filename: string) => Promise<string | undefined>;

/** Noto's file name for an emoji: code points in hex joined by "_", without the FE0F selector. */
export function notoFilename(emoji: string): string {
  const points = [...emoji.trim()].map(ch => ch.codePointAt(0)!).filter(cp => cp !== 0xfe0f);
  if (points.length === 0) throw new UserFacingError('bad_emoji', 'No emoji given.');
  if (points.length > 10 || points.some(cp => cp < 0x80 && cp !== 0x23 && cp !== 0x2a && !(cp >= 0x30 && cp <= 0x39))) {
    throw new UserFacingError('bad_emoji', `"${emoji}" is not a single emoji. Pass one emoji character, such as 🦖.`);
  }
  if (points.every(cp => cp >= 0x1f1e6 && cp <= 0x1f1ff)) {
    throw new UserFacingError('bad_emoji', 'Flag emoji are not available as icons. Draw the flag with a grid instead.');
  }
  return `emoji_u${points.map(cp => cp.toString(16)).join('_')}.svg`;
}

/** Fetches Noto SVGs from the pinned commit, keeping a copy on disk so each emoji downloads once. */
export function cachedNotoSource(cacheDir: string, fetchFn: typeof fetch = fetch): SvgSource {
  return async filename => {
    const cached = join(cacheDir, filename);
    try {
      return await readFile(cached, 'utf8');
    } catch {
      /* not cached yet */
    }
    const response = await fetchFn(`${NOTO_BASE}${filename}`, { signal: AbortSignal.timeout(20_000) });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new UserFacingError('emoji_unavailable', `Could not download the emoji artwork (HTTP ${response.status}). Try again shortly.`);
    const svg = await response.text();
    if (!svg.trimStart().startsWith('<svg') && !svg.trimStart().startsWith('<?xml')) {
      throw new UserFacingError('emoji_unavailable', 'The emoji artwork download was not an SVG image.');
    }
    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    await writeFile(cached, svg, { mode: 0o600 });
    return svg;
  };
}

/**
 * Pixel-art downscale: render 4x larger, then give each 16x16 cell the
 * dominant colour of its 4x4 block (no blending), with a hard alpha edge.
 * Plain resizing blurs everything at this size; this keeps edges crisp.
 */
export function svgToIcon(svg: string): Rgba {
  const big = ICON_SIZE * 4;
  const rendered = new Resvg(svg, { fitTo: { mode: 'width', value: big }, shapeRendering: 2, font: { loadSystemFonts: false } }).render();
  const src = rendered.pixels;
  const width = rendered.width;
  const height = rendered.height;
  // Emoji are square, but centre anything that is not.
  const offY = Math.max(0, Math.floor((height - big) / 2));
  const out = new Uint8Array(ICON_SIZE * ICON_SIZE * 4);
  for (let cy = 0; cy < ICON_SIZE; cy++) {
    for (let cx = 0; cx < ICON_SIZE; cx++) {
      const counts = new Map<number, { n: number; r: number; g: number; b: number }>();
      let opaque = 0;
      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) {
          const sy = offY + cy * 4 + y;
          const sx = cx * 4 + x;
          if (sy >= height || sx >= width) continue;
          const i = (sy * width + sx) * 4;
          if (src[i + 3]! < 128) continue;
          opaque++;
          const key = ((src[i]! >> 4) << 8) | ((src[i + 1]! >> 4) << 4) | (src[i + 2]! >> 4);
          const c = counts.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
          c.n++;
          c.r += src[i]!;
          c.g += src[i + 1]!;
          c.b += src[i + 2]!;
          counts.set(key, c);
        }
      }
      if (opaque < 6) continue;
      const best = [...counts.values()].sort((a, b) => b.n - a.n)[0]!;
      out.set([Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n), 255], (cy * ICON_SIZE + cx) * 4);
    }
  }
  return { width: ICON_SIZE, height: ICON_SIZE, pixels: out };
}

export async function emojiToIcon(emoji: string, source: SvgSource): Promise<Rgba> {
  const filename = notoFilename(emoji);
  const svg = await source(filename);
  if (!svg) {
    throw new UserFacingError(
      'emoji_not_found',
      `No artwork for "${emoji}". Try a simpler emoji (without skin tone or gender), or draw it with a grid.`,
    );
  }
  return svgToIcon(svg);
}

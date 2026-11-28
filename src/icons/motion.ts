import type { GifFrame } from './gif.js';
import { ICON_SIZE } from './grid.js';
import type { Rgba } from './png.js';

/**
 * Gentle loops made from a finished 16x16 icon. Yoto's guidance for animated
 * icons is "simple and subtle": small movements, few frames, calm speeds.
 */
export const MOTIONS = ['bounce', 'wiggle', 'float', 'pulse', 'twinkle', 'flip'] as const;
export type Motion = (typeof MOTIONS)[number];

export const MOTION_HELP: Record<Motion, string> = {
  bounce: 'hops up and lands (animals, balls, happy things)',
  wiggle: 'tilts side to side (creatures, giggles)',
  float: 'drifts slowly up and down (balloons, clouds, space, fish)',
  pulse: 'glows brighter and softer (stars, hearts, lights, magic)',
  twinkle: 'little sparkles appear around it (night, magic, treasure)',
  flip: 'turns around like a coin (coins, cards, spinning things)',
};

const at = (img: Rgba, x: number, y: number) => (y * img.width + x) * 4;

function blankLike(img: Rgba): Rgba {
  return { width: img.width, height: img.height, pixels: new Uint8Array(img.pixels.length) };
}

/** Moves the picture by whole pixels; what slides off an edge is dropped. */
function shift(img: Rgba, dx: number, dy: number): Rgba {
  const out = blankLike(img);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const sx = x - dx;
      const sy = y - dy;
      if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
      out.pixels.set(img.pixels.subarray(at(img, sx, sy), at(img, sx, sy) + 4), at(img, x, y));
    }
  }
  return out;
}

/** Room around the picture, so movements stay inside the 16x16 square where possible. */
function margins(img: Rgba): { top: number; bottom: number; left: number; right: number } {
  let top = img.height;
  let bottom = -1;
  let left = img.width;
  let right = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.pixels[at(img, x, y) + 3]! < 128) continue;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  if (bottom < 0) return { top: 0, bottom: 0, left: 0, right: 0 };
  return { top, bottom: img.height - 1 - bottom, left, right: img.width - 1 - right };
}

/** Squashes the picture horizontally around its centre (scale 0..1), mirrored when `mirror`. */
function squash(img: Rgba, scale: number, mirror: boolean): Rgba {
  const out = blankLike(img);
  const cx = (img.width - 1) / 2;
  if (scale < 0.12) {
    // Edge-on: a one-pixel line in the picture's main colour.
    for (let y = 0; y < img.height; y++) {
      const row = [...Array(img.width).keys()].map(x => at(img, x, y)).find(i => img.pixels[i + 3]! >= 128);
      if (row !== undefined) out.pixels.set(img.pixels.subarray(row, row + 4), at(img, Math.round(cx), y));
    }
    return out;
  }
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      let sx = Math.round(cx + (x - cx) / scale);
      if (mirror) sx = img.width - 1 - sx;
      if (sx < 0 || sx >= img.width) continue;
      out.pixels.set(img.pixels.subarray(at(img, sx, y), at(img, sx, y) + 4), at(img, x, y));
    }
  }
  return out;
}

function brighten(img: Rgba, amount: number): Rgba {
  const out = { ...img, pixels: new Uint8Array(img.pixels) };
  for (let i = 0; i < out.pixels.length; i += 4) {
    if (out.pixels[i + 3]! < 128) continue;
    for (let k = 0; k < 3; k++) {
      const v = out.pixels[i + k]!;
      out.pixels[i + k] = Math.round(amount >= 0 ? v + (255 - v) * amount : v * (1 + amount));
    }
  }
  return out;
}

/** Sparkles on empty pixels near the picture, a different set each frame. */
function sparkles(img: Rgba, seed: number): Rgba {
  const out = { ...img, pixels: new Uint8Array(img.pixels) };
  const empty: [number, number][] = [];
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.pixels[at(img, x, y) + 3]! >= 128) continue;
      const nearPicture = [-2, -1, 1, 2].some(d => {
        const nx = x + d;
        const ny = y + d;
        return (nx >= 0 && nx < img.width && img.pixels[at(img, nx, y) + 3]! >= 128) || (ny >= 0 && ny < img.height && img.pixels[at(img, x, ny) + 3]! >= 128);
      });
      if (nearPicture || x < 2 || y < 2 || x > img.width - 3 || y > img.height - 3) empty.push([x, y]);
    }
  }
  const colours = [
    [255, 244, 179],
    [255, 255, 255],
    [255, 214, 102],
  ];
  for (let n = 0; n < Math.min(3, empty.length); n++) {
    const [x, y] = empty[(seed * 7 + n * 13 + n * n * 5) % empty.length]!;
    out.pixels.set([...colours[(seed + n) % 3]!, 255], at(img, x, y));
  }
  return out;
}

/** The frames for one motion. Delays are in milliseconds. */
export function animate(icon: Rgba, motion: Motion): GifFrame[] {
  if (icon.width !== ICON_SIZE || icon.height !== ICON_SIZE) throw new Error('Animations are made from 16x16 icons.');
  const m = margins(icon);
  const lift = Math.max(1, Math.min(2, m.top)); // hop as high as the space above allows
  switch (motion) {
    case 'bounce':
      return [0, -1, -lift, -1, 0, 0].map((dy, i) => ({ image: shift(icon, 0, dy), delayMs: i >= 4 ? 220 : 110 }));
    case 'wiggle':
      return [0, 1, 0, -1].map(dx => ({ image: shift(icon, dx, 0), delayMs: 160 }));
    case 'float':
      return [0, -1, -1, 0, 0, Math.min(1, m.bottom), Math.min(1, m.bottom), 0].map(dy => ({ image: shift(icon, 0, dy), delayMs: 240 }));
    case 'pulse':
      return [0, 0.12, 0.25, 0.12, 0, -0.1].map(a => ({ image: brighten(icon, a), delayMs: 180 }));
    case 'twinkle':
      return [0, 1, 2, 3].map(seed => ({ image: sparkles(icon, seed), delayMs: 260 }));
    case 'flip':
      return [
        [1, false],
        [0.6, false],
        [0.05, false],
        [0.6, true],
        [1, true],
        [0.6, true],
        [0.05, true],
        [0.6, false],
      ].map(([s, mirror], i) => ({ image: squash(icon, s as number, mirror as boolean), delayMs: i % 4 === 0 ? 400 : 90 }));
  }
}

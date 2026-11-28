import { UserFacingError } from '../util/errors.js';
import type { Rgba } from './png.js';

/**
 * A minimal animated GIF89a encoder for small pixel art: one global palette
 * (up to 255 colours plus transparency), looping forever, a delay per frame.
 * Pixels with alpha under 128 are transparent.
 */
export interface GifFrame {
  image: Rgba;
  delayMs: number;
}

function buildPalette(frames: GifFrame[]): { palette: number[][]; index: Map<number, number>; transparent: number } {
  const index = new Map<number, number>();
  const palette: number[][] = [[0, 0, 0]]; // slot 0: transparent
  for (const { image } of frames) {
    for (let i = 0; i < image.pixels.length; i += 4) {
      if (image.pixels[i + 3]! < 128) continue;
      const key = (image.pixels[i]! << 16) | (image.pixels[i + 1]! << 8) | image.pixels[i + 2]!;
      if (index.has(key)) continue;
      if (palette.length >= 256) throw new UserFacingError('too_many_colours', 'An animated icon can use at most 255 colours.');
      index.set(key, palette.length);
      palette.push([image.pixels[i]!, image.pixels[i + 1]!, image.pixels[i + 2]!]);
    }
  }
  return { palette, index, transparent: 0 };
}

/** GIF's variable-width LZW, as specified (clear code first, end-of-information last). */
export function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  const out: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;
  let codeSize = minCodeSize + 1;
  const write = (code: number) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      out.push(bitBuffer & 0xff);
      bitBuffer >>>= 8;
      bitCount -= 8;
    }
  };
  let dict = new Map<string, number>();
  let next = end + 1;
  const reset = () => {
    dict = new Map();
    next = end + 1;
    codeSize = minCodeSize + 1;
  };
  write(clear);
  let prefix = String(indices[0]);
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]!;
    const joined = `${prefix},${k}`;
    if (dict.has(joined)) {
      prefix = joined;
      continue;
    }
    write(prefix.includes(',') ? dict.get(prefix)! : Number(prefix));
    if (next < 4096) {
      dict.set(joined, next++);
      if (next > 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      write(clear);
      reset();
    }
    prefix = String(k);
  }
  write(prefix.includes(',') ? dict.get(prefix)! : Number(prefix));
  write(end);
  if (bitCount > 0) out.push(bitBuffer & 0xff);
  return Uint8Array.from(out);
}

export function encodeGif(frames: GifFrame[]): Uint8Array {
  if (frames.length === 0) throw new UserFacingError('bad_animation', 'An animation needs at least one frame.');
  const { width, height } = frames[0]!.image;
  if (frames.some(f => f.image.width !== width || f.image.height !== height)) throw new UserFacingError('bad_animation', 'All frames must be the same size.');
  const { palette, index, transparent } = buildPalette(frames);
  let bits = 1;
  while (1 << bits < palette.length) bits++;
  const size = 1 << bits;
  const minCodeSize = Math.max(2, bits);

  const bytes: number[] = [];
  const u16 = (n: number) => bytes.push(n & 0xff, (n >> 8) & 0xff);
  bytes.push(...Buffer.from('GIF89a', 'ascii'));
  u16(width);
  u16(height);
  bytes.push(0x80 | ((bits - 1) << 4) | (bits - 1), 0, 0); // global colour table
  for (let i = 0; i < size; i++) bytes.push(...(palette[i] ?? [0, 0, 0]));
  // Loop forever (NETSCAPE2.0 application extension).
  bytes.push(0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0', 'ascii'), 0x03, 0x01, 0x00, 0x00, 0x00);

  for (const frame of frames) {
    // Graphic control: restore to background between frames, transparent index, delay in 1/100 s.
    bytes.push(0x21, 0xf9, 0x04, (2 << 2) | 0x01);
    u16(Math.max(2, Math.round(frame.delayMs / 10)));
    bytes.push(transparent, 0x00);
    bytes.push(0x2c);
    u16(0);
    u16(0);
    u16(width);
    u16(height);
    bytes.push(0x00);
    const pixels = new Uint8Array(width * height);
    for (let p = 0; p < width * height; p++) {
      const i = p * 4;
      if (frame.image.pixels[i + 3]! < 128) pixels[p] = transparent;
      else pixels[p] = index.get((frame.image.pixels[i]! << 16) | (frame.image.pixels[i + 1]! << 8) | frame.image.pixels[i + 2]!)!;
    }
    const data = lzwEncode(pixels, minCodeSize);
    bytes.push(minCodeSize);
    for (let at = 0; at < data.length; at += 255) {
      const block = data.subarray(at, at + 255);
      bytes.push(block.length, ...block);
    }
    bytes.push(0x00);
  }
  bytes.push(0x3b);
  return Uint8Array.from(bytes);
}

import { deflateSync } from 'node:zlib';

/** An RGBA image: `pixels` is width*height*4 bytes, row by row. */
export interface Rgba {
  width: number;
  height: number;
  pixels: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Encodes 8-bit RGBA as a PNG (the 32-bit format Yoto asks icons to use). */
export function encodePng(image: Rgba): Buffer {
  const { width, height, pixels } = image;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // colour type: RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

export function blank(width: number, height: number, rgb: [number, number, number] = [0, 0, 0], alpha = 0): Rgba {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = rgb[0];
    pixels[i + 1] = rgb[1];
    pixels[i + 2] = rgb[2];
    pixels[i + 3] = alpha;
  }
  return { width, height, pixels };
}

/** Draws `src` scaled up `scale` times (nearest neighbour) onto `dst` at (x, y), alpha-blended. */
export function drawScaled(dst: Rgba, src: Rgba, x: number, y: number, scale: number): void {
  for (let sy = 0; sy < src.height; sy++) {
    for (let sx = 0; sx < src.width; sx++) {
      const s = (sy * src.width + sx) * 4;
      const a = src.pixels[s + 3]! / 255;
      if (a === 0) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = x + sx * scale + dx;
          const py = y + sy * scale + dy;
          if (px < 0 || py < 0 || px >= dst.width || py >= dst.height) continue;
          const d = (py * dst.width + px) * 4;
          for (let k = 0; k < 3; k++) dst.pixels[d + k] = Math.round(src.pixels[s + k]! * a + dst.pixels[d + k]! * (1 - a));
          dst.pixels[d + 3] = 255;
        }
      }
    }
  }
}

/** Fills a rectangle; used for preview backgrounds and number badges. */
export function fillRect(dst: Rgba, x: number, y: number, w: number, h: number, rgb: [number, number, number]): void {
  for (let py = Math.max(0, y); py < Math.min(dst.height, y + h); py++) {
    for (let px = Math.max(0, x); px < Math.min(dst.width, x + w); px++) {
      const d = (py * dst.width + px) * 4;
      dst.pixels[d] = rgb[0];
      dst.pixels[d + 1] = rgb[1];
      dst.pixels[d + 2] = rgb[2];
      dst.pixels[d + 3] = 255;
    }
  }
}

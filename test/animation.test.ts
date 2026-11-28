import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { encodeGif } from '../src/icons/gif.js';
import { renderGrid } from '../src/icons/grid.js';
import { animate, MOTIONS } from '../src/icons/motion.js';
import type { Rgba } from '../src/icons/png.js';
import { buildServer } from '../src/mcp/server.js';
import { makeTestApp } from './fakes.js';

/** A small GIF decoder, independent of the encoder, to check what players will read. */
function decodeGif(bytes: Uint8Array) {
  let p = 0;
  const u8 = () => bytes[p++]!;
  const u16 = () => bytes[p++]! | (bytes[p++]! << 8);
  expect(new TextDecoder().decode(bytes.subarray(0, 6))).toBe('GIF89a');
  p = 6;
  const width = u16();
  const height = u16();
  const packed = u8();
  p += 2;
  const palette: number[][] = [];
  if (packed & 0x80) for (let i = 0; i < 1 << ((packed & 7) + 1); i++) palette.push([u8(), u8(), u8()]);
  const frames: { delayMs: number; transparent?: number; pixels: Uint8Array }[] = [];
  let loops = false;
  let gce: { delayMs: number; transparent?: number } = { delayMs: 0 };
  for (;;) {
    const block = u8();
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = u8();
      const subBlocks: number[][] = [];
      for (let size = u8(); size; size = u8()) subBlocks.push([...bytes.subarray(p, (p += size))]);
      if (label === 0xf9) {
        const b = subBlocks[0]!;
        gce = { delayMs: (b[1]! | (b[2]! << 8)) * 10, ...(b[0]! & 1 ? { transparent: b[3]! } : {}) };
      }
      if (label === 0xff && String.fromCharCode(...subBlocks[0]!) === 'NETSCAPE2.0') loops = true;
      continue;
    }
    expect(block).toBe(0x2c);
    p += 8;
    expect(u8() & 0x80).toBe(0); // no local palette
    const minCodeSize = u8();
    const data: number[] = [];
    for (let size = u8(); size; size = u8()) data.push(...bytes.subarray(p, (p += size)));
    // LZW decode
    const clear = 1 << minCodeSize;
    let codeSize = minCodeSize + 1;
    let dict: number[][] = [];
    const reset = () => {
      dict = Array.from({ length: clear + 2 }, (_, i) => [i]);
      codeSize = minCodeSize + 1;
    };
    reset();
    const out: number[] = [];
    let bit = 0;
    let prev: number[] | undefined;
    for (;;) {
      let code = 0;
      for (let i = 0; i < codeSize; i++, bit++) code |= ((data[bit >> 3]! >> (bit & 7)) & 1) << i;
      if (code === clear) {
        reset();
        prev = undefined;
        continue;
      }
      if (code === clear + 1) break;
      const entry = dict[code] ?? (prev ? [...prev, prev[0]!] : []);
      out.push(...entry);
      if (prev) dict.push([...prev, entry[0]!]);
      prev = entry;
      if (dict.length === 1 << codeSize && codeSize < 12) codeSize++;
    }
    frames.push({ ...gce, pixels: Uint8Array.from(out) });
  }
  return { width, height, palette, frames, loops };
}

function toRgba(decoded: ReturnType<typeof decodeGif>, f: number): Rgba {
  const frame = decoded.frames[f]!;
  const pixels = new Uint8Array(decoded.width * decoded.height * 4);
  frame.pixels.forEach((idx, i) => {
    if (idx === frame.transparent) return;
    pixels.set([...decoded.palette[idx]!, 255], i * 4);
  });
  return { width: decoded.width, height: decoded.height, pixels };
}

const STAR = renderGrid({
  rows: [
    '................',
    '................',
    '.......AA.......',
    '.......AA.......',
    '......AAAA......',
    '..AAAAABBAAAAA..',
    '...AAAABBAAAA...',
    '....AAAAAAAA....',
    '.....AAAAAA.....',
    '....AAAAAAAA....',
    '....AAA..AAA....',
    '...AA......AA...',
    '................',
    '................',
    '................',
    '................',
  ],
  palette: { A: '#ffc107', B: '#ff6f00' },
});

describe('GIF encoder', () => {
  it('round-trips every frame exactly, with transparency, delays and looping', () => {
    for (const motion of MOTIONS) {
      const frames = animate(STAR, motion);
      const gif = decodeGif(encodeGif(frames));
      expect(gif).toMatchObject({ width: 16, height: 16, loops: true });
      expect(gif.frames).toHaveLength(frames.length);
      frames.forEach((frame, i) => {
        expect(toRgba(gif, i).pixels, `${motion} frame ${i}`).toEqual(frame.image.pixels.map((v, k) => (frame.image.pixels[k - (k % 4) + 3]! < 128 ? 0 : v)));
        expect(gif.frames[i]!.delayMs).toBe(Math.round(frame.delayMs / 10) * 10);
      });
    }
  });

  it('handles many colours (dictionary growth) and refuses more than a GIF can hold', () => {
    const pixels = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < 256; i++) pixels.set([i % 250, 255 - (i % 250), ((i % 250) * 7) % 256, 255], i * 4);
    const image = { width: 16, height: 16, pixels };
    const gif = decodeGif(encodeGif([{ image, delayMs: 100 }, { image: STAR, delayMs: 100 }]));
    expect(toRgba(gif, 0).pixels).toEqual(pixels);
    expect(toRgba(gif, 1).pixels).toEqual(STAR.pixels.map((v, k) => (STAR.pixels[k - (k % 4) + 3]! < 128 ? 0 : v)));

    const tooMany = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < 256; i++) tooMany.set([i, i, i, 255], i * 4);
    expect(() => encodeGif([{ image: { width: 16, height: 16, pixels: tooMany }, delayMs: 100 }])).toThrow(/at most 255 colours/);
  });
});

describe('motions', () => {
  it('bounce lifts the picture and lands it again', () => {
    const frames = animate(STAR, 'bounce');
    const topRow = (img: Rgba) => [...Array(16).keys()].find(y => [...Array(16).keys()].some(x => img.pixels[(y * 16 + x) * 4 + 3]! > 0));
    expect(frames.map(f => topRow(f.image))).toEqual([2, 1, 0, 1, 2, 2]);
  });

  it('flip shows the mirror image halfway', () => {
    const frames = animate(STAR, 'flip');
    const mirrored = frames[4]!.image;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      expect(mirrored.pixels[(y * 16 + x) * 4 + 3]).toBe(STAR.pixels[(y * 16 + (15 - x)) * 4 + 3]);
    }
  });

  it('twinkle only adds sparkles on empty pixels, and pulse changes brightness', () => {
    const twinkle = animate(STAR, 'twinkle');
    for (const { image } of twinkle) {
      for (let i = 0; i < 256; i++) if (STAR.pixels[i * 4 + 3]) expect(image.pixels.subarray(i * 4, i * 4 + 4)).toEqual(STAR.pixels.subarray(i * 4, i * 4 + 4));
    }
    expect(new Set(twinkle.map(f => f.image.pixels.join(','))).size).toBeGreaterThan(1);
    const pulse = animate(STAR, 'pulse');
    const brightness = (img: Rgba) => img.pixels.reduce((s, v, k) => s + (k % 4 === 3 ? 0 : v), 0);
    expect(brightness(pulse[2]!.image)).toBeGreaterThan(brightness(pulse[0]!.image));
  });
});

describe('animated icons over MCP', () => {
  it('previews the frames and uploads the GIF without Yoto converting it', async () => {
    const { app, fake } = await makeTestApp();
    const cardId = fake.addCard('Animated', ['a', 'b']);
    const client = new Client({ name: 't', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer(app).connect(b);
    await client.connect(a);

    const made = await client.callTool({ name: 'make_icon', arguments: { emoji: ['⭐', '🦖'], motion: 'bounce' } });
    const content = made.content as { type: string; text?: string }[];
    expect(content[0]!.type).toBe('image');
    expect(content[1]!.text).toMatch(/2 animated icon options/);
    const options = JSON.parse(content[1]!.text!.slice(content[1]!.text!.indexOf('\n\n') + 2)) as { icon: string; source: string; frames: number }[];
    expect(options[0]).toMatchObject({ source: 'emoji ⭐, bounce', frames: 6 });
    const draft = await app.iconDrafts.get(options[0]!.icon);
    expect(draft.mimeType).toBe('image/gif');

    await client.callTool({ name: 'set_track_icons', arguments: { card_id: cardId, icons: [{ track: 1, icon: options[0]!.icon }, { track: 2, emoji: '🌙', motion: 'float' }] } });
    const uploads = fake.requests.filter(r => r.url.includes('/displayIcons/user/me/upload'));
    expect(uploads).toHaveLength(2);
    expect(uploads.every(u => u.url.includes('autoConvert=false'))).toBe(true);
  });
});

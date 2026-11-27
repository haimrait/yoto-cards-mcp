import { inflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { IconDrafts } from '../src/icons/drafts.js';
import { emojiToIcon, notoFilename, svgToIcon } from '../src/icons/emoji.js';
import { gridFromImage, previewSheet, renderGrid } from '../src/icons/grid.js';
import { encodePng } from '../src/icons/png.js';
import { MemoryStore } from '../src/storage/store.js';
import { fakeEmojiSource } from './fakes.js';

/** Reads back an RGBA PNG written by encodePng (filter type 0 only). */
function decodePng(png: Buffer) {
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at);
    const type = png.toString('ascii', at + 4, at + 8);
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
    at += len + 12;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) pixels.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
  return { width, height, pixels };
}

const SMILE = [
  '................',
  '.....AAAAAA.....',
  '...AAAAAAAAAA...',
  '..AAAAAAAAAAAA..',
  '.AAAABAAAABAAAA.',
  '.AAAABAAAABAAAA.',
  'AAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAA',
  'AABAAAAAAAAAABAA',
  '.AABAAAAAAAABAA.',
  '.AAABBBBBBBBAAA.',
  '..AAAAAAAAAAAA..',
  '...AAAAAAAAAA...',
  '.....AAAAAA.....',
  '................',
];

describe('pixel grids', () => {
  it('renders a grid to exact pixels and back to the same grid', () => {
    const icon = renderGrid({ rows: SMILE, palette: { A: '#ffcc00', B: '#202020' } });
    expect([...icon.pixels.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    const at = (x: number, y: number) => [...icon.pixels.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)];
    expect(at(5, 1)).toEqual([255, 204, 0, 255]);
    expect(at(5, 4)).toEqual([32, 32, 32, 255]);
    const back = gridFromImage(icon);
    expect(back.rows).toEqual(SMILE);
    expect(back.palette).toEqual({ A: '#ffcc00', B: '#202020' });
  });

  it('explains exactly what is wrong with a bad grid', () => {
    expect(() => renderGrid({ rows: SMILE.slice(1), palette: { A: '#fc0', B: '#000000' } })).toThrow(/exactly 16 rows/);
    expect(() => renderGrid({ rows: [...SMILE.slice(0, 15), 'AAA'], palette: { A: '#ffcc00', B: '#000000' } })).toThrow(/Row 16 has 3/);
    expect(() => renderGrid({ rows: SMILE, palette: { A: '#ffcc00' } })).toThrow(/Row 5, column 6 uses "B"/);
    expect(() => renderGrid({ rows: SMILE, palette: { A: 'yellow', B: '#000000' } })).toThrow(/#ff8800/);
  });

  it('keeps palettes small enough to edit', () => {
    const icon = renderGrid({ rows: SMILE, palette: { A: '#ffcc00', B: '#202020' } });
    for (let i = 0; i < 256; i++) if (icon.pixels[i * 4 + 3]) icon.pixels[i * 4] = (i * 7) % 256;
    expect(Object.keys(gridFromImage(icon, 8).palette).length).toBeLessThanOrEqual(8);
  });

  it('encodes valid 16x16 RGBA PNGs and numbered preview sheets', () => {
    const icon = renderGrid({ rows: SMILE, palette: { A: '#ffcc00', B: '#202020' } });
    const decoded = decodePng(encodePng(icon));
    expect(decoded).toMatchObject({ width: 16, height: 16 });
    expect(decoded.pixels).toEqual(icon.pixels);
    const sheet = decodePng(previewSheet([icon, icon, icon]));
    expect(sheet.width).toBe(3 * 184 + 2 * 8);
    expect(sheet.height).toBe(184 + 24);
  });
});

describe('emoji icons', () => {
  it('maps emoji to Noto file names, dropping the FE0F selector', () => {
    expect(notoFilename('🦖')).toBe('emoji_u1f996.svg');
    expect(notoFilename('❤️')).toBe('emoji_u2764.svg');
    expect(notoFilename('🏳️‍🌈')).toBe('emoji_u1f3f3_200d_1f308.svg');
    expect(notoFilename('👨‍🍳')).toBe('emoji_u1f468_200d_1f373.svg');
    expect(() => notoFilename('dinosaur')).toThrow(/single emoji/);
    expect(() => notoFilename('🇮🇱')).toThrow(/Flag/);
  });

  it('turns SVG artwork into a crisp 16x16 icon with hard edges', () => {
    const icon = svgToIcon('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" fill="#00ff00"/></svg>');
    const alpha = [...Array(256).keys()].map(i => icon.pixels[i * 4 + 3]);
    expect(new Set(alpha)).toEqual(new Set([0, 255]));
    expect(alpha.filter(a => a === 255)).toHaveLength(64);
    expect([...icon.pixels.subarray((8 * 16 + 8) * 4, (8 * 16 + 8) * 4 + 4)]).toEqual([0, 255, 0, 255]);
  });

  it('reports emoji without artwork clearly', async () => {
    await expect(emojiToIcon('❓', fakeEmojiSource)).rejects.toThrow(/No artwork/);
  });
});

describe('icon drafts', () => {
  it('stores drafts by content hash and finds them by reference', async () => {
    const drafts = new IconDrafts(new MemoryStore());
    const icon = renderGrid({ rows: SMILE, palette: { A: '#ffcc00', B: '#202020' } });
    const a = await drafts.save(icon, 'drawn grid');
    const b = await drafts.save(icon, 'drawn grid');
    expect(a.draftId).toBe(b.draftId);
    expect((await drafts.get(`draft:${a.draftId}`)).source).toBe('drawn grid');
    await expect(drafts.get('draft:000000000000')).rejects.toThrow(/not found/);
    await expect(drafts.get('nonsense')).rejects.toThrow(/not an icon draft/);
  });
});

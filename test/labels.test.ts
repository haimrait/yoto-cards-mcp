import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';

import { encodePng } from '../src/icons/png.js';
import { labelLayout, labelsPdf, renderLabel } from '../src/labels/labels.js';
import { buildServer } from '../src/mcp/server.js';
import { makeTestApp } from './fakes.js';

function png(w: number, h: number, rgb: [number, number, number]): Uint8Array {
  const pixels = new Uint8Array(w * h * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([...rgb, 255], i);
  return encodePng({ width: w, height: h, pixels });
}

const art = { bytes: png(64, 101, [255, 200, 40]), mimeType: 'image/png', name: 'Test' };
const MM = 72 / 25.4;

describe('label layout', () => {
  it('fits 9 card-sized labels on A4 with room to cut between them', () => {
    for (const size of ['sticker', 'exact'] as const) {
      const l = labelLayout(size);
      expect(l.perPage).toBe(9);
      for (const s of l.slots) {
        expect(s.x).toBeGreaterThanOrEqual(5);
        expect(s.x + l.width).toBeLessThanOrEqual(205);
        expect(s.y).toBeGreaterThanOrEqual(5);
        expect(s.y + l.height).toBeLessThanOrEqual(285); // clear of the printing note
      }
      expect(l.slots[1]!.x - (l.slots[0]!.x + l.width)).toBeCloseTo(6);
    }
    expect(labelLayout('sticker')).toMatchObject({ width: 52, height: 83.6 });
    expect(labelLayout('exact')).toMatchObject({ width: 54, height: 85.6 });
  });

  it('renders each label at 300 dpi with transparent rounded corners', () => {
    const label = Buffer.from(renderLabel(art, labelLayout('sticker')));
    expect(label.readUInt32BE(16)).toBe(614); // 52 mm
    expect(label.readUInt32BE(20)).toBe(987); // 83.6 mm
  });

  it('builds a multi-page A4 PDF at exact physical size', async () => {
    const { pdf, pages } = await labelsPdf(Array(10).fill(art), 'sticker');
    expect(pages).toBe(2);
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBe(2);
    const { width, height } = doc.getPage(0).getSize();
    expect(width).toBeCloseTo(210 * MM, 1);
    expect(height).toBeCloseTo(297 * MM, 1);
    expect(doc.getTitle()).toBe('Yoto card labels');
  });
});

describe('make_labels', () => {
  it('prints covers from cards, designs and images, with copies', async () => {
    const coverServer = createServer((_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from(png(64, 101, [40, 120, 220]))));
    await new Promise<void>(r => coverServer.listen(0, '127.0.0.1', r));
    try {
      const { app, fake, dataDir } = await makeTestApp({ allowPrivateNetwork: true });
      const withCover = fake.addCard('Has cover', ['a']);
      fake.cards.get(withCover)!.metadata.cover = { imageL: `http://127.0.0.1:${(coverServer.address() as AddressInfo).port}/cover.png` };
      const noCover = fake.addCard('No cover', ['a']);
      const image = join(dataDir, 'art.png');
      await writeFile(image, png(64, 101, [200, 60, 60]));
      const draft = await app.coverDrafts.save(png(64, 101, [60, 200, 60]), 'poster', 'Drafted');

      const client = new Client({ name: 't', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await buildServer(app).connect(b);
      await client.connect(a);

      const out = join(dataDir, 'labels.pdf');
      const result = await client.callTool({
        name: 'make_labels',
        arguments: { labels: [{ card_id: withCover, copies: 2 }, { cover: `cover:${draft.draftId}` }, { image_path: image }], output_path: out },
      });
      const content = result.content as { type: string; text?: string }[];
      expect(content[0]!.type).toBe('image');
      expect(content[1]!.text).toMatch(/Saved 4 label\(s\) on 1 A4 page.*5 more label\(s\) would fit/s);
      expect(existsSync(out)).toBe(true);
      expect((await PDFDocument.load(await readFile(out))).getPageCount()).toBe(1);

      const again = await client.callTool({ name: 'make_labels', arguments: { labels: [{ image_path: image }], output_path: out } });
      expect((again.content as { text: string }[])[0]!.text).toMatch(/already exists/);

      const missing = await client.callTool({ name: 'make_labels', arguments: { labels: [{ card_id: noCover }], output_path: join(dataDir, 'x.pdf') } });
      expect(missing.isError).toBe(true);
      expect((missing.content as { text: string }[])[0]!.text).toMatch(/has no cover yet[\s\S]*design_cover/);
    } finally {
      coverServer.close();
    }
  });
});

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { COVER_PICKER_URI, UI_EXTENSION, UI_MIME_TYPE } from '../src/mcp/apps.js';
import { buildServer } from '../src/mcp/server.js';
import { makeTestApp } from './fakes.js';

async function connect(apps: boolean) {
  const { app, fake } = await makeTestApp();
  const client = new Client({ name: 't', version: '1' }, apps ? { capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME_TYPE] } } } } : {});
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(app).connect(b);
  await client.connect(a);
  return { client, fake };
}

describe('cover picker app', () => {
  it('is linked to design_cover and served as a self-contained view', async () => {
    const { client } = await connect(true);
    const tool = (await client.listTools()).tools.find(t => t.name === 'design_cover')!;
    expect(tool._meta).toMatchObject({ ui: { resourceUri: COVER_PICKER_URI }, 'ui/resourceUri': COVER_PICKER_URI });

    const [content] = (await client.readResource({ uri: COVER_PICKER_URI })).contents as { mimeType: string; text: string }[];
    expect(content!.mimeType).toBe(UI_MIME_TYPE);
    expect(content!.text).toContain("request('ui/initialize'");
    // The host's strictest policy applies, so the view must not need the network.
    expect(content!.text).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    expect(content!.text).not.toMatch(/innerHTML|eval\(|<script src|<img/);
    expect(content!.text).toContain('createImageBitmap');
  });

  it('gives clients that show apps the card facts and the preview layout', async () => {
    const { client, fake } = await connect(true);
    const cardId = fake.addCard('Dinosaurs', ['One']);
    fake.cards.get(cardId)!.metadata = { cover: { imageL: 'https://img.fake/old.png' } };
    const result = await client.callTool({ name: 'design_cover', arguments: { title: 'דינוזאורים', hero_emoji: '🦖', card_id: cardId } });
    const info = result.structuredContent as { cardId: string; cardTitle: string; hasCover: boolean; preview: { width: number; height: number; gap: number }; options: { cover: string }[] };
    expect(info).toMatchObject({ cardId, cardTitle: 'Dinosaurs', hasCover: true });
    expect(info.options).toHaveLength(3);
    // The view cuts the covers out of the preview image, so the layout must describe it exactly.
    const picture = (result.content as { type: string; data: string }[]).find(c => c.type === 'image')!;
    const png = Buffer.from(picture.data, 'base64');
    expect(png.readUInt32BE(16)).toBe(3 * info.preview.width + 4 * info.preview.gap);
    expect(png.readUInt32BE(20)).toBeGreaterThanOrEqual(info.preview.height + 2 * info.preview.gap);
    expect(JSON.stringify(info)).not.toContain('base64');

    const plain = await (await connect(false)).client.callTool({ name: 'design_cover', arguments: { title: 'Dinosaurs', hero_emoji: '🦖' } });
    expect(plain.structuredContent).toBeUndefined();
    expect((plain.content as { type: string }[]).map(c => c.type)).toEqual(['image', 'text']);
  });
});

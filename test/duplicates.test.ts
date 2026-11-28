import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { buildServer } from '../src/mcp/server.js';
import { makeTestApp, writeMp3 } from './fakes.js';

async function connect() {
  const { app, fake, dataDir } = await makeTestApp();
  const client = new Client({ name: 't', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(app).connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: { wait_seconds: 10, ...args } });
    return (r.content as { text: string }[]).map(c => c.text).join('\n');
  };
  const titles = (cardId: string) => fake.cards.get(cardId)!.content.chapters.map((c: { title: string }) => c.title);
  return { app, fake, dataDir, call, titles };
}

describe('audio already on the card', () => {
  it('is skipped and reported instead of added twice, with no card write', async () => {
    const { app, fake, dataDir, call, titles } = await connect();
    const cardId = fake.addCard('Songs', []);
    const song = await writeMp3(dataDir, 'Lullaby.mp3');
    await call('add_tracks', { card_id: cardId, tracks: [{ path: song }] });
    const backups = (await app.store.list(`accounts/default/backups/${cardId}`)).length;

    const again = await call('add_tracks', { card_id: cardId, tracks: [{ path: song, title: 'Lullaby again' }] });
    expect(again).toMatch(/^Done/);
    expect(again).toMatch(/1 not added because the same audio is already on the card/);
    expect(again).toMatch(/already on the card as track 1/);
    expect(again).toMatch(/"status": "duplicate"/);
    expect(titles(cardId)).toEqual(['Lullaby']);
    expect((await app.store.list(`accounts/default/backups/${cardId}`)).length).toBe(backups);
  });

  it('adds only the new tracks when some are duplicates, and allows a copy on request', async () => {
    const { fake, dataDir, call, titles } = await connect();
    const cardId = fake.addCard('Songs', []);
    const one = await writeMp3(dataDir, 'One.mp3');
    const two = await writeMp3(dataDir, 'Two.mp3', 5000);
    await call('add_tracks', { card_id: cardId, tracks: [{ path: one }] });

    expect(await call('add_tracks', { card_id: cardId, tracks: [{ path: one }, { path: two }] })).toMatch(/1 not added/);
    expect(titles(cardId)).toEqual(['One', 'Two']);

    await call('add_tracks', { card_id: cardId, tracks: [{ path: one, title: 'One (again)' }], allow_duplicates: true });
    expect(titles(cardId)).toEqual(['One', 'Two', 'One (again)']);
  });

  it('catches the same audio twice in one request', async () => {
    const { fake, dataDir, call } = await connect();
    const song = await writeMp3(dataDir, 'Same.mp3');
    const text = await call('create_card', { title: 'Twice', tracks: [{ path: song }, { path: song, title: 'Copy' }] });
    expect(text).toMatch(/the same audio is item 1 of this request/);
    const card = [...fake.cards.values()].find(c => c.title === 'Twice')!;
    expect(card.content.chapters).toHaveLength(1);
  });
});

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';

import { buildServer, loadSkillCatalog } from '../src/mcp/server.js';
import { makeTestApp, writeMp3 } from './fakes.js';

type Elicit = 'none' | 'accept' | 'decline';

async function legacyClient(app: Awaited<ReturnType<typeof makeTestApp>>['app'], elicit: Elicit = 'none') {
  const skills = await loadSkillCatalog();
  const server = buildServer(app, skills);
  const client = new Client({ name: 'test', version: '1' }, elicit === 'none' ? {} : { capabilities: { elicitation: { form: {} } } });
  if (elicit !== 'none') {
    client.setRequestHandler('elicitation/create', async () =>
      elicit === 'accept' ? { action: 'accept', content: { confirm: true } } : { action: 'decline' },
    );
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

async function modernClient(app: Awaited<ReturnType<typeof makeTestApp>>['app'], elicit: Elicit = 'none') {
  const skills = await loadSkillCatalog();
  const handler = createMcpHandler(() => buildServer(app, skills));
  const transport = new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), { fetch: (url, init) => handler.fetch(new Request(url, init)) });
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: 'auto' }, ...(elicit === 'none' ? {} : { capabilities: { elicitation: { form: {} } } }) },
  );
  if (elicit !== 'none') {
    client.setRequestHandler('elicitation/create', async () =>
      elicit === 'accept' ? { action: 'accept', content: { confirm: true } } : { action: 'decline' },
    );
  }
  await client.connect(transport);
  return client;
}

const text = (result: { content?: unknown }) =>
  ((result.content as { type: string; text?: string }[] | undefined) ?? []).map(c => c.text ?? '').join('\n');

const json = (result: { content?: unknown }) => {
  const t = text(result);
  return JSON.parse(t.slice(t.indexOf('\n\n') + 2));
};

describe('MCP server', () => {
  it('lists the tools with safety annotations', async () => {
    const { app } = await makeTestApp();
    const client = await legacyClient(app);
    const { tools } = await client.listTools();
    const names = tools.map(t => t.name).sort();
    expect(names).toEqual(
      [
        'account_status', 'add_tracks', 'cancel_job', 'create_card', 'delete_card', 'finish_sign_in', 'get_card', 'get_job', 'list_backups',
        'list_cards', 'list_jobs', 'move_track', 'remove_tracks', 'rename_track', 'reorder_tracks', 'restore_card', 'search_icons',
        'set_cover', 'set_track_icons', 'sign_in', 'sign_out', 'update_card_details',
      ].sort(),
    );
    expect(tools.find(t => t.name === 'delete_card')?.annotations?.destructiveHint).toBe(true);
    expect(tools.find(t => t.name === 'list_cards')?.annotations?.readOnlyHint).toBe(true);
  });

  it('reports a missing client ID with setup steps', async () => {
    const { app } = await makeTestApp({ clientId: undefined }, false);
    const client = await legacyClient(app);
    const result = await client.callTool({ name: 'account_status', arguments: {} });
    expect(text(result)).toMatch(/YOTO_CLIENT_ID is not configured/);
  });

  it('warns when Yoto granted only family-library permissions', async () => {
    const { app, store } = await makeTestApp();
    await store.set('accounts/default/tokens', {
      accessToken: 'a',
      refreshToken: 'r',
      expiresAt: Date.now() + 3_600_000,
      obtainedAt: Date.now(),
      scope: 'family:library:view family:library:manage',
    });
    const client = await legacyClient(app);
    const result = await client.callTool({ name: 'account_status', arguments: {} });
    expect(text(result)).toMatch(/did not grant: user:content:view[\s\S]*dashboard\.yoto\.dev/);
  });

  it('turns API failures into readable tool errors', async () => {
    const { app } = await makeTestApp({}, false);
    const client = await legacyClient(app);
    const result = await client.callTool({ name: 'list_cards', arguments: {} });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/not_signed_in[\s\S]*sign_in/);
  });

  it('adds local files as tracks in one write and keeps unknown fields', async () => {
    const { app, fake, dataDir } = await makeTestApp();
    const cardId = fake.addCard('Bedtime', ['One']);
    const a = await writeMp3(dataDir, 'Two.mp3', 5000);
    const b = await writeMp3(dataDir, 'Three.mp3', 6000);
    const client = await legacyClient(app);
    const result = await client.callTool({
      name: 'add_tracks',
      arguments: { card_id: cardId, tracks: [{ path: a }, { path: b, title: 'שלוש' }], wait_seconds: 20 },
    });
    expect(text(result)).toMatch(/^Done/);
    const card = fake.cards.get(cardId)!;
    expect(card.content.chapters.map((c: { title: string }) => c.title)).toEqual(['One', 'Two', 'שלוש']);
    expect(card.content.chapters[0].customField).toBe('keep-me');
    expect(card.content.chapters[2].tracks[0]).toMatchObject({ type: 'audio', key: '01', overlayLabel: '3', duration: 120, channels: 'stereo' });
    expect(card.userId).toBeUndefined();
    expect(fake.requests.filter(r => r.method === 'POST' && r.url.endsWith('/content'))).toHaveLength(1);
  });

  it('reports failed tracks and still adds the rest', async () => {
    const { app, fake, dataDir } = await makeTestApp();
    const cardId = fake.addCard('Mixed', []);
    const good = await writeMp3(dataDir, 'good.mp3');
    const client = await legacyClient(app);
    const result = await client.callTool({
      name: 'add_tracks',
      arguments: { card_id: cardId, tracks: [{ path: good }, { path: '/definitely/missing.mp3' }], wait_seconds: 20 },
    });
    expect(text(result)).toMatch(/some tracks failed/);
    expect(json(result).items[1]).toMatchObject({ status: 'failed' });
    expect(fake.cards.get(cardId)!.content.chapters).toHaveLength(1);
  });

  it('creates a card with tracks, then icons from search', async () => {
    const { app, fake, dataDir } = await makeTestApp();
    const song = await writeMp3(dataDir, 'Dino Song.mp3');
    const client = await modernClient(app);
    const created = await client.callTool({ name: 'create_card', arguments: { title: 'Dinosaurs', category: 'music', tracks: [{ path: song }], wait_seconds: 20 } });
    const cardId = json(created).result.cardId as string;
    expect(fake.cards.get(cardId)).toMatchObject({ title: 'Dinosaurs', metadata: { category: 'music' } });

    const found = await client.callTool({ name: 'search_icons', arguments: { query: 'dinosaurs' } });
    const icon = json(found)[0].icon as string;
    expect(icon).toMatch(/^yoto:#a+$/);
    await client.callTool({ name: 'set_track_icons', arguments: { card_id: cardId, icons: [{ track: 1, icon }] } });
    expect(fake.cards.get(cardId)!.content.chapters[0].display.icon16x16).toBe(icon);

    // An uploaded image goes up as raw bytes (Yoto refuses multipart).
    const png = join(dataDir, 'icon.png');
    await writeFile(png, Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(80).fill(0)]));
    const uploaded = await client.callTool({ name: 'set_track_icons', arguments: { card_id: cardId, icons: [{ track: 1, image_path: png }] } });
    expect(uploaded.isError).toBeFalsy();
    expect(fake.cards.get(cardId)!.content.chapters[0].display.icon16x16).toBe('yoto:#uploadediconuploadediconuploadediconuploade');
  });

  it('asks for confirmation in chat when the client cannot show a form', async () => {
    const { app, fake } = await makeTestApp();
    const cardId = fake.addCard('To delete', ['a']);
    const client = await legacyClient(app);
    const first = await client.callTool({ name: 'delete_card', arguments: { card_id: cardId } });
    expect(text(first)).toMatch(/Confirmation needed/);
    expect(fake.cards.has(cardId)).toBe(true);
    const second = await client.callTool({ name: 'delete_card', arguments: { card_id: cardId, confirm: true } });
    expect(text(second)).toMatch(/Deleted/);
    expect(fake.cards.has(cardId)).toBe(false);
  });

  for (const era of ['legacy', 'modern'] as const) {
    it(`uses a confirmation form when the client supports one (${era})`, async () => {
      const { app, fake } = await makeTestApp();
      const make = era === 'legacy' ? legacyClient : modernClient;
      const keep = fake.addCard('Keep', ['a', 'b']);
      const declining = await make(app, 'decline');
      // confirm: true from the agent is ignored when the parent can answer the form.
      const declined = await declining.callTool({ name: 'remove_tracks', arguments: { card_id: keep, tracks: [1], confirm: true } });
      expect(text(declined)).toMatch(/did not confirm/);
      expect(fake.cards.get(keep)!.content.chapters).toHaveLength(2);

      const accepting = await make(app, 'accept');
      const accepted = await accepting.callTool({ name: 'remove_tracks', arguments: { card_id: keep, tracks: [1] } });
      expect(text(accepted)).toMatch(/Removed 1 track/);
      expect(fake.cards.get(keep)!.content.chapters).toHaveLength(1);
    });
  }

  it('backs up before changes and restores, even a deleted card', async () => {
    const { app, fake } = await makeTestApp();
    const cardId = fake.addCard('Undo me', ['a', 'b', 'c']);
    const client = await legacyClient(app);
    await client.callTool({ name: 'reorder_tracks', arguments: { card_id: cardId, order: [3, 2, 1] } });
    const backups = json(await client.callTool({ name: 'list_backups', arguments: { card_id: cardId } }));
    expect(backups[0]).toMatchObject({ reason: 'before reordering tracks', tracks: 3 });
    await client.callTool({ name: 'restore_card', arguments: { card_id: cardId, backup_id: backups[0].backupId, confirm: true } });
    expect(fake.cards.get(cardId)!.content.chapters.map((c: { title: string }) => c.title)).toEqual(['a', 'b', 'c']);

    await client.callTool({ name: 'delete_card', arguments: { card_id: cardId, confirm: true } });
    const all = json(await client.callTool({ name: 'list_backups', arguments: { card_id: cardId } }));
    const restored = await client.callTool({ name: 'restore_card', arguments: { card_id: cardId, backup_id: all[0].backupId, confirm: true } });
    expect(text(restored)).toMatch(/recreated as a new card/);
    const newId = json(restored).cardId as string;
    expect(newId).not.toBe(cardId);
    expect(fake.cards.get(newId)!.title).toBe('Undo me');
  });

  it('refuses changes that break card limits before writing', async () => {
    const { app, fake, dataDir } = await makeTestApp();
    const cardId = fake.addCard('Full', Array.from({ length: 100 }, (_, i) => `t${i}`));
    const song = await writeMp3(dataDir, 'extra.mp3');
    const client = await legacyClient(app);
    const result = await client.callTool({ name: 'add_tracks', arguments: { card_id: cardId, tracks: [{ path: song }] } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/room for 0 more tracks/);
  });

  it('serves the yoto-cards skill over MCP', async () => {
    const { app } = await makeTestApp();
    const client = await modernClient(app);
    const skills = new SkillsClient(client);
    const { skills: entries } = await skills.list();
    const entry = entries.find(e => e.frontmatter.name === 'yoto-cards');
    expect(entry).toBeDefined();
    const manifest = await skills.read(entry!);
    expect(manifest.body).toMatch(/Ground rules/);
    const ref = await skills.read(entry!, 'references/making-a-card.md');
    expect(ref.text).toMatch(/Follow the job to the end/);
  });
});

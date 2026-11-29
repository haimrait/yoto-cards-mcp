import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { type App, createApp } from '../src/app.js';
import { COVER_PICKER_URI, UI_EXTENSION, UI_MIME_TYPE } from '../src/mcp/apps.js';
import { buildServer } from '../src/mcp/server.js';
import { FileStore } from '../src/storage/store.js';
import { makeTestApp, writeMp3 } from './fakes.js';

async function connectTo(app: App, apps: boolean) {
  const client = new Client({ name: 't', version: '1' }, apps ? { capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME_TYPE] } } } } : {});
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(app).connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { type: string; text?: string }[]).map(c => c.text ?? '').join('\n');
    return { text, data: result.structuredContent as Record<string, any> | undefined, isError: result.isError };
  };
  return { client, call };
}

async function connect(apps: boolean, overrides: Parameters<typeof makeTestApp>[0] = {}) {
  const { app, fake, dataDir, opened } = await makeTestApp(overrides);
  return { ...(await connectTo(app, apps)), fake, app, dataDir, opened };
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
    expect(info.options).toHaveLength(4);
    // The view cuts the covers out of the preview image, so the layout must describe it exactly.
    const picture = (result.content as { type: string; data: string }[]).find(c => c.type === 'image')!;
    const png = Buffer.from(picture.data, 'base64');
    expect(png.readUInt32BE(16)).toBe(4 * info.preview.width + 5 * info.preview.gap);
    expect(png.readUInt32BE(20)).toBeGreaterThanOrEqual(info.preview.height + 2 * info.preview.gap);
    expect(JSON.stringify(info)).not.toContain('base64');

    const plain = await (await connect(false)).client.callTool({ name: 'design_cover', arguments: { title: 'Dinosaurs', hero_emoji: '🦖' } });
    expect(plain.structuredContent).toBeUndefined();
    expect((plain.content as { type: string }[]).map(c => c.type)).toEqual(['image', 'text']);
  });
});

const titlesOf = (fake: { cards: Map<string, any> }, id: string) => fake.cards.get(id)!.content.chapters.map((c: { title: string }) => c.title);

describe('every view', () => {
  it('is self-contained: shared code placed inside, no network, no markup from data', async () => {
    const { client } = await connect(true);
    const views = (await client.listResources()).resources.filter(r => r.uri.startsWith('ui://'));
    expect(views.map(v => v.uri).sort()).toEqual(
      ['card', 'cover-picker', 'episodes', 'history', 'icons', 'sign-in', 'upload'].map(n => `ui://yoto-cards/${n}.html`),
    );
    for (const { uri } of views) {
      const [content] = (await client.readResource({ uri })).contents as { mimeType: string; text: string }[];
      expect(content!.mimeType).toBe(UI_MIME_TYPE);
      expect(content!.text).toContain("request('ui/initialize'");
      expect(content!.text).not.toContain('/*shared.');
      expect(content!.text).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
      expect(content!.text).not.toMatch(/innerHTML|insertAdjacentHTML|eval\(|<script src/);
    }
  });

  it('keeps the screen-only tools out of the model\'s reach', async () => {
    const tools = (await (await connect(true)).client.listTools()).tools;
    for (const name of ['approve_plan', 'upload_episodes', 'screen_state', 'open_sign_in']) {
      expect(tools.find(t => t.name === name)!._meta).toMatchObject({ ui: { visibility: ['app'] } });
    }
  });
});

describe('approving an upload on screen', () => {
  it('uploads nothing until the parent taps, and a tap works once', async () => {
    const { call, fake, dataDir } = await connect(true);
    const cardId = fake.addCard('Songs', ['a']);
    const song = await writeMp3(dataDir, 'Lullaby.mp3');
    const waiting = await call('add_tracks', { card_id: cardId, tracks: [{ path: song }], confirm: true });
    expect(waiting.text).toMatch(/Waiting for the parent/);
    expect(waiting.text).toMatch(/check with list_jobs or get_card/);
    expect(waiting.data).toMatchObject({ view: 'plan', heading: 'Add 1 track to “Songs”?', tracks: [{ title: 'Lullaby.mp3', from: 'this computer' }] });
    expect(waiting.text).not.toContain(waiting.data!.token);
    expect(titlesOf(fake, cardId)).toEqual(['a']);
    expect(fake.requests.some(r => r.url.includes('uploadUrl'))).toBe(false);

    const wrong = await call('approve_plan', { plan_id: waiting.data!.planId, token: 'x'.repeat(36), approve: true });
    expect(wrong.isError).toBe(true);
    const approved = await call('approve_plan', { plan_id: waiting.data!.planId, token: waiting.data!.token, approve: true });
    expect(approved.data!.job.jobId).toBeTruthy();
    await call('get_job', { job_id: approved.data!.job.jobId, wait_seconds: 10 });
    expect(titlesOf(fake, cardId)).toEqual(['a', 'Lullaby']);

    const again = await call('approve_plan', { plan_id: waiting.data!.planId, token: waiting.data!.token, approve: true });
    expect(again.text).toMatch(/already been used/);
  });

  it('tells a screen that is drawn again what happened, without showing the button', async () => {
    const { call, fake, dataDir } = await connect(true);
    const cardId = fake.addCard('Songs', []);
    const ask = async (name: string) => (await call('add_tracks', { card_id: cardId, tracks: [{ path: await writeMp3(dataDir, name) }] })).data!;
    const state = async (id: string, token: string) => (await call('screen_state', { kind: 'upload', id, token })).data!;

    const first = await ask('A.mp3');
    expect(await state(first.planId, first.token)).toEqual({ state: 'waiting' });
    expect(await state(first.planId, 'x'.repeat(36))).toEqual({ state: 'expired' });
    const approved = await call('approve_plan', { plan_id: first.planId, token: first.token, approve: true });
    await call('get_job', { job_id: approved.data!.job.jobId, wait_seconds: 10 });
    expect(await state(first.planId, first.token)).toMatchObject({ state: 'used', job: { status: 'completed', jobId: approved.data!.job.jobId } });

    const second = await ask('B.mp3');
    await call('approve_plan', { plan_id: second.planId, token: second.token, approve: false });
    expect(await state(second.planId, second.token)).toEqual({ state: 'declined' });
  });

  it('tells apps with an approval screen not to ask twice, and says nothing to others', async () => {
    const screens = await connect(true);
    screens.fake.addCard('Songs', []);
    expect((await screens.call('list_cards', {})).text).toMatch(/without asking in chat first/);
    const plain = await connect(false);
    plain.fake.addCard('Songs', []);
    expect((await plain.call('list_cards', {})).text).not.toMatch(/approval screen/);
  });

  it('does nothing on "Not now", and leaves apps without screens as before', async () => {
    const screens = await connect(true);
    const cardId = screens.fake.addCard('Songs', []);
    const song = await writeMp3(screens.dataDir, 'One.mp3');
    const waiting = await screens.call('create_card', { title: 'New', tracks: [{ path: song }] });
    expect(waiting.data).toMatchObject({ view: 'plan', heading: 'Create “New”?' });
    await screens.call('approve_plan', { plan_id: waiting.data!.planId, token: waiting.data!.token, approve: false });
    expect([...screens.fake.cards.values()].map(c => c.title)).toEqual(['Songs']);
    expect(titlesOf(screens.fake, cardId)).toEqual([]);

    const plain = await connect(false);
    const id = plain.fake.addCard('Songs', []);
    const direct = await plain.call('add_tracks', { card_id: id, tracks: [{ path: await writeMp3(plain.dataDir, 'Two.mp3') }], wait_seconds: 10 });
    expect(direct.text).toMatch(/^Done/);
    expect(direct.data).toBeUndefined();
  });
});

describe('screens for cards, history, icons and sign-in', () => {
  it('give the card editor and history their data', async () => {
    const { call, fake } = await connect(true);
    const cardId = fake.addCard('Songs', ['a', 'b']);
    expect((await call('edit_card', { card_id: cardId })).data!.card.tracks.map((t: { title: string }) => t.title)).toEqual(['a', 'b']);
    await call('move_track', { card_id: cardId, from: 2, to: 1 });
    const history = await call('list_backups', { card_id: cardId });
    expect(history.data).toMatchObject({ view: 'history', cardId, backups: [{ tracks: 2 }] });
  });

  it('turns emoji into tappable icons for one track', async () => {
    const { call, fake } = await connect(true);
    const cardId = fake.addCard('Dinos', ['Rex']);
    const { data } = await call('choose_icon', { card_id: cardId, track: 1, emoji: ['🦖', '🦕'] });
    expect(data).toMatchObject({ view: 'icons', track: 1, trackTitle: 'Rex' });
    expect(data!.options).toHaveLength(2);
    expect(data!.options[0].rows).toHaveLength(16);
    expect(data!.options[0].icon).toMatch(/^draft:/);
    expect((await call('choose_icon', { card_id: cardId, track: 2, emoji: ['🦖'] })).isError).toBe(true);
  });

  it('puts the sign-in link on the screen instead of in the conversation', async () => {
    const { call, app } = await connect(true);
    await app.tokens.signOut();
    const shown = await call('sign_in', {});
    expect(shown.data).toMatchObject({ view: 'sign-in' });
    expect(shown.data!.url).toContain('https://login.fake/authorize');
    expect(shown.text).not.toContain('https://login.fake');
    app.signIn.close();
  });
});

describe('the sign-in button', () => {
  it('opens only the Yoto sign-in page, in the computer\'s browser', async () => {
    const { call, opened } = await connect(true);
    const page = 'https://login.fake/authorize?client_id=x&state=y';
    for (const url of ['https://evil.example/authorize', 'https://login.fake/other', 'file:///etc/hosts', 'not a link']) {
      expect((await call('open_sign_in', { url })).isError).toBe(true);
    }
    expect(opened).toEqual([]);
    expect((await call('open_sign_in', { url: page })).isError).toBeFalsy();
    expect(opened).toEqual([page]);
  });
});

describe('a host running more than one copy of the server', () => {
  it('accepts the tap in another copy than the one that showed the screen', async () => {
    const { config, fake, dataDir } = await makeTestApp();
    await new FileStore(dataDir).set('accounts/default/tokens', { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000, obtainedAt: Date.now() });
    const copy = () => connectTo(createApp(config, { store: new FileStore(dataDir), fetch: fake.fetch as typeof fetch }), true);
    const chat = await copy();
    const screen = await copy();
    const cardId = fake.addCard('Songs', []);
    const waiting = await chat.call('add_tracks', { card_id: cardId, tracks: [{ path: await writeMp3(dataDir, 'Across.mp3') }] });
    const tap = { plan_id: waiting.data!.planId, token: waiting.data!.token, approve: true };

    const approved = await screen.call('approve_plan', tap);
    expect(approved.isError).toBeFalsy();
    const followed = await chat.call('get_job', { job_id: approved.data!.job.jobId, wait_seconds: 10 });
    expect(followed.data!.job.status).toBe('completed');
    expect(titlesOf(fake, cardId)).toEqual(['Across']);
    expect((await chat.call('approve_plan', tap)).text).toMatch(/already been used/);
  });
});

describe('episode picker', () => {
  it('uploads only the episodes that were on the screen, once', async () => {
    const http = createServer((req, res) => {
      const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
      if (req.url === '/feed.xml') {
        const item = (n: number, extra = '') => `<item><title>Episode ${n}</title><pubDate>Mon, ${10 + n} Nov 2026 07:00:00 GMT</pubDate><enclosure url="${base}/e${n}.mp3" type="audio/mpeg"/>${extra}</item>`;
        return void res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(
          `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Owls</title>${item(1)}${item(2, '<itunes:duration>2:00:00</itunes:duration>')}${item(3)}</channel></rss>`,
        );
      }
      const body = new Uint8Array(4096);
      body.set([0x49, 0x44, 0x33]);
      body.set(new TextEncoder().encode(req.url), 100);
      res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(body);
    });
    await new Promise<void>(r => http.listen(0, '127.0.0.1', r));
    try {
      const { call, fake } = await connect(true, { allowPrivateNetwork: true });
      const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/feed.xml`;
      const shown = await call('choose_episodes', { url, order: 'oldest' });
      expect(shown.text).toMatch(/check with list_jobs or get_card/);
      expect(shown.data!.episodes.map((e: { title: string; unusable?: string }) => [e.title, e.unusable])).toEqual([
        ['Episode 1', undefined],
        ['Episode 2', 'longer than 60 minutes'],
        ['Episode 3', undefined],
      ]);
      const grant = { list_id: shown.data!.listId, token: shown.data!.token };
      expect((await call('upload_episodes', { ...grant, episodes: [2], title: 'Owls' })).isError).toBe(true);
      const started = await call('upload_episodes', { ...grant, episodes: [3, 1], title: 'Owls' });
      await call('get_job', { job_id: started.data!.job.jobId, wait_seconds: 10 });
      const card = [...fake.cards.values()].find(c => c.title === 'Owls')!;
      expect(card.content.chapters.map((c: { title: string }) => c.title)).toEqual(['Episode 3', 'Episode 1']);
      expect((await call('upload_episodes', { ...grant, episodes: [1], title: 'Again' })).isError).toBe(true);
      const after = await call('screen_state', { kind: 'episodes', id: grant.list_id, token: grant.token });
      expect(after.data).toMatchObject({ state: 'used', job: { status: 'completed' } });
    } finally {
      http.close();
    }
  });
});

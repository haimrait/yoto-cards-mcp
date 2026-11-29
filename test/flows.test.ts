import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';

import { artworkPalette, COVER_HEIGHT, COVER_STYLES, COVER_WIDTH, fitText, renderCovers } from '../src/covers/design.js';
import { encodePng } from '../src/icons/png.js';
import { buildServer } from '../src/mcp/server.js';
import { fakeEmojiSource, makeTestApp, writeMp3 } from './fakes.js';

type App = Awaited<ReturnType<typeof makeTestApp>>['app'];
type ElicitRequest = { params: { mode?: string; message: string; url?: string; requestedSchema?: unknown } };
type ElicitHandler = (request: ElicitRequest) => Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }>;

async function connect(app: App, era: 'legacy' | 'modern', modes: { form?: boolean; url?: boolean }, onElicit?: ElicitHandler) {
  const elicitation = { ...(modes.form ? { form: {} } : {}), ...(modes.url ? { url: {} } : {}) };
  const capabilities = Object.keys(elicitation).length ? { elicitation } : {};
  const client = new Client({ name: 'test', version: '1' }, { capabilities, ...(era === 'modern' ? { versionNegotiation: { mode: 'auto' as const } } : {}) });
  if (onElicit) client.setRequestHandler('elicitation/create', onElicit as never);
  if (era === 'legacy') {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer(app).connect(b);
    await client.connect(a);
  } else {
    const handler = createMcpHandler(() => buildServer(app));
    await client.connect(new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), { fetch: (url, init) => handler.fetch(new Request(url, init)) }));
  }
  return client;
}

const text = (result: { content?: unknown }) =>
  ((result.content as { type: string; text?: string }[] | undefined) ?? []).map(c => c.text ?? '').join('\n');
const json = (result: { content?: unknown }) => {
  const t = text(result);
  return JSON.parse(t.slice(t.indexOf('\n\n') + 2));
};

function solidPng(rgb: [number, number, number]): Uint8Array {
  const pixels = new Uint8Array(32 * 32 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([...rgb, 255], i);
  return encodePng({ width: 32, height: 32, pixels });
}

describe('cover design', () => {
  it('fits long titles onto a few lines and shrinks them when needed', () => {
    expect(fitText('Dinosaur Bedtime Stories', 548, 70).lines.length).toBeGreaterThan(1);
    const long = fitText('A very long title that keeps on going and going for many many words indeed', 500, 70, 3);
    expect(long.lines.length).toBeLessThanOrEqual(3);
    expect(long.size).toBeLessThan(70);
  });

  it('takes its colours from the artwork', () => {
    const palette = artworkPalette({ bytes: solidPng([30, 120, 200]), mimeType: 'image/png' })!;
    expect(palette.accent.map(Math.round)).toEqual([30, 120, 200]);
  });

  it('renders four portrait covers, with Hebrew titles and without artwork', async () => {
    const covers = await renderCovers({ title: 'סיפורים לפני השינה', subtitle: 'Season 1', heroEmoji: '🦖', decorations: ['🌙', '⭐'] }, COVER_STYLES, fakeEmojiSource);
    expect(covers.map(c => c.style)).toEqual(['poster', 'framed', 'playful', 'arch']);
    for (const c of covers) {
      expect(Buffer.from(c.png.subarray(1, 4)).toString()).toBe('PNG');
      expect(Buffer.from(c.png).readUInt32BE(16)).toBe(COVER_WIDTH);
      expect(Buffer.from(c.png).readUInt32BE(20)).toBe(COVER_HEIGHT);
    }
  });

  it('designs options over MCP, then sets the chosen one as the cover', async () => {
    const { app, fake, dataDir } = await makeTestApp();
    const cardId = fake.addCard('Covers', ['a']);
    const { writeFile } = await import('node:fs/promises');
    const art = `${dataDir}/art.png`;
    await writeFile(art, solidPng([250, 200, 40]));
    const client = await connect(app, 'modern', {});
    const designed = await client.callTool({ name: 'design_cover', arguments: { title: 'Covers', artwork_path: art, decorations: ['🐙'], styles: ['poster', 'playful'] } });
    expect((designed.content as { type: string }[])[0]!.type).toBe('image');
    const options = json(designed) as { option: number; style: string; cover: string }[];
    expect(options.map(o => o.style)).toEqual(['poster', 'playful']);

    const set = await client.callTool({ name: 'set_cover', arguments: { card_id: cardId, cover: options[1]!.cover } });
    expect(text(set)).toMatch(/New cover set/);
    expect(fake.cards.get(cardId)!.metadata.cover.imageL).toBe('https://media.fake/cover1.png');
    const upload = fake.requests.find(r => r.url.includes('/coverImage/user/me/upload'))!;
    expect(upload.url).toContain('coverType=default');

    // A second cover asks first (chat fallback for a client without forms).
    const again = await client.callTool({ name: 'set_cover', arguments: { card_id: cardId, cover: options[0]!.cover } });
    expect(text(again)).toMatch(/Confirmation needed/);
    expect(fake.requests.filter(r => r.url.includes('/coverImage/')).length).toBe(1);
  });
});

describe('sign-in through URL elicitation', () => {
  for (const era of ['legacy', 'modern'] as const) {
    it(`lets the client open the Yoto page and completes when the parent approves (${era})`, async () => {
      const port = era === 'legacy' ? 18791 : 18792;
      const { app } = await makeTestApp({ redirectUri: `http://127.0.0.1:${port}/callback` }, false);
      let shown: ElicitRequest['params'] | undefined;
      const client = await connect(app, era, { url: true }, async request => {
        shown = request.params;
        // Stand-in for the parent: Yoto redirects the browser back to the loopback callback.
        const state = new URL(request.params.url!).searchParams.get('state');
        await fetch(`http://127.0.0.1:${port}/callback?code=good-code&state=${state}`);
        return { action: 'accept' };
      });
      const result = await client.callTool({ name: 'sign_in', arguments: { wait_seconds: 5 } });
      expect(shown).toMatchObject({ mode: 'url' });
      expect(new URL(shown!.url!).origin).toBe('https://login.fake');
      expect(text(result)).toMatch(/Signed in to Yoto/);
      expect(text(result)).not.toContain('login.fake'); // the link stays out of the conversation
      app.signIn.close();
    });
  }

  it('reports when the parent declines to open the page', async () => {
    const { app } = await makeTestApp({ redirectUri: 'http://127.0.0.1:18793/callback' }, false);
    const client = await connect(app, 'modern', { url: true }, async () => ({ action: 'decline' }));
    const result = await client.callTool({ name: 'sign_in', arguments: {} });
    expect(text(result)).toMatch(/did not open the Yoto sign-in/);
    expect(await app.tokens.status()).toMatchObject({ signedIn: false });
    app.signIn.close();
  });
});

describe('plan approval before uploads', () => {
  it('shows the plan in a form and uploads only after the parent agrees', async () => {
    const { app, fake, dataDir } = await makeTestApp();
    const song = await writeMp3(dataDir, 'Lullaby.mp3');
    const messages: string[] = [];
    let answer: 'accept' | 'decline' = 'decline';
    const client = await connect(app, 'modern', { form: true }, async request => {
      messages.push(request.params.message);
      return answer === 'accept' ? { action: 'accept', content: { confirm: true } } : { action: 'decline' };
    });
    const args = { title: 'Bedtime', tracks: [{ path: song, title: 'Lullaby' }, { url: 'https://cdn.example.com/a/Ocean%20Waves.mp3' }], wait_seconds: 10 };

    const declined = await client.callTool({ name: 'create_card', arguments: args });
    expect(text(declined)).toMatch(/did not confirm/);
    expect(messages[0]).toContain('Create the Yoto card "Bedtime" with 2 track(s)?');
    expect(messages[0]).toContain('1. Lullaby (this computer)');
    expect(messages[0]).toContain('2. Ocean Waves.mp3 (cdn.example.com)');
    expect(fake.requests.some(r => r.url.includes('uploadUrl'))).toBe(false);

    answer = 'accept';
    const accepted = await client.callTool({ name: 'create_card', arguments: { ...args, tracks: [args.tracks[0]] } });
    expect(text(accepted)).toMatch(/^Done/);
    expect([...fake.cards.values()].some(c => c.title === 'Bedtime')).toBe(true);
  });

  it('asks before adding tracks too, naming the card and position', async () => {
    const { app, fake, dataDir } = await makeTestApp();
    const cardId = fake.addCard('Songs', ['a', 'b']);
    const song = await writeMp3(dataDir, 'New.mp3');
    const messages: string[] = [];
    const client = await connect(app, 'legacy', { form: true }, async request => {
      messages.push(request.params.message);
      return { action: 'accept', content: { confirm: true } };
    });
    const result = await client.callTool({ name: 'add_tracks', arguments: { card_id: cardId, tracks: [{ path: song }], position: 2, wait_seconds: 10 } });
    expect(messages[0]).toMatch(/Add 1 track\(s\) to "Songs" \(before track 2\)\?/);
    expect(text(result)).toMatch(/^Done/);
    expect(fake.cards.get(cardId)!.content.chapters.map((c: { title: string }) => c.title)).toEqual(['a', 'New', 'b']);
  });
});

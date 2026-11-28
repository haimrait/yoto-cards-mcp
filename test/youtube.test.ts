import { writeFile } from 'node:fs/promises';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { buildServer } from '../src/mcp/server.js';
import { explainYtDlpError, parseYoutubeUrl, type YtDlpRunner } from '../src/media/youtube.js';
import { makeTestApp } from './fakes.js';

const VIDEO = { id: 'aqz-KE-bpKQ', title: 'Big Buck Bunny', duration: 635, channel: 'Blender', license: 'Creative Commons Attribution license (reuse allowed)', thumbnail: 'https://i.ytimg.com/vi/aqz-KE-bpKQ/maxresdefault.jpg', is_live: false };

/** Stand-in for yt-dlp: answers -J with metadata and "downloads" a small M4A file to the -o path. */
function fakeYtDlp(behaviour: 'ok' | 'skip' | 'age' = 'ok') {
  const calls: string[][] = [];
  const run: YtDlpRunner = async args => {
    calls.push(args);
    if (behaviour === 'age') throw Object.assign(new Error('failed'), { stderr: 'ERROR: [youtube] aqz-KE-bpKQ: Sign in to confirm your age. This video may be inappropriate for some users.' });
    if (args.includes('-J')) {
      if (args.includes('--flat-playlist')) {
        return {
          stdout: JSON.stringify({ _type: 'playlist', title: 'Open Movies', channel: 'Blender', playlist_count: 3, entries: [VIDEO, { id: 'eRsGyueVLvQ', title: 'Sintel', duration: 888 }, { id: 'WhWc3b3KhnY', title: 'Long talk', duration: 4000 }] }),
          stderr: '',
        };
      }
      return { stdout: JSON.stringify(VIDEO), stderr: '' };
    }
    if (behaviour === 'skip') return { stdout: '', stderr: '' };
    const out = args[args.indexOf('-o') + 1]!;
    const m4a = new Uint8Array(4096);
    m4a.set([0, 0, 0, 0x20, ...new TextEncoder().encode('ftypM4A ')]);
    await writeFile(out, m4a);
    return { stdout: `${JSON.stringify(VIDEO)}\n`, stderr: '' };
  };
  return { run, calls };
}

async function connect(behaviour: 'ok' | 'skip' | 'age' = 'ok', overrides: Record<string, unknown> = {}) {
  const { app: base, fake } = await makeTestApp(overrides);
  const yt = fakeYtDlp(behaviour);
  const app = createApp(base.config, { store: base.store, fetch: fake.fetch as typeof fetch, emojiSource: base.emojiSource, ytDlp: yt.run });
  const client = new Client({ name: 't', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(app).connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const first = (r.content as { text: string }[])[0]!.text;
    return { text: first, all: (r.content as { text?: string }[]).map(c => c.text ?? '').join('\n') };
  };
  return { client, call, fake, calls: yt.calls };
}

describe('YouTube links', () => {
  it('reduces any YouTube link to a video or playlist ID and rebuilds it', () => {
    const watch = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
    expect(parseYoutubeUrl('https://youtu.be/aqz-KE-bpKQ?t=30').url).toBe(watch);
    expect(parseYoutubeUrl('https://m.youtube.com/watch?v=aqz-KE-bpKQ&feature=share').url).toBe(watch);
    expect(parseYoutubeUrl('https://www.youtube.com/shorts/aqz-KE-bpKQ').url).toBe(watch);
    expect(parseYoutubeUrl('https://music.youtube.com/watch?v=aqz-KE-bpKQ').url).toBe(watch);
    const both = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=PL0123456789abcdef';
    expect(parseYoutubeUrl(both)).toMatchObject({ kind: 'video', id: 'aqz-KE-bpKQ' });
    expect(parseYoutubeUrl(both, 'playlist')).toEqual({ kind: 'playlist', id: 'PL0123456789abcdef', url: 'https://www.youtube.com/playlist?list=PL0123456789abcdef' });
    expect(() => parseYoutubeUrl('https://www.youtube.com/@Blender')).toThrow(/not a video or a playlist/);
    expect(() => parseYoutubeUrl('https://www.youtube.com/watch?v=--exec=rm')).toThrow(/not a video/);
    expect(() => parseYoutubeUrl('https://evil.example/watch?v=aqz-KE-bpKQ')).toThrow(/not YouTube/);
  });

  it('explains yt-dlp failures in plain words', () => {
    const err = (stderr: string) => explainYtDlpError(Object.assign(new Error('x'), { stderr }));
    expect(err('ERROR: [youtube] abc: Sign in to confirm you’re not a bot').code).toBe('youtube_blocked');
    expect(err('ERROR: [youtube] abc: Private video. Sign in if you have access').code).toBe('youtube_unavailable_video');
    expect(err('ERROR: unable to download video data: HTTP Error 403: Forbidden').code).toBe('youtube_outdated');
    expect(err('yt-dlp: error: no such option: --js-runtimes').code).toBe('youtube_outdated');
    expect(err('ERROR: something new').message).toMatch(/something new/);
    expect(explainYtDlpError(Object.assign(new Error('t'), { killed: true })).code).toBe('youtube_timeout');
  });
});

describe('YouTube tools', () => {
  it('lists a playlist with a card plan and refuses what cannot fit', async () => {
    const { call, calls } = await connect();
    const r = await call('read_youtube', { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=PL0123456789abcdef' });
    expect(r.text).toMatch(/Playlist "Open Movies" by Blender: 3 videos/);
    expect(r.text).toMatch(/1 cannot go on a card/);
    expect(r.all).toContain('https://www.youtube.com/watch?v=eRsGyueVLvQ');
    expect(r.all).toMatch(/longer than 60 minutes/);
    expect(calls[0]).toEqual(expect.arrayContaining(['--ignore-config', '--flat-playlist', '-I', '1:50', '--', 'https://www.youtube.com/playlist?list=PL0123456789abcdef']));
  });

  it('shows a single video\'s licence', async () => {
    const { call } = await connect();
    expect((await call('read_youtube', { url: 'https://youtu.be/aqz-KE-bpKQ' })).text).toMatch(/"Big Buck Bunny" by Blender, 10:35\. Licence: Creative Commons/);
  });

  it('adds a video\'s audio only after the parent confirms the family may use it', async () => {
    const { call, calls, fake } = await connect();
    const cardId = fake.addCard('Films', ['Intro']);
    const args = { card_id: cardId, tracks: [{ url: 'https://youtu.be/aqz-KE-bpKQ?si=tracking' }], wait_seconds: 10 };
    const ask = await call('add_tracks', args);
    expect(ask.text).toMatch(/Confirmation needed.*the right to use/s);
    expect(calls).toEqual([]);

    const done = await call('add_tracks', { ...args, confirm: true });
    expect(done.text).toMatch(/^Done/);
    expect(fake.cards.get(cardId)!.content.chapters.map((c: { title: string }) => c.title)).toEqual(['Intro', 'Big Buck Bunny']);
    const download = calls[0]!;
    expect(download.slice(-2)).toEqual(['--', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ']);
    expect(download[download.indexOf('--js-runtimes') + 1]).toMatch(/^node(:|$)/);
    expect(download).toEqual(expect.arrayContaining(['--ignore-config', '--no-playlist', '--match-filter', '!is_live & duration <= 3600']));
    expect(download.join(' ')).not.toContain('tracking');
  });

  it('reports videos that are too long or age-restricted, without changing the card', async () => {
    const skip = await connect('skip');
    const cardId = skip.fake.addCard('Films', ['Intro']);
    const r = await skip.call('create_card', { title: 'Talks', tracks: [{ url: 'https://youtu.be/aqz-KE-bpKQ' }], confirm: true, wait_seconds: 10 });
    expect(r.all).toMatch(/longer than 60 minutes/);
    expect(skip.fake.cards.get(cardId)!.content.chapters).toHaveLength(1);

    const age = await connect('age');
    expect((await age.call('add_tracks', { card_id: age.fake.addCard('X', []), tracks: [{ url: 'https://youtu.be/aqz-KE-bpKQ' }], confirm: true, wait_seconds: 10 })).all).toMatch(/age-restricted/);
  });

  it('is off where local files are off, and YouTube cannot be streamed', async () => {
    expect(loadConfig({ YOTO_ALLOW_LOCAL_FILES: 'false' }).allowYoutube).toBe(false);
    const off = await connect('ok', { allowLocalFiles: false, allowYoutube: false });
    expect((await off.client.listTools()).tools.map(t => t.name)).not.toContain('read_youtube');
    const cardId = off.fake.addCard('Films', []);
    expect((await off.call('add_tracks', { card_id: cardId, tracks: [{ url: 'https://youtu.be/aqz-KE-bpKQ' }], confirm: true, wait_seconds: 10 })).all).toMatch(/only available when this server runs on the family's own computer/);
    expect((await off.call('add_tracks', { card_id: cardId, tracks: [{ stream_url: 'https://youtu.be/aqz-KE-bpKQ', title: 'x' }] })).all).toMatch(/cannot be streamed/);
  });
});

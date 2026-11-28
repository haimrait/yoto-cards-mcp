import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { assess, discover, type SearchHit } from '../src/discovery/discover.js';
import { parseFeed } from '../src/feeds/feed.js';
import { buildServer } from '../src/mcp/server.js';
import { ageFrom, type ChildProfile, Profiles } from '../src/profiles/profiles.js';
import { MemoryStore } from '../src/storage/store.js';
import { makeTestApp } from './fakes.js';
import { FEED } from './fixtures.js';

const profile = (over: Partial<ChildProfile> = {}): ChildProfile => ({
  profileId: 'abcd1234',
  nickname: 'Noa',
  birthMonth: '2021-04',
  languages: ['en'],
  interests: ['animals'],
  avoid: [],
  history: {},
  createdAt: '',
  updatedAt: '',
  ...over,
});

describe('profiles', () => {
  it('works out the age from month and year, never storing it', () => {
    expect(ageFrom('2021-04', new Date('2026-11-28'))).toEqual({ years: 5, months: 7 });
    expect(() => ageFrom('2021-13')).toThrow(/2021-04/);
    expect(() => ageFrom('2999-01')).toThrow(/future/);
  });

  it('saves, updates, records history and deletes', async () => {
    const profiles = new Profiles(new MemoryStore());
    const saved = await profiles.save({ nickname: ' Noa ', birthMonth: '2021-04', languages: ['he', 'he', 'en'], interests: ['space'], maxEpisodeMinutes: 15, country: 'IL' });
    expect(saved).toMatchObject({ nickname: 'Noa', languages: ['he', 'en'], maxEpisodeMinutes: 15, country: 'IL' });
    expect(JSON.stringify(saved)).not.toMatch(/"age"/);
    const updated = await profiles.save({ nickname: 'Noa', birthMonth: '2021-04', languages: ['he'], interests: ['space', 'dinosaurs'] }, saved.profileId);
    expect(updated).toMatchObject({ profileId: saved.profileId, maxEpisodeMinutes: 15, country: 'IL', interests: ['space', 'dinosaurs'] });
    await profiles.record(saved.profileId, 'https://x/feed', 'Show', 'rejected');
    expect((await profiles.get(saved.profileId)).history['https://x/feed']).toMatchObject({ decision: 'rejected' });
    await profiles.delete(saved.profileId);
    await expect(profiles.get(saved.profileId)).rejects.toThrow(/No profile/);
    await expect(profiles.save({ nickname: 'Big', birthMonth: '2000-01', languages: ['en'], interests: [] })).rejects.toThrow(/under 18/);
  });
});

describe('assessing a show', () => {
  const feed = parseFeed(FEED, 'https://example.com/feed.xml'); // en-gb, kids, episodes 10-61 min
  const hit: SearchHit & { foundWith: string[] } = { title: 'Animal Facts for Kids', feedUrl: feed.show.feedUrl, genres: ['Kids & Family'], explicit: false, query: 'animals', foundWith: ['animals', 'animal facts'] };

  it('explains why a show fits or not', () => {
    const fit = assess(hit, feed, profile({ maxEpisodeMinutes: 15 }));
    expect('rejected' in fit).toBe(false);
    if ('rejected' in fit) return;
    expect(fit).toMatchObject({ language: 'en-gb', episodes: 3, kidsGenre: true, typicalMinutes: 13 });
    expect(fit.notes).toContain('in en-gb');
    expect(fit.notes.join(' ')).toMatch(/within the preferred 15/);
    const hebrewChild = assess(hit, feed, profile({ languages: ['he'] }));
    expect('rejected' in hebrewChild ? 0 : hebrewChild.score).toBeLessThan(fit.score);
  });

  it('leaves out explicit shows and topics the parent wants to avoid', () => {
    expect(assess({ ...hit, explicit: true }, feed, profile())).toEqual({ rejected: 'marked explicit' });
    expect(assess(hit, feed, profile({ avoid: ['FUN'] }))).toEqual({ rejected: 'mentions "fun", which the parent wants to avoid' });
  });
});

describe('discovery', () => {
  let base: string;
  const server = createServer((req, res) => {
    if (req.url === '/kids.xml') return void res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(FEED);
    if (req.url === '/hebrew.xml') return void res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(FEED.replace('<language>en-gb</language>', '<language>he</language>').replace('Animal Facts for Kids', 'עובדות על חיות'));
    res.writeHead(404).end();
  });
  beforeAll(async () => {
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  function fakeSearch(seen: { term: string; country: string }[]) {
    return async (term: string, country: string): Promise<SearchHit[]> => {
      seen.push({ term, country });
      const all: SearchHit[] = [
        { title: 'Animal Facts for Kids', feedUrl: `${base}/kids.xml`, genres: ['Kids & Family'], explicit: false, query: term },
        { title: 'עובדות על חיות', feedUrl: `${base}/hebrew.xml`, genres: ['Kids & Family'], explicit: false, query: term },
        { title: 'Grown-up True Crime', feedUrl: `${base}/crime.xml`, genres: ['True Crime'], explicit: true, query: term },
        { title: 'Broken Feed', feedUrl: `${base}/missing.xml`, genres: ['Kids & Family'], explicit: false, query: term },
      ];
      return all;
    };
  }

  it('ranks shows in the child\'s language first and sends only the search words', async () => {
    const seen: { term: string; country: string }[] = [];
    const result = await discover(profile({ languages: ['he'], country: 'IL' }), ['חיות לילדים', 'animals for kids'], {
      search: fakeSearch(seen),
      sourceOptions: { tmpDir: '/tmp', allowLocalFiles: false, allowPrivateNetwork: true },
    });
    expect(seen).toEqual([
      { term: 'חיות לילדים', country: 'IL' },
      { term: 'animals for kids', country: 'IL' },
    ]);
    expect(result.candidates.map(c => c.title)).toEqual(['עובדות על חיות', 'Animal Facts for Kids']);
    expect(result.candidates[0]!.foundWith).toHaveLength(2);
    expect(result.rejected.map(r => r.reason)).toEqual(expect.arrayContaining(['marked explicit', expect.stringMatching(/feed could not be read/)]));
  });

  it('works end to end over MCP and never suggests a show twice', async () => {
    const seen: { term: string; country: string }[] = [];
    const { app: base0 } = await makeTestApp({ allowPrivateNetwork: true });
    const app = createApp(base0.config, { store: base0.store, podcastSearch: fakeSearch(seen) as never, emojiSource: base0.emojiSource });
    const client = new Client({ name: 't', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer(app).connect(b);
    await client.connect(a);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args });
      const t = ((r.content as { text: string }[])[0]!).text;
      return { text: t, data: t.includes('\n\n') ? JSON.parse(t.slice(t.indexOf('\n\n') + 2)) : undefined, isError: r.isError };
    };

    const saved = await call('save_child_profile', { nickname: 'Noa', birth_month: '2021-04', languages: ['en'], interests: ['animals'], country: 'GB' });
    const id = saved.data.profileId as string;
    expect(saved.data.age).toMatch(/^\d+$/);

    const first = await call('discover_content', { profile_id: id, queries: ['animal facts for kids'] });
    expect(first.text).toMatch(/show\(s\) for Noa/);
    expect(first.data.candidates[0]).toMatchObject({ title: 'Animal Facts for Kids', language: 'en-gb' });
    expect(JSON.stringify(seen)).not.toMatch(/Noa|2021/);

    await call('record_suggestion', { profile_id: id, feed_url: `${base}/kids.xml`, title: 'Animal Facts for Kids', decision: 'rejected' });
    const second = await call('discover_content', { profile_id: id, queries: ['animal facts for kids'] });
    expect(second.data.candidates.map((c: { title: string }) => c.title)).not.toContain('Animal Facts for Kids');
    expect(second.data.leftOut.map((r: { reason: string }) => r.reason)).toEqual(expect.arrayContaining(['already rejected before', 'already suggested before']));

    expect((await call('delete_child_profile', { profile_id: id })).text).toMatch(/Confirmation needed/);
    expect((await call('delete_child_profile', { profile_id: id, confirm: true })).text).toMatch(/Nothing about them is kept/);
    expect((await call('list_child_profiles', {})).text).toMatch(/No child profiles/);
  });
});

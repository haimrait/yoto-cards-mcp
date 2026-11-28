import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseFeed } from '../src/feeds/feed.js';
import { normalizeTitle, planUpdate, startFollowing } from '../src/feeds/subscriptions.js';
import { syncAutoCards } from '../src/feeds/sync.js';
import { buildServer } from '../src/mcp/server.js';
import { CardSchema } from '../src/yoto/types.js';
import { makeTestApp } from './fakes.js';
import { FEED } from './fixtures.js';

const card = (titles: string[], durations: number[] = []) =>
  CardSchema.parse({
    cardId: 'pod01',
    title: 'Animals',
    content: {
      chapters: titles.map((t, i) => ({ key: '01', title: t, tracks: [{ key: '01', title: t, trackUrl: 'yoto:#x', type: 'audio', duration: durations[i] ?? 600 }] })),
    },
    metadata: {},
  });

describe('following a podcast', () => {
  const feed = parseFeed(FEED, 'https://example.com/feed.xml');

  it('matches episodes already on the card and only counts later ones as new', () => {
    const { subscription, onCard, olderMissing } = startFollowing(card(['hello  WHALES!']), feed, false);
    expect(onCard.map(e => e.title)).toEqual(['Hello Whales']);
    expect(subscription.publishedAfter).toBe('2026-10-20T07:00:00.000Z');
    expect(olderMissing).toEqual([]);
    const plan = planUpdate(subscription, card(['Hello Whales']), feed);
    expect(plan.toAdd.map(e => e.title)).toEqual(['The Octopus & Its Three Hearts']);
    expect(plan.left).toEqual([{ episode: expect.objectContaining({ title: 'Turtles Travel Far' }), reason: 'longer than 60 minutes, the most one track can hold' }]);
  });

  it('never refills old gaps, and with no match only future episodes count', () => {
    const later = startFollowing(card(['The Octopus & Its Three Hearts']), feed, false);
    expect(later.olderMissing.map(e => e.title)).toEqual(['Hello Whales', 'Turtles Travel Far']);
    expect(planUpdate(later.subscription, card(['The Octopus & Its Three Hearts']), feed).toAdd).toEqual([]);

    const none = startFollowing(card(['Something else']), feed, false);
    expect(Date.parse(none.subscription.publishedAfter)).toBeGreaterThan(Date.parse('2026-11-03'));
    expect(planUpdate(none.subscription, card(['Something else']), feed).toAdd).toEqual([]);
  });

  it('stops at a full card instead of squeezing episodes in or out of order', () => {
    const { subscription } = startFollowing(card(['Hello Whales']), feed, false);
    const full = card(Array.from({ length: 100 }, (_, i) => (i === 0 ? 'Hello Whales' : `t${i}`)));
    const plan = planUpdate(subscription, full, feed);
    expect(plan.toAdd).toEqual([]);
    expect(plan.left.map(l => l.reason)).toContain('the card is full');
  });

  it('compares titles loosely', () => {
    expect(normalizeTitle('The Octopus & Its Three Hearts!')).toBe(normalizeTitle('the octopus its three hearts'));
  });
});

describe('podcast tools and automatic sync', () => {
  let base: string;
  let feedXml: string;
  const server = createServer((req, res) => {
    if (req.url === '/feed.xml') return void res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(feedXml);
    if (req.url?.endsWith('.mp3')) {
      const body = new Uint8Array(4096);
      body.set([0x49, 0x44, 0x33]);
      body.set(new TextEncoder().encode(req.url), 100); // a different file per episode
      return void res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(body);
    }
    res.writeHead(404).end();
  });
  beforeAll(async () => {
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    feedXml = FEED.replaceAll('https://cdn.example.com', base);
  });
  afterAll(() => server.close());

  const text = (r: { content?: unknown }) => ((r.content as { text?: string }[]) ?? []).map(c => c.text ?? '').join('\n');

  it('follows, adds each new episode once, and syncs automatically when allowed', async () => {
    const { app, fake } = await makeTestApp({ allowPrivateNetwork: true });
    const cardId = fake.addCard('Animal Facts', ['Hello Whales']);
    const mcp = buildServer(app);
    const client = new Client({ name: 't', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await mcp.connect(b);
    await client.connect(a);
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

    const followed = await call('follow_podcast', { card_id: cardId, url: `${base}/feed.xml` });
    expect(text(followed)).toMatch(/1 of its episodes are already on the card.*1 new episode\(s\) are ready/s);

    const added = await call('add_new_episodes', { card_id: cardId, wait_seconds: 10 });
    expect(text(added)).toMatch(/^Done/);
    expect(fake.cards.get(cardId)!.content.chapters.map((c: { title: string }) => c.title)).toEqual(['Hello Whales', 'The Octopus & Its Three Hearts']);

    const again = await call('add_new_episodes', { card_id: cardId });
    expect(text(again)).toMatch(/No new episodes/);

    // A new episode is published; automatic adding is off, so sync leaves it for the parent.
    feedXml = feedXml.replace(
      '<item>',
      `<item><title>Penguins Slide</title><pubDate>Mon, 10 Nov 2026 07:00:00 GMT</pubDate><enclosure url="${base}/ep4.mp3" type="audio/mpeg"/><itunes:duration>8:00</itunes:duration></item><item>`,
    );
    expect(await syncAutoCards(app)).toEqual([]);
    expect(text(await call('podcast_updates', {}))).toMatch(/1 followed card\(s\), 1 new episode/);

    await call('follow_podcast', { card_id: cardId, url: `${base}/feed.xml`, auto_add: true });
    const [report] = await syncAutoCards(app, { jobTimeoutMs: 10_000 });
    expect(report).toMatchObject({ cardId, added: ['Penguins Slide'], failed: [] });
    expect(fake.cards.get(cardId)!.content.chapters).toHaveLength(3);
    expect((await syncAutoCards(app))[0]!.added).toEqual([]);

    expect(text(await call('unfollow_podcast', { card_id: cardId }))).toMatch(/Stopped following/);
    expect(text(await call('podcast_updates', { card_id: cardId }))).toMatch(/does not follow a podcast/);
  });
});

describe('one update at a time', () => {
  it('refuses a second update while the first is still uploading', async () => {
    const http = createServer((req, res) => {
      if (req.url === '/feed.xml') return void res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(FEED.replaceAll('https://cdn.example.com', `http://127.0.0.1:${(http.address() as AddressInfo).port}`));
      const body = new Uint8Array(4096);
      body.set([0x49, 0x44, 0x33]);
      res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(body);
    });
    await new Promise<void>(r => http.listen(0, '127.0.0.1', r));
    try {
      const { app, fake } = await makeTestApp({ allowPrivateNetwork: true });
      fake.transcodePolls = 3; // transcoding takes a couple of seconds
      const cardId = fake.addCard('Animal Facts', ['Hello Whales']);
      const mcp = buildServer(app);
      const client = new Client({ name: 't', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await mcp.connect(b);
      await client.connect(a);
      const port = (http.address() as AddressInfo).port;
      await client.callTool({ name: 'follow_podcast', arguments: { card_id: cardId, url: `http://127.0.0.1:${port}/feed.xml` } });
      const first = await client.callTool({ name: 'add_new_episodes', arguments: { card_id: cardId, wait_seconds: 0 } });
      expect(((first.content as { text: string }[])[0]!).text).toMatch(/^Still working/);
      const second = await client.callTool({ name: 'add_new_episodes', arguments: { card_id: cardId, wait_seconds: 0 } });
      expect(second.isError).toBe(true);
      expect(((second.content as { text: string }[])[0]!).text).toMatch(/already being added/);
    } finally {
      http.close();
    }
  });
});

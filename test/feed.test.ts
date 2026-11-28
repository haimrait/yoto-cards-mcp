import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { findFeedLink, parseDuration, parseFeed, planCards, plainText, readFeed } from '../src/feeds/feed.js';
import { FEED } from './fixtures.js';



describe('parseFeed', () => {
  it('reads the show and episodes', () => {
    const { show, episodes } = parseFeed(FEED, 'https://example.com/feed.xml');
    expect(show).toMatchObject({ title: 'Animal Facts for Kids', author: 'Nature Club', description: 'Short & fun animal stories.', image: 'https://example.com/show.jpg', language: 'en-gb' });
    expect(episodes).toHaveLength(4);
    expect(episodes[0]).toMatchObject({
      title: 'The Octopus & Its Three Hearts',
      seconds: 750,
      bytes: 9000000,
      audioUrl: 'https://cdn.example.com/ep3.mp3',
      season: 1,
      episode: 3,
      kind: 'full',
      description: 'Why does an octopus have three hearts? Find out!',
      transcriptUrl: 'https://example.com/ep3.vtt',
      published: '2026-11-03T07:00:00.000Z',
    });
    expect(episodes[1]!.kind).toBe('trailer');
    expect(episodes[2]!.seconds).toBe(3665);
  });

  it('keeps titles on one line', () => {
    const messy = FEED.replace('<title>Animal Facts for Kids</title>', '<title>Animal Facts\n   for Kids</title>').replace('<title>Hello Whales</title>', '<title>Hello\t\tWhales </title>');
    const { show, episodes } = parseFeed(messy, 'x');
    expect(show.title).toBe('Animal Facts for Kids');
    expect(episodes.map(e => e.title)).toContain('Hello Whales');
  });

  it('refuses Atom feeds, entity tricks and non-feeds with clear reasons', () => {
    expect(() => parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><entry/></feed>', 'x')).toThrow(/Atom feed/);
    expect(() => parseFeed('<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "aaaa">]><rss/>', 'x')).toThrow(/entities/);
    expect(() => parseFeed('<html><body>hi</body></html>', 'x')).toThrow(/did not return a podcast/);
  });
});

describe('helpers', () => {
  it('parses durations', () => {
    expect(parseDuration('1:02:03')).toBe(3723);
    expect(parseDuration('62:03')).toBe(3723);
    expect(parseDuration('3723')).toBe(3723);
    expect(parseDuration('3723.4')).toBe(3723);
    expect(parseDuration('soon')).toBeUndefined();
  });

  it('turns HTML into short plain text', () => {
    expect(plainText('<p>A&#39;s &#x263A; <a href="x">link</a></p><p>next</p>')).toBe("A's ☺ link next");
    expect(plainText('x'.repeat(400), 10)).toHaveLength(10);
  });

  it('finds the feed linked from a show page', () => {
    const html = '<html><head><link rel="stylesheet" href="a.css"><link rel="alternate" type="application/rss+xml" title="Feed" href="/feed.xml?x=1&amp;y=2"></head></html>';
    expect(findFeedLink(html, new URL('https://example.com/show/'))).toBe('https://example.com/feed.xml?x=1&y=2');
  });

  it('plans cards within Yoto limits and lists what cannot fit', () => {
    const ep = (n: number, seconds: number) => ({ title: `E${n}`, kind: 'full' as const, seconds, audioUrl: `https://x/${n}.mp3` });
    const plan = planCards([...Array.from({ length: 30 }, (_, i) => ep(i + 1, 1200)), { title: 'Long', kind: 'full', seconds: 4000, audioUrl: 'https://x/l.mp3' }, { title: 'Video', kind: 'full' }]);
    // 30 × 20 min = 10 hours → two 5-hour cards.
    expect(plan.cards.map(c => c.count)).toEqual([15, 15]);
    expect(plan.cards[0]!.episodes).toBe('1–15');
    expect(plan.skipped).toEqual([
      { title: 'Long', reason: 'longer than 60 minutes' },
      { title: 'Video', reason: 'no downloadable audio' },
    ]);
  });
});

describe('readFeed', () => {
  let base: string;
  const server = createServer((req, res) => {
    if (req.url === '/feed.xml') res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(FEED);
    else if (req.url === '/show') res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head></html>');
    else if (req.url === '/plain') res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><body>No feed here</body></html>');
    else res.writeHead(404).end();
  });
  beforeAll(async () => {
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  it('reads a feed directly or through the show page', async () => {
    expect((await readFeed(`${base}/feed.xml`, { allowPrivateNetwork: true })).episodes).toHaveLength(4);
    const viaPage = await readFeed(`${base}/show`, { allowPrivateNetwork: true });
    expect(viaPage.show.feedUrl).toBe(`${base}/feed.xml`);
  });

  it('explains when a page has no feed, and keeps the network guard', async () => {
    await expect(readFeed(`${base}/plain`, { allowPrivateNetwork: true })).rejects.toThrow(/does not link to a podcast feed/);
    await expect(readFeed(`${base}/feed.xml`, { allowPrivateNetwork: false })).rejects.toThrow(/private/);
  });
});

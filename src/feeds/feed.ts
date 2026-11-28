import { XMLParser } from 'fast-xml-parser';

import { fetchText, type SourceOptions } from '../media/source.js';
import { UserFacingError } from '../util/errors.js';
import { CARD_LIMITS } from '../yoto/types.js';

export interface Show {
  title: string;
  author?: string;
  description?: string;
  image?: string;
  language?: string;
  website?: string;
  feedUrl: string;
}

export interface Episode {
  title: string;
  guid?: string;
  published?: string;
  seconds?: number;
  bytes?: number;
  audioUrl?: string;
  audioType?: string;
  season?: number;
  episode?: number;
  kind: 'full' | 'trailer' | 'bonus';
  description?: string;
  image?: string;
  transcriptUrl?: string;
  chaptersUrl?: string;
  explicit?: boolean;
}

export interface Feed {
  show: Show;
  episodes: Episode[];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: name => ['item', 'enclosure', 'podcast:transcript', 'link', 'media:content'].includes(name),
});

type Node = Record<string, unknown>;

function text(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return text(value[0]);
  if (typeof value === 'object') return text((value as Node)['#text']);
  const s = String(value).trim();
  return s || undefined;
}

const attr = (value: unknown, name: string): string | undefined => {
  const node = Array.isArray(value) ? value[0] : value;
  return node && typeof node === 'object' ? text((node as Node)[`@_${name}`]) : undefined;
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

/** Feed descriptions are HTML; agents need short plain text. */
export function plainText(html: string | undefined, max = 280): string | undefined {
  if (!html) return undefined;
  const flat = html
    .replace(/<br\s*\/?>|<\/p>|<\/li>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const cp = e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : '';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return undefined;
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** "1:02:03", "62:03", "3723" and "3723.5" all mean seconds. */
export function parseDuration(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v));
  const parts = v.split(':').map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some(n => !Number.isFinite(n))) return undefined;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

const int = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

/** Titles are shown on one line: feeds sometimes put line breaks or runs of spaces in them. */
const oneLine = (value: string | undefined) => value?.replace(/\s+/g, ' ').trim() || undefined;

export function parseFeed(xml: string, feedUrl: string): Feed {
  if (/<!ENTITY/i.test(xml.slice(0, 5000))) throw new UserFacingError('bad_feed', 'That feed declares XML entities, which are not accepted.');
  let doc: Node;
  try {
    doc = parser.parse(xml) as Node;
  } catch (error) {
    throw new UserFacingError('bad_feed', `That is not a readable podcast feed (${(error as Error).message.split('\n')[0]}).`);
  }
  if (doc.feed) {
    throw new UserFacingError(
      'no_audio_feed',
      'That is an Atom feed (for example a YouTube channel). It lists videos, not downloadable audio, so it cannot fill a card.',
    );
  }
  const channel = (doc.rss as Node | undefined)?.channel as Node | undefined;
  if (!channel) throw new UserFacingError('bad_feed', 'That address did not return a podcast (RSS) feed.');

  const show: Show = {
    title: oneLine(text(channel.title)) ?? 'Untitled podcast',
    feedUrl,
    ...optional('author', text(channel['itunes:author']) ?? text(channel.author) ?? text(channel['managingEditor'])),
    ...optional('description', plainText(text(channel.description) ?? text(channel['itunes:summary']), 400)),
    ...optional('image', attr(channel['itunes:image'], 'href') ?? text((channel.image as Node | undefined)?.url)),
    ...optional('language', text(channel.language)),
    ...optional('website', text((channel.link as unknown[] | undefined)?.find(l => typeof l === 'string' || !(l as Node)['@_rel']))),
  };

  const items = (channel.item as Node[] | undefined) ?? [];
  const episodes = items.map((item): Episode => {
    const enclosure = (item.enclosure as Node[] | undefined)?.find(e => text(e['@_url'])) ?? (item['media:content'] as Node[] | undefined)?.[0];
    const type = text(item['itunes:episodeType'])?.toLowerCase();
    const published = text(item.pubDate);
    const date = published ? new Date(published) : undefined;
    const transcripts = (item['podcast:transcript'] as Node[] | undefined) ?? [];
    const transcript = transcripts.find(t => /text\/(plain|vtt)|srt|json/.test(text(t['@_type']) ?? '')) ?? transcripts[0];
    const explicit = text(item['itunes:explicit'])?.toLowerCase();
    return {
      title: oneLine(text(item.title) ?? text(item['itunes:title'])) ?? 'Untitled episode',
      kind: type === 'trailer' ? 'trailer' : type === 'bonus' ? 'bonus' : 'full',
      ...optional('guid', text(item.guid)),
      ...optional('published', date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined),
      ...optional('seconds', parseDuration(text(item['itunes:duration']))),
      ...optional('bytes', int(text(enclosure?.['@_length'])) || undefined),
      ...optional('audioUrl', text(enclosure?.['@_url'])),
      ...optional('audioType', text(enclosure?.['@_type'])),
      ...optional('season', int(text(item['itunes:season']))),
      ...optional('episode', int(text(item['itunes:episode']))),
      ...optional('description', plainText(text(item['itunes:summary']) ?? text(item.description) ?? text(item['content:encoded']))),
      ...optional('image', attr(item['itunes:image'], 'href')),
      ...optional('transcriptUrl', text(transcript?.['@_url'])),
      ...optional('chaptersUrl', attr(item['podcast:chapters'], 'url')),
      ...(explicit === 'yes' || explicit === 'true' || explicit === 'explicit' ? { explicit: true } : {}),
    };
  });
  return { show, episodes };
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/** Finds `<link rel="alternate" type="application/rss+xml" href="…">` on a show's web page. */
export function findFeedLink(html: string, pageUrl: URL): string | undefined {
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/rel\s*=\s*["']?alternate/i.test(tag) || !/type\s*=\s*["']?application\/(rss|atom)\+xml/i.test(tag)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (href) return new URL(href.replace(/&amp;/g, '&'), pageUrl).toString();
  }
  return undefined;
}

const looksLikeHtml = (text: string) => /^\s*(<!doctype html|<html)/i.test(text.slice(0, 500));

/**
 * Accepts a feed address, an Apple Podcasts link, or the show's web page,
 * and returns the parsed feed.
 */
export async function readFeed(input: string, opts: Pick<SourceOptions, 'allowPrivateNetwork'>): Promise<Feed> {
  let url = input.trim();
  const apple = /podcasts\.apple\.com\/.*\bid(\d{3,})/.exec(url);
  if (apple) {
    const lookup = await fetchText(`https://itunes.apple.com/lookup?id=${apple[1]}&entity=podcast`, opts, { maxBytes: 1024 * 1024, accept: 'application/json' });
    let feedUrl: string | undefined;
    try {
      feedUrl = (JSON.parse(lookup.text) as { results?: { feedUrl?: string }[] }).results?.find(r => r.feedUrl)?.feedUrl;
    } catch {
      /* handled below */
    }
    if (!feedUrl) throw new UserFacingError('no_feed', 'Apple Podcasts has no public feed for that show (it may be an Apple-only subscription show).');
    url = feedUrl;
  }

  let doc = await fetchText(url, opts, { accept: 'application/rss+xml, application/xml, text/xml, text/html;q=0.8, */*;q=0.5' });
  if (looksLikeHtml(doc.text)) {
    const link = findFeedLink(doc.text, doc.finalUrl);
    if (!link) {
      throw new UserFacingError(
        'no_feed',
        'That page does not link to a podcast feed. Look for an "RSS" link on the show\'s page, or use its Apple Podcasts link.',
      );
    }
    doc = await fetchText(link, opts, { accept: 'application/rss+xml, application/xml, text/xml, */*;q=0.5' });
  }
  return parseFeed(doc.text, doc.finalUrl.toString());
}

export interface CardPlan {
  cards: { card: number; episodes: string; count: number; seconds: number; bytes: number }[];
  skipped: { title: string; reason: string }[];
  unknownLengths: number;
}

/**
 * Splits episodes, in the given order, into as few cards as Yoto's limits
 * allow, and lists the ones that cannot go on a card at all.
 */
export function planCards(episodes: Episode[], label: (e: Episode, i: number) => string = (_e, i) => String(i + 1)): CardPlan {
  const plan: CardPlan = { cards: [], skipped: [], unknownLengths: 0 };
  let current: { first: string; last: string; count: number; seconds: number; bytes: number } | undefined;
  const close = () => {
    if (!current) return;
    plan.cards.push({
      card: plan.cards.length + 1,
      episodes: current.first === current.last ? current.first : `${current.first}–${current.last}`,
      count: current.count,
      seconds: current.seconds,
      bytes: current.bytes,
    });
    current = undefined;
  };
  episodes.forEach((e, i) => {
    if (!e.audioUrl) return void plan.skipped.push({ title: e.title, reason: 'no downloadable audio' });
    if ((e.seconds ?? 0) > CARD_LIMITS.maxTrackSeconds) return void plan.skipped.push({ title: e.title, reason: 'longer than 60 minutes' });
    if ((e.bytes ?? 0) > CARD_LIMITS.maxTrackBytes) return void plan.skipped.push({ title: e.title, reason: 'larger than 100 MB' });
    if (e.seconds === undefined) plan.unknownLengths++;
    const seconds = e.seconds ?? 0;
    const bytes = e.bytes ?? 0;
    if (
      current &&
      (current.count + 1 > CARD_LIMITS.maxTracks || current.seconds + seconds > CARD_LIMITS.maxCardSeconds || current.bytes + bytes > CARD_LIMITS.maxCardBytes)
    ) {
      close();
    }
    current ??= { first: label(e, i), last: label(e, i), count: 0, seconds: 0, bytes: 0 };
    current.last = label(e, i);
    current.count++;
    current.seconds += seconds;
    current.bytes += bytes;
  });
  close();
  return plan;
}

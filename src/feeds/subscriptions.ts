import type { Store } from '../storage/store.js';
import { UserFacingError } from '../util/errors.js';
import { CARD_LIMITS, type Card } from '../yoto/types.js';
import type { Episode, Feed } from './feed.js';

/**
 * A card that follows a podcast. Kept by this server (not in Yoto), so the
 * link works whatever Yoto does with its own podcast fields.
 */
export interface Subscription {
  cardId: string;
  feedUrl: string;
  showTitle: string;
  /** Only episodes published after this count as new; older gaps are never filled automatically. */
  publishedAfter: string;
  /** Add new episodes without asking, from the scheduled `sync` command. Opt-in by the parent. */
  autoAdd: boolean;
  /** Episodes already put on the card (or deliberately left off), by key. */
  handled: Record<string, { title: string; outcome: 'added' | 'skipped'; reason?: string; at: string }>;
  followedAt: string;
  lastCheckedAt?: string;
  lastSync?: { at: string; added: number; notice?: string };
  /** The upload job currently adding episodes, so two updates never run at once. */
  activeJobId?: string;
}

export const episodeKey = (e: Pick<Episode, 'guid' | 'audioUrl' | 'title'>) => e.guid ?? e.audioUrl ?? `title:${normalizeTitle(e.title)}`;

/** Titles compared loosely: case, punctuation and spacing do not matter. */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function cardTitles(card: Card): Set<string> {
  return new Set(card.content.chapters.map(c => normalizeTitle(c.title)));
}

export class Subscriptions {
  constructor(
    private readonly store: Store,
    private readonly accountId = 'default',
  ) {}

  private key(cardId: string) {
    return `accounts/${this.accountId}/podcasts/${cardId}`;
  }

  async get(cardId: string): Promise<Subscription | undefined> {
    return this.store.get<Subscription>(this.key(cardId));
  }

  async require(cardId: string): Promise<Subscription> {
    const sub = await this.get(cardId);
    if (!sub) throw new UserFacingError('not_following', 'That card does not follow a podcast yet.', 'Call follow_podcast with the card and the podcast first.');
    return sub;
  }

  async save(sub: Subscription): Promise<void> {
    await this.store.set(this.key(sub.cardId), sub);
  }

  async remove(cardId: string): Promise<boolean> {
    const existed = Boolean(await this.get(cardId));
    await this.store.delete(this.key(cardId));
    return existed;
  }

  async list(): Promise<Subscription[]> {
    const keys = await this.store.list(`accounts/${this.accountId}/podcasts`);
    return (await Promise.all(keys.map(k => this.store.get<Subscription>(k)))).filter((s): s is Subscription => Boolean(s));
  }

  /** Records what happened to episodes, in one write, so a retry never adds them twice. */
  async markHandled(cardId: string, entries: { episode: Episode; outcome: 'added' | 'skipped'; reason?: string }[], notice?: string): Promise<void> {
    const sub = await this.get(cardId);
    if (!sub) return;
    const at = new Date().toISOString();
    for (const { episode, outcome, reason } of entries) {
      sub.handled[episodeKey(episode)] = { title: episode.title, outcome, ...(reason ? { reason } : {}), at };
    }
    sub.lastSync = { at, added: entries.filter(e => e.outcome === 'added').length, ...(notice ? { notice } : {}) };
    await this.save(sub);
  }
}

/** Episodes that could ever go on a card. */
const usable = (e: Episode) => e.kind !== 'trailer' && Boolean(e.audioUrl);

const byDate = (a: Episode, b: Episode) => (a.published ?? '').localeCompare(b.published ?? '');

/**
 * Starts following: works out which feed episodes are already on the card
 * (by title) and sets the line after which episodes count as new.
 */
export function startFollowing(card: Card, feed: Feed, autoAdd: boolean): { subscription: Subscription; onCard: Episode[]; olderMissing: Episode[] } {
  const titles = cardTitles(card);
  const episodes = feed.episodes.filter(usable).sort(byDate);
  const onCard = episodes.filter(e => titles.has(normalizeTitle(e.title)));
  const newestOnCard = onCard.map(e => e.published).filter(Boolean).sort().at(-1);
  const publishedAfter = newestOnCard ?? new Date().toISOString();
  const olderMissing = episodes.filter(e => !titles.has(normalizeTitle(e.title)) && (e.published ?? '') <= publishedAfter);
  const now = new Date().toISOString();
  const handled: Subscription['handled'] = {};
  for (const e of onCard) handled[episodeKey(e)] = { title: e.title, outcome: 'added', at: now };
  return {
    subscription: { cardId: card.cardId, feedUrl: feed.show.feedUrl, showTitle: feed.show.title, publishedAfter, autoAdd, handled, followedAt: now },
    onCard,
    olderMissing,
  };
}

export interface UpdatePlan {
  /** New episodes that fit on the card now, oldest first. */
  toAdd: Episode[];
  /** New episodes that do not fit (card full) or cannot go on any card. */
  left: { episode: Episode; reason: string }[];
  room: { tracks: number; seconds: number };
}

/** New episodes since the line, minus anything already handled or on the card, fitted to the card's remaining room. */
export function planUpdate(sub: Subscription, card: Card, feed: Feed): UpdatePlan {
  const titles = cardTitles(card);
  const fresh = feed.episodes
    .filter(usable)
    .filter(e => (e.published ?? '') > sub.publishedAfter)
    .filter(e => !sub.handled[episodeKey(e)] && !titles.has(normalizeTitle(e.title)))
    .sort(byDate);

  let tracks = CARD_LIMITS.maxTracks - card.content.chapters.length;
  let seconds = CARD_LIMITS.maxCardSeconds - card.content.chapters.reduce((s, c) => s + c.tracks.reduce((t, k) => t + (k.duration ?? 0), 0), 0);
  const room = { tracks, seconds };
  const plan: UpdatePlan = { toAdd: [], left: [], room };
  let full = false;
  for (const e of fresh) {
    if ((e.seconds ?? 0) > CARD_LIMITS.maxTrackSeconds) {
      plan.left.push({ episode: e, reason: 'longer than 60 minutes, the most one track can hold' });
      continue;
    }
    // Once something does not fit, later episodes wait too, so the card stays in order.
    if (full || tracks < 1 || (e.seconds ?? 0) > seconds) {
      full = true;
      plan.left.push({ episode: e, reason: 'the card is full' });
      continue;
    }
    plan.toAdd.push(e);
    tracks--;
    seconds -= e.seconds ?? 0;
  }
  return plan;
}

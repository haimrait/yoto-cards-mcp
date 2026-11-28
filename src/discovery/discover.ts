import { type Feed, plainText, readFeed } from '../feeds/feed.js';
import { fetchText, type SourceOptions } from '../media/source.js';
import { ageFrom, type ChildProfile } from '../profiles/profiles.js';
import { mapLimit } from '../util/async.js';
import { UserFacingError } from '../util/errors.js';

export interface SearchHit {
  title: string;
  author?: string;
  feedUrl: string;
  artwork?: string;
  genres: string[];
  episodes?: number;
  latest?: string;
  explicit: boolean;
  query: string;
}

/** Podcast search: the default is Apple's public directory (no account, no key). */
export type PodcastSearch = (term: string, country: string, limit: number) => Promise<SearchHit[]>;

export function appleSearch(opts: Pick<SourceOptions, 'allowPrivateNetwork'>): PodcastSearch {
  return async (term, country, limit) => {
    const url = `https://itunes.apple.com/search?${new URLSearchParams({ term, country, media: 'podcast', entity: 'podcast', limit: String(limit) })}`;
    const { text } = await fetchText(url, opts, { maxBytes: 2 * 1024 * 1024, accept: 'application/json' });
    let results: Record<string, unknown>[];
    try {
      results = (JSON.parse(text) as { results?: Record<string, unknown>[] }).results ?? [];
    } catch {
      throw new UserFacingError('search_failed', 'The podcast search answered with something unreadable. Try again shortly.');
    }
    return results
      .filter(r => typeof r.feedUrl === 'string')
      .map(r => ({
        title: String(r.collectionName ?? r.trackName ?? 'Untitled'),
        ...(r.artistName ? { author: String(r.artistName) } : {}),
        feedUrl: String(r.feedUrl),
        ...(r.artworkUrl600 ? { artwork: String(r.artworkUrl600) } : {}),
        genres: Array.isArray(r.genres) ? r.genres.map(String) : [],
        ...(typeof r.trackCount === 'number' ? { episodes: r.trackCount } : {}),
        ...(r.releaseDate ? { latest: String(r.releaseDate) } : {}),
        explicit: r.collectionExplicitness === 'explicit' || r.trackExplicitness === 'explicit',
        query: term,
      }));
  };
}

export interface Candidate {
  title: string;
  author?: string;
  feedUrl: string;
  artwork?: string;
  about?: string;
  language?: string;
  episodes: number;
  lastEpisode?: string;
  typicalMinutes?: number;
  kidsGenre: boolean;
  foundWith: string[];
  /** Plain reasons the agent can relay or weigh: good and bad. */
  notes: string[];
  score: number;
}

const KIDS_GENRES = /kids|family|children|stories for kids|education for kids/i;

function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

const monthsSince = (iso: string | undefined) => (iso ? (Date.now() - Date.parse(iso)) / (30.44 * 86_400_000) : undefined);

function languageMatches(feedLanguage: string | undefined, wanted: string[]): boolean | undefined {
  if (!feedLanguage) return undefined;
  const base = feedLanguage.toLowerCase().split(/[-_]/)[0];
  return wanted.some(w => w.toLowerCase().split(/[-_]/)[0] === base || (base === 'iw' && w.startsWith('he')));
}

/** Checks one show's real feed and turns it into a candidate with reasons. */
export function assess(hit: SearchHit & { foundWith: string[] }, feed: Feed, profile: ChildProfile): Candidate | { rejected: string } {
  const usable = feed.episodes.filter(e => e.kind !== 'trailer');
  const withAudio = usable.filter(e => e.audioUrl);
  if (usable.length === 0 || withAudio.length / usable.length < 0.5) return { rejected: 'no downloadable audio' };
  if (hit.explicit || usable.some(e => e.explicit)) return { rejected: 'marked explicit' };
  const avoid = profile.avoid.map(a => a.toLowerCase());
  const text = `${feed.show.title} ${feed.show.description ?? ''}`.toLowerCase();
  const hitAvoid = avoid.find(a => a && text.includes(a));
  if (hitAvoid) return { rejected: `mentions "${hitAvoid}", which the parent wants to avoid` };

  const notes: string[] = [];
  let score = 0;
  const lang = languageMatches(feed.show.language, profile.languages);
  if (lang === true) {
    score += 3;
    notes.push(`in ${feed.show.language}`);
  } else if (lang === false) {
    score -= 6;
    notes.push(`in ${feed.show.language}, not one of the child's languages`);
  }
  const kids = KIDS_GENRES.test(hit.genres.join(' '));
  if (kids) score += 2;
  else notes.push('not listed as a children\'s show: check it suits the age');

  const latest = usable.map(e => e.published).filter(Boolean).sort().at(-1);
  const age = monthsSince(latest);
  if (age !== undefined && age < 6) {
    score += 2;
    notes.push('still publishing new episodes');
  } else if (age !== undefined && age > 24) {
    score -= 1;
    notes.push(`no new episodes for ${Math.round(age / 12)} year(s); fine if it is a complete series`);
  }
  if (withAudio.length < 3) {
    score -= 2;
    notes.push(`only ${withAudio.length} episode(s)`);
  }

  const typical = median(usable.map(e => e.seconds).filter((s): s is number => typeof s === 'number'));
  const typicalMinutes = typical !== undefined ? Math.round(typical / 60) : undefined;
  if (typicalMinutes !== undefined && profile.maxEpisodeMinutes) {
    if (typicalMinutes <= profile.maxEpisodeMinutes) {
      score += 2;
      notes.push(`episodes about ${typicalMinutes} min, within the preferred ${profile.maxEpisodeMinutes}`);
    } else if (typicalMinutes > profile.maxEpisodeMinutes * 1.5) {
      score -= 2;
      notes.push(`episodes about ${typicalMinutes} min, longer than the preferred ${profile.maxEpisodeMinutes}`);
    }
  }
  if (typicalMinutes !== undefined && typicalMinutes > 60) notes.push('most episodes are over 60 minutes, longer than one Yoto track allows');
  score += Math.min(hit.foundWith.length - 1, 2); // found by several searches → more on-topic

  return {
    title: feed.show.title,
    ...(feed.show.author ? { author: feed.show.author } : hit.author ? { author: hit.author } : {}),
    feedUrl: feed.show.feedUrl,
    ...(feed.show.image ? { artwork: feed.show.image } : hit.artwork ? { artwork: hit.artwork } : {}),
    ...(feed.show.description ? { about: plainText(feed.show.description, 220) } : {}),
    ...(feed.show.language ? { language: feed.show.language } : {}),
    episodes: withAudio.length,
    ...(latest ? { lastEpisode: latest.slice(0, 10) } : {}),
    ...(typicalMinutes !== undefined ? { typicalMinutes } : {}),
    kidsGenre: kids,
    foundWith: hit.foundWith,
    notes,
    score,
  };
}

export interface DiscoveryResult {
  candidates: Candidate[];
  rejected: { title: string; reason: string }[];
  queries: string[];
}

/**
 * Finds shows for one child: searches (the search service gets only
 * the words and a country code), skips shows already suggested, checks each remaining show's
 * real feed, and ranks what is left. Judging age-fit stays with the agent
 * and the parent; the notes give them what they need.
 */
export async function discover(
  profile: ChildProfile,
  queries: string[],
  deps: { search: PodcastSearch; sourceOptions: SourceOptions; country?: string; limit?: number; checkLimit?: number },
): Promise<DiscoveryResult> {
  const terms = [...new Set(queries.map(q => q.trim()).filter(Boolean))].slice(0, 8);
  if (terms.length === 0) throw new UserFacingError('no_queries', 'Give a few search words, e.g. the child\'s interests in their language.');
  ageFrom(profile.birthMonth);
  const country = deps.country ?? profile.country ?? 'US';

  const found = new Map<string, SearchHit & { foundWith: string[] }>();
  const searches = await Promise.allSettled(terms.map(t => deps.search(t, country, 15)));
  searches.forEach((outcome, i) => {
    if (outcome.status !== 'fulfilled') return;
    for (const hit of outcome.value) {
      const existing = found.get(hit.feedUrl);
      if (existing) existing.foundWith.push(terms[i]!);
      else found.set(hit.feedUrl, { ...hit, foundWith: [terms[i]!] });
    }
  });
  if (found.size === 0 && searches.every(s => s.status === 'rejected')) {
    throw new UserFacingError('search_failed', 'The podcast search could not be reached. Try again shortly.');
  }

  const rejected: DiscoveryResult['rejected'] = [];
  const fresh = [...found.values()].filter(hit => {
    const seen = profile.history[hit.feedUrl];
    if (seen) rejected.push({ title: hit.title, reason: `already ${seen.decision === 'suggested' ? 'suggested' : seen.decision} before` });
    if (hit.explicit) rejected.push({ title: hit.title, reason: 'marked explicit' });
    return !seen && !hit.explicit;
  });
  // Check the most relevant first: found by more searches, children's genre.
  fresh.sort((a, b) => b.foundWith.length - a.foundWith.length || Number(KIDS_GENRES.test(b.genres.join(' '))) - Number(KIDS_GENRES.test(a.genres.join(' '))));
  const toCheck = fresh.slice(0, deps.checkLimit ?? 12);

  const assessed = await mapLimit(toCheck, 4, async hit => {
    try {
      return { hit, result: assess(hit, await readFeed(hit.feedUrl, deps.sourceOptions), profile) };
    } catch (error) {
      return { hit, result: { rejected: `feed could not be read (${(error as Error).message.slice(0, 80)})` } };
    }
  });
  const candidates: Candidate[] = [];
  for (const { hit, result } of assessed) {
    if ('rejected' in result) rejected.push({ title: hit.title, reason: result.rejected });
    else candidates.push(result);
  }
  candidates.sort((a, b) => b.score - a.score);
  return { candidates: candidates.slice(0, deps.limit ?? 8), rejected, queries: terms };
}

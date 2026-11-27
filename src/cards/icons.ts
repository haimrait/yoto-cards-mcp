import type { DisplayIcon } from '../yoto/types.js';

export interface IconMatch {
  /** Use this value as `icon` when adding tracks or in set_track_icons. */
  icon: string;
  title: string;
  tags: string[];
  previewUrl?: string;
  score: number;
}

const tokenize = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(t => t.length > 1);

function stem(token: string): string {
  return token.length > 4 ? token.replace(/(ies|es|s)$/, '') : token;
}

/** Ranks icons by how well their title and tags match the query words. */
export function searchIcons(icons: DisplayIcon[], query: string, limit = 12): IconMatch[] {
  const words = [...new Set(tokenize(query).map(stem))];
  if (words.length === 0) return [];
  const scored: IconMatch[] = [];
  for (const icon of icons) {
    const titleTokens = tokenize(icon.title ?? '').map(stem);
    const tagTokens = (icon.publicTags ?? []).flatMap(tokenize).map(stem);
    let score = 0;
    for (const word of words) {
      if (titleTokens.includes(word)) score += 3;
      else if (tagTokens.includes(word)) score += 2;
      else if ([...titleTokens, ...tagTokens].some(t => t.startsWith(word) || word.startsWith(t))) score += 1;
    }
    if (score > 0) {
      scored.push({
        icon: `yoto:#${icon.mediaId}`,
        title: icon.title ?? '',
        tags: icon.publicTags ?? [],
        ...(typeof icon.url === 'string' ? { previewUrl: icon.url } : {}),
        score,
      });
    }
  }
  return scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit);
}

const ICON_REF = /^yoto:#[A-Za-z0-9_-]{20,64}$/;

/** Accepts `yoto:#<id>` or a bare media ID. */
export function normalizeIconRef(value: string): string | undefined {
  const trimmed = value.trim();
  if (ICON_REF.test(trimmed)) return trimmed;
  if (/^[A-Za-z0-9_-]{20,64}$/.test(trimmed)) return `yoto:#${trimmed}`;
  return undefined;
}

import { UserFacingError } from '../util/errors.js';
import { CARD_LIMITS, type Card, type Chapter, type NewCard, type Track } from '../yoto/types.js';

/**
 * Pure card-editing helpers. A "track number" in this server is the 1-based
 * position of a chapter on the card: a Make Your Own card normally holds one
 * track per chapter, and that is what the player and the app number.
 *
 * Every function returns a new card and never mutates its input.
 */

export interface NewTrack {
  title: string;
  trackUrl: string;
  type: 'audio' | 'stream';
  format?: string;
  duration?: number;
  fileSize?: number;
  channels?: 'stereo' | 'mono';
  icon?: string;
}

const clone = <T>(value: T): T => structuredClone(value);

export function chapterFromTrack(input: NewTrack): Chapter {
  const display = { icon16x16: input.icon ?? null };
  const track: Track = {
    key: '01',
    title: input.title,
    trackUrl: input.trackUrl,
    type: input.type,
    format: input.format ?? 'mp3',
    overlayLabel: '1',
    display,
    ...(input.duration !== undefined ? { duration: input.duration } : {}),
    ...(input.fileSize !== undefined ? { fileSize: input.fileSize } : {}),
    ...(input.channels ? { channels: input.channels } : {}),
  };
  return {
    key: '01',
    title: input.title,
    overlayLabel: '1',
    tracks: [track],
    display,
    ...(input.duration !== undefined ? { duration: input.duration } : {}),
    ...(input.fileSize !== undefined ? { fileSize: input.fileSize } : {}),
  };
}

function keyFor(index: number, total: number): string {
  return String(index + 1).padStart(total > 99 ? 3 : 2, '0');
}

/** Rewrites chapter/track keys and overlay labels to match positions, and recomputes totals. */
export function normalizeCard<T extends NewCard | Card>(card: T): T {
  const next = clone(card);
  const chapters = next.content.chapters;
  const autoLabels = (next.content as { editSettings?: { autoOverlayLabels?: boolean } }).editSettings?.autoOverlayLabels !== false;
  chapters.forEach((chapter, i) => {
    chapter.key = keyFor(i, chapters.length);
    if (autoLabels) chapter.overlayLabel = String(i + 1);
    chapter.tracks.forEach((track, j) => {
      track.key = keyFor(j, chapter.tracks.length);
      if (autoLabels) track.overlayLabel = String(i + 1);
    });
    const duration = sum(chapter.tracks.map(t => t.duration));
    const fileSize = sum(chapter.tracks.map(t => t.fileSize));
    if (duration !== undefined) chapter.duration = duration;
    if (fileSize !== undefined) chapter.fileSize = fileSize;
  });
  const totals = cardTotals(chapters);
  next.metadata = {
    ...next.metadata,
    media: { ...next.metadata.media, duration: totals.seconds, fileSize: totals.bytes },
  };
  return next;
}

function sum(values: (number | undefined)[]): number | undefined {
  const known = values.filter((v): v is number => typeof v === 'number');
  return known.length ? known.reduce((a, b) => a + b, 0) : undefined;
}

export function cardTotals(chapters: Chapter[]): { tracks: number; seconds: number; bytes: number; streams: number } {
  let seconds = 0;
  let bytes = 0;
  let streams = 0;
  for (const chapter of chapters) {
    for (const track of chapter.tracks) {
      seconds += track.duration ?? 0;
      bytes += track.fileSize ?? 0;
      if (track.type === 'stream') streams++;
    }
  }
  return { tracks: chapters.length, seconds, bytes, streams };
}

/** Problems that would stop a card from working within Yoto's published limits. */
export function limitProblems(chapters: Chapter[]): string[] {
  const problems: string[] = [];
  const totals = cardTotals(chapters);
  if (totals.tracks > CARD_LIMITS.maxTracks) problems.push(`${totals.tracks} tracks is over the limit of ${CARD_LIMITS.maxTracks} per card.`);
  if (totals.seconds > CARD_LIMITS.maxCardSeconds) problems.push(`${formatDuration(totals.seconds)} of audio is over the 5 hour card limit.`);
  if (totals.bytes > CARD_LIMITS.maxCardBytes) problems.push(`${formatBytes(totals.bytes)} is over the 500 MB card limit.`);
  chapters.forEach((chapter, i) => {
    for (const track of chapter.tracks) {
      if ((track.duration ?? 0) > CARD_LIMITS.maxTrackSeconds) problems.push(`Track ${i + 1} ("${track.title}") is longer than 60 minutes.`);
      if ((track.fileSize ?? 0) > CARD_LIMITS.maxTrackBytes) problems.push(`Track ${i + 1} ("${track.title}") is larger than 100 MB.`);
    }
  });
  return problems;
}

function assertPosition(card: NewCard | Card, n: number): void {
  const count = card.content.chapters.length;
  if (!Number.isInteger(n) || n < 1 || n > count) {
    throw new UserFacingError('bad_track_number', `Track ${n} does not exist; the card has ${count} track${count === 1 ? '' : 's'}.`);
  }
}

/** Inserts chapters before 1-based `position` (default: at the end). */
export function insertTracks<T extends NewCard | Card>(card: T, chapters: Chapter[], position?: number): T {
  const next = clone(card);
  const list = next.content.chapters;
  const at = position === undefined ? list.length : Math.min(Math.max(position - 1, 0), list.length);
  list.splice(at, 0, ...clone(chapters));
  return normalizeCard(next);
}

export function removeTracks<T extends NewCard | Card>(card: T, numbers: number[]): T {
  const unique = [...new Set(numbers)];
  unique.forEach(n => assertPosition(card, n));
  const drop = new Set(unique.map(n => n - 1));
  const next = clone(card);
  next.content.chapters = next.content.chapters.filter((_, i) => !drop.has(i));
  return normalizeCard(next);
}

/** `order` lists every current track number once, in the new order. */
export function reorderTracks<T extends NewCard | Card>(card: T, order: number[]): T {
  const count = card.content.chapters.length;
  const sorted = [...order].sort((a, b) => a - b);
  if (order.length !== count || sorted.some((n, i) => n !== i + 1)) {
    throw new UserFacingError(
      'bad_order',
      `The new order must list each of the ${count} track numbers exactly once (got ${JSON.stringify(order)}).`,
    );
  }
  const next = clone(card);
  next.content.chapters = order.map(n => clone(card.content.chapters[n - 1]!));
  return normalizeCard(next);
}

/** Moves one track to a new position, shifting the others. */
export function moveTrack<T extends NewCard | Card>(card: T, from: number, to: number): T {
  assertPosition(card, from);
  assertPosition(card, to);
  const order = card.content.chapters.map((_, i) => i + 1);
  const [moved] = order.splice(from - 1, 1);
  order.splice(to - 1, 0, moved!);
  return reorderTracks(card, order);
}

export function renameTrack<T extends NewCard | Card>(card: T, n: number, title: string): T {
  assertPosition(card, n);
  const next = clone(card);
  const chapter = next.content.chapters[n - 1]!;
  chapter.title = title;
  if (chapter.tracks.length === 1) chapter.tracks[0]!.title = title;
  return next;
}

export function setTrackIcon<T extends NewCard | Card>(card: T, n: number, iconRef: string): T {
  assertPosition(card, n);
  const next = clone(card);
  const chapter = next.content.chapters[n - 1]!;
  chapter.display = { ...chapter.display, icon16x16: iconRef };
  for (const track of chapter.tracks) track.display = { ...track.display, icon16x16: iconRef };
  return next;
}

export function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(rest).padStart(2, '0')}` : `${m}:${String(rest).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Compact, agent-friendly view of a card. */
export function summarizeCard(card: Card) {
  const totals = cardTotals(card.content.chapters);
  return {
    cardId: card.cardId,
    title: card.title,
    description: card.metadata.description,
    category: card.metadata.category,
    hasCover: Boolean(card.metadata.cover?.imageL),
    tracks: card.content.chapters.map((chapter, i) => {
      const first = chapter.tracks[0];
      return {
        number: i + 1,
        title: chapter.title,
        duration: first?.duration !== undefined ? formatDuration(sum(chapter.tracks.map(t => t.duration)) ?? 0) : undefined,
        type: first?.type,
        hasIcon: Boolean(chapter.display?.icon16x16 ?? first?.display?.icon16x16),
        ...(chapter.tracks.length > 1 ? { subTracks: chapter.tracks.length } : {}),
      };
    }),
    totals: {
      tracks: `${totals.tracks} / ${CARD_LIMITS.maxTracks}`,
      duration: `${formatDuration(totals.seconds)} / 5:00:00`,
      size: `${formatBytes(totals.bytes)} / 500 MB`,
      ...(totals.streams ? { streamingTracks: totals.streams } : {}),
    },
    limitProblems: limitProblems(card.content.chapters),
    updatedAt: card.updatedAt,
  };
}

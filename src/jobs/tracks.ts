import { chapterFromTrack, insertTracks, type NewTrack } from '../cards/edit.js';
import type { CardService } from '../cards/service.js';
import { assertPublicUrl } from '../media/netguard.js';
import { describeSource, type MediaSource, prepareAudio, type SourceOptions } from '../media/source.js';
import { mapLimit } from '../util/async.js';
import { describeError, UserFacingError } from '../util/errors.js';
import { CARD_LIMITS, type Chapter, type NewCard } from '../yoto/types.js';
import type { JobContext, JobManager, JobRecord } from './jobs.js';

export type TrackRequest =
  | { source: MediaSource; title?: string; icon?: string }
  | { stream: { url: string; format?: string }; title: string; icon?: string };

export interface TrackDeps {
  cards: CardService;
  jobs: JobManager;
  sourceOptions: SourceOptions;
  normalizeVolume?: boolean;
  /** Add audio even when the same audio is already on the card (a song meant to play twice). */
  allowDuplicates?: boolean;
}

const UPLOAD_CONCURRENCY = 3;

export function describeRequest(req: TrackRequest): string {
  return 'stream' in req ? `stream: ${req.stream.url}` : describeSource(req.source);
}

function guessStreamFormat(url: string): string {
  const ext = /\.([a-z0-9]{2,4})(?:$|\?)/i.exec(new URL(url).pathname)?.[1]?.toLowerCase();
  if (ext === 'aac' || ext === 'm4a') return 'aac';
  if (ext === 'ogg' || ext === 'opus') return ext;
  return 'mp3';
}

async function prepareOne(req: TrackRequest, deps: TrackDeps, ctx: JobContext, index: number): Promise<NewTrack> {
  if ('stream' in req) {
    const url = assertPublicUrl(req.stream.url, deps.sourceOptions.allowPrivateNetwork).toString();
    return { title: req.title, trackUrl: url, type: 'stream', format: req.stream.format ?? guessStreamFormat(url), ...(req.icon ? { icon: req.icon } : {}) };
  }
  ctx.setItem(index, { status: 'downloading' });
  const audio = await prepareAudio(req.source, deps.sourceOptions, ctx.signal);
  try {
    const title = req.title?.trim() || audio.suggestedTitle;
    ctx.setItem(index, { title });
    const uploaded = await deps.cards.client.uploadAudio(audio.filePath, audio.sha256, audio.mimeType, {
      normalizeVolume: deps.normalizeVolume ?? false,
      signal: ctx.signal,
      onPhase: phase => ctx.setItem(index, { status: phase }),
    });
    if ((uploaded.duration ?? 0) > CARD_LIMITS.maxTrackSeconds) {
      throw new UserFacingError('track_too_long', `"${title}" is ${Math.round((uploaded.duration ?? 0) / 60)} minutes; a single Yoto track can be at most 60 minutes. Split it first.`);
    }
    return {
      title,
      trackUrl: `yoto:#${uploaded.sha256}`,
      type: 'audio',
      format: uploaded.format ?? audio.format,
      ...(uploaded.duration !== undefined ? { duration: uploaded.duration } : {}),
      ...(uploaded.fileSize !== undefined ? { fileSize: uploaded.fileSize } : {}),
      ...(uploaded.channels ? { channels: uploaded.channels } : {}),
      ...(req.icon ? { icon: req.icon } : {}),
    };
  } finally {
    await audio.cleanup();
  }
}

interface Prepared {
  index: number;
  chapter: Chapter;
}

/** Prepares every track (in parallel, bounded) and returns the chapters that made it, in request order. */
async function prepareAll(requests: TrackRequest[], deps: TrackDeps, ctx: JobContext): Promise<Prepared[]> {
  const prepared = await mapLimit(requests, UPLOAD_CONCURRENCY, async (req, i) => {
    const index = i + 1;
    try {
      const track = await prepareOne(req, deps, ctx, index);
      ctx.setItem(index, { status: 'ready', title: track.title });
      return { index, chapter: chapterFromTrack(track) };
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      ctx.setItem(index, { status: 'failed', error: describeError(error).message });
      return undefined;
    }
  });
  return prepared.filter((p): p is Prepared => Boolean(p));
}

const audioOf = (chapter: Chapter) => chapter.tracks[0]?.trackUrl;

/**
 * Leaves out audio that is already on the card, or earlier in the same
 * request. Yoto stores identical audio under the same `yoto:#<hash>`, so a
 * retried request or a re-added file is recognised exactly; streams compare
 * by address.
 */
function withoutDuplicates(existing: Chapter[], prepared: Prepared[], ctx: JobContext, allow: boolean | undefined): Chapter[] {
  const seen = new Map<string, string>();
  existing.forEach((chapter, i) => {
    for (const track of chapter.tracks) if (track.trackUrl && !seen.has(track.trackUrl)) seen.set(track.trackUrl, `already on the card as track ${i + 1}`);
  });
  const keep: Chapter[] = [];
  for (const p of prepared) {
    const audio = audioOf(p.chapter);
    const duplicateOf = audio ? seen.get(audio) : undefined;
    if (duplicateOf && !allow) {
      ctx.setItem(p.index, { status: 'duplicate', note: `Not added: the same audio is ${duplicateOf}.` });
      continue;
    }
    ctx.setItem(p.index, { status: 'ready', note: undefined });
    if (audio && !seen.has(audio)) seen.set(audio, `item ${p.index} of this request`);
    keep.push(p.chapter);
  }
  return keep;
}

function duplicateCount(ctx: JobContext): number {
  return ctx.record.items.filter(i => i.status === 'duplicate').length;
}

function markAdded(ctx: JobContext): number {
  let added = 0;
  for (const item of ctx.record.items) {
    if (item.status === 'ready') {
      item.status = 'added';
      added++;
    }
  }
  return added;
}

function failedSummary(ctx: JobContext) {
  return ctx.record.items.filter(i => i.status === 'failed').map(i => ({ item: i.index, source: i.source, error: i.error }));
}

/** Which requests (by index) are on the card (added now, or already there), reported once the card write succeeded. */
export type OnFinished = (outcome: { added: number[]; failed: { index: number; error: string }[] }) => Promise<void>;

function outcomeOf(ctx: JobContext) {
  return {
    added: ctx.record.items.filter(i => i.status === 'added' || i.status === 'duplicate').map(i => i.index - 1),
    failed: ctx.record.items.filter(i => i.status === 'failed').map(i => ({ index: i.index - 1, error: i.error ?? 'failed' })),
  };
}

export async function startAddTracks(deps: TrackDeps, cardId: string, requests: TrackRequest[], position?: number, onFinished?: OnFinished): Promise<JobRecord> {
  const current = await deps.cards.get(cardId);
  const room = CARD_LIMITS.maxTracks - current.content.chapters.length;
  if (requests.length > room) {
    throw new UserFacingError('over_card_limits', `The card has room for ${room} more track${room === 1 ? '' : 's'}, not ${requests.length}.`, 'Split the content across two cards.');
  }
  const items = requests.map(r => ({ source: describeRequest(r), ...(r.title ? { title: r.title } : {}) }));
  return deps.jobs.start('add_tracks', `Add ${requests.length} track(s) to "${current.title}"`, items, async ctx => {
    const prepared = await prepareAll(requests, deps, ctx);
    if (prepared.length === 0) throw new UserFacingError('nothing_added', 'None of the tracks could be prepared, so the card was not changed.');
    const before = await deps.cards.get(cardId);
    if (withoutDuplicates(before.content.chapters, prepared, ctx, deps.allowDuplicates).length === 0) {
      await onFinished?.(outcomeOf(ctx));
      return { cardId, title: before.title, tracksAdded: 0, duplicatesSkipped: duplicateCount(ctx), totalTracks: before.content.chapters.length, failed: failedSummary(ctx) };
    }
    // Checked again against the card as it is at write time, in case it changed meanwhile.
    const { card, backup } = await deps.cards.update(cardId, 'before adding tracks', latest =>
      insertTracks(latest, withoutDuplicates(latest.content.chapters, prepared, ctx, deps.allowDuplicates), position),
    );
    const added = markAdded(ctx);
    await onFinished?.(outcomeOf(ctx));
    return {
      cardId: card.cardId,
      title: card.title,
      tracksAdded: added,
      ...(duplicateCount(ctx) ? { duplicatesSkipped: duplicateCount(ctx) } : {}),
      totalTracks: card.content.chapters.length,
      backupId: backup.backupId,
      failed: failedSummary(ctx),
    };
  });
}

export async function startCreateCard(deps: TrackDeps, draft: NewCard, requests: TrackRequest[]): Promise<JobRecord> {
  if (requests.length > CARD_LIMITS.maxTracks) {
    throw new UserFacingError('over_card_limits', `A card holds at most ${CARD_LIMITS.maxTracks} tracks; got ${requests.length}.`, 'Split the content across several cards.');
  }
  const items = requests.map(r => ({ source: describeRequest(r), ...(r.title ? { title: r.title } : {}) }));
  return deps.jobs.start('create_card', `Create "${draft.title}" with ${requests.length} track(s)`, items, async ctx => {
    const prepared = await prepareAll(requests, deps, ctx);
    if (prepared.length === 0) throw new UserFacingError('nothing_added', 'None of the tracks could be prepared, so no card was created.');
    const chapters = withoutDuplicates([], prepared, ctx, deps.allowDuplicates);
    const card = await deps.cards.create({ ...draft, content: { ...draft.content, chapters } });
    const added = markAdded(ctx);
    return {
      cardId: card.cardId,
      title: card.title,
      tracksAdded: added,
      ...(duplicateCount(ctx) ? { duplicatesSkipped: duplicateCount(ctx) } : {}),
      totalTracks: card.content.chapters.length,
      failed: failedSummary(ctx),
    };
  });
}

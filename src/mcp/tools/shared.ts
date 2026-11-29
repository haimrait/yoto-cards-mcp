import { basename } from 'node:path';

import * as z from 'zod/v4';

import { normalizeIconRef } from '../../cards/icons.js';
import type { JobRecord } from '../../jobs/jobs.js';
import type { TrackRequest } from '../../jobs/tracks.js';
import { isYoutubeUrl, parseYoutubeUrl } from '../../media/youtube.js';
import { UserFacingError } from '../../util/errors.js';

export const CardIdInput = z.string().min(1).max(32).describe('The card ID from list_cards (5 characters, e.g. "a1B2c").');

export const WaitInput = z
  .number()
  .int()
  .min(0)
  .max(55)
  .optional()
  .describe('Seconds to wait for the job before returning (default 25). Long uploads keep running after this; follow up with get_job.');

/** Flat on purpose: some clients handle `oneOf` schemas badly. Exactly one source field per track. */
export const TrackInput = z.object({
  url: z
    .string()
    .optional()
    .describe(
      'Link to an audio file (a podcast episode enclosure, a direct MP3/M4A/OGG/FLAC/WAV link), or a YouTube video link ' +
        '(local use only, and only audio the family has the right to use; see read_youtube).',
    ),
  path: z.string().optional().describe('Absolute path to an audio file on the computer running this server (local use only).'),
  stream_url: z.string().optional().describe('Link the player streams live each time it plays instead of storing it (radio, a URL whose audio changes). Needs wifi.'),
  stream_format: z.enum(['mp3', 'aac', 'ogg', 'opus']).optional().describe('Audio format of stream_url, if not obvious from the link.'),
  title: z.string().max(140).optional().describe('Track title in the content\'s own language. Defaults to the file name. Required for streams.'),
  icon: z.string().optional().describe('Icon for this track: a "yoto:#…" value from search_icons.'),
});
export type TrackInputT = z.infer<typeof TrackInput>;

export function toTrackRequests(items: TrackInputT[]): TrackRequest[] {
  return items.map((item, i) => {
    const n = i + 1;
    const given = [item.url, item.path, item.stream_url].filter(Boolean).length;
    if (given !== 1) throw new UserFacingError('bad_track', `Track ${n}: give exactly one of url, path or stream_url.`);
    let icon: string | undefined;
    if (item.icon) {
      icon = normalizeIconRef(item.icon);
      if (!icon) throw new UserFacingError('bad_icon', `Track ${n}: "${item.icon}" is not an icon reference. Use a "yoto:#…" value from search_icons.`);
    }
    if (item.stream_url && isYoutubeUrl(item.stream_url)) {
      throw new UserFacingError('bad_track', `Track ${n}: YouTube cannot be streamed by the player. Pass the YouTube link as url instead.`);
    }
    const title = item.title?.trim() || undefined;
    if (item.stream_url) {
      if (!title) throw new UserFacingError('bad_track', `Track ${n}: streams need a title.`);
      return { stream: { url: item.stream_url, ...(item.stream_format ? { format: item.stream_format } : {}) }, title, ...(icon ? { icon } : {}) };
    }
    const source = item.url ? (isYoutubeUrl(item.url) ? { youtube: parseYoutubeUrl(item.url).url } : { url: item.url }) : { path: item.path! };
    return { source, ...(title ? { title } : {}), ...(icon ? { icon } : {}) };
  });
}

export const ConfirmRightsInput = z
  .boolean()
  .optional()
  .describe(
    'Only when the tracks include YouTube links: set true after the parent confirmed in this conversation that the family has the right to use that audio. ' +
      'Leave it out where the app shows an approval screen or form: the parent confirms there.',
  );

export const AllowDuplicatesInput = z
  .boolean()
  .optional()
  .describe('Audio already on the card is normally skipped and reported. Set true only when the parent wants the same audio twice.');

export const YOUTUBE_RIGHTS =
  'YouTube audio: only use videos the family has the right to use (their own, Creative Commons, or with the creator\'s permission).';

export const hasYoutube = (requests: TrackRequest[]) => requests.some(r => 'source' in r && 'youtube' in r.source);

/** A track's name and where it comes from, as the parent should read it. */
export function describeTrack(r: TrackRequest): { title: string; from: string } {
  if ('stream' in r) return { title: r.title, from: `stream from ${hostOf(r.stream.url)}` };
  if ('youtube' in r.source) return { title: r.title ?? r.source.youtube, from: 'YouTube' };
  const from = 'url' in r.source ? hostOf(r.source.url) : 'this computer';
  const name = r.title ?? ('url' in r.source ? decodeURIComponent(r.source.url.split('?')[0]!.split('/').pop() ?? '') : basename(r.source.path));
  return { title: name || 'Track', from };
}

/** "1. Title (example.com)" lines for a plan the parent approves; long lists are shortened. */
export function planLines(requests: TrackRequest[], max = 12): string {
  const lines = requests.slice(0, max).map((r, i) => {
    const { title, from } = describeTrack(r);
    return `${i + 1}. ${title} (${from})`;
  });
  if (requests.length > max) lines.push(`…and ${requests.length - max} more`);
  return lines.join('\n');
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'a link';
  }
}

const STATUS_TEXT: Record<JobRecord['status'], string> = {
  running: 'Still working',
  completed: 'Done',
  partial: 'Done, but some tracks failed',
  failed: 'Failed',
  interrupted: 'Interrupted',
};

/** One-line summary plus the job data, shaped for the agent to relay. */
export function describeJob(job: JobRecord): { summary: string; data: Record<string, unknown> } {
  const counts = job.items.reduce<Record<string, number>>((acc, item) => ((acc[item.status] = (acc[item.status] ?? 0) + 1), acc), {});
  let summary = `${STATUS_TEXT[job.status]}: ${job.summary}.`;
  if (job.status === 'running') summary += ` Call get_job with job_id "${job.jobId}" to check again; uploads can take a few minutes per track.`;
  if (job.error) summary += ` ${job.error.message}${job.error.hint ? ` ${job.error.hint}` : ''}`;
  if (counts.duplicate) {
    summary +=
      ` ${counts.duplicate} not added because the same audio is already on the card (see items). ` +
      'Tell the parent; if they really want it twice, call again with allow_duplicates: true.';
  }
  return {
    summary,
    data: {
      jobId: job.jobId,
      status: job.status,
      progress: counts,
      items: job.items.map(i => ({ item: i.index, title: i.title, status: i.status, ...(i.error ? { error: i.error } : {}), ...(i.note ? { note: i.note } : {}), source: i.source })),
      ...(job.result ? { result: job.result } : {}),
      updatedAt: job.updatedAt,
    },
  };
}

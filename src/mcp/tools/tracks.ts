import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { moveTrack, removeTracks, renameTrack, reorderTracks, summarizeCard } from '../../cards/edit.js';
import { startAddTracks } from '../../jobs/tracks.js';
import { forView, supportsApps, viewMeta } from '../apps.js';
import { approvePlan, canAskWithForm, confirmAction } from '../confirm.js';
import { ok } from '../respond.js';
import { DESTRUCTIVE, defineTool, READ_ONLY, WRITE } from '../tool.js';
import { askOnScreen, jobView } from '../uploads.js';
import { AllowDuplicatesInput, CardIdInput, ConfirmRightsInput, describeJob, hasYoutube, planLines, toTrackRequests, TrackInput, WaitInput, YOUTUBE_RIGHTS } from './shared.js';

const TrackNumber = z.number().int().min(1).max(100);

export function registerTrackTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'add_tracks',
    {
      title: 'Add tracks to a card',
      description:
        'Add one or more tracks to an existing card, in the order given. Audio is downloaded or read, checked to really be audio, uploaded and transcoded by Yoto in the background, ' +
        'then all tracks are written to the card in one change (so concurrent adds cannot overwrite each other). Tracks that fail are reported and the rest are still added. ' +
        'Audio already on the card is skipped and reported, unless allow_duplicates is true. Use stream_url instead of url for live or changing audio that should stream each time.',
      input: z.object({
        card_id: CardIdInput,
        tracks: z.array(TrackInput).min(1).max(100),
        position: TrackNumber.optional().describe('Insert before this track number. Default: at the end.'),
        normalize_volume: z.boolean().optional().describe('Ask Yoto to even out loudness while transcoding.'),
        allow_duplicates: AllowDuplicatesInput,
        wait_seconds: WaitInput,
        confirm: ConfirmRightsInput,
      }),
      annotations: WRITE,
      meta: viewMeta('upload'),
    },
    async ({ card_id, tracks, position, normalize_volume, allow_duplicates, wait_seconds, confirm }, ctx) => {
      const requests = toTrackRequests(tracks);
      const youtube = hasYoutube(requests);
      // Apps with screens but no forms: the parent approves with a button the agent cannot press.
      if (!canAskWithForm(server, ctx) && supportsApps(server, ctx)) {
        const card = await app.cards.get(card_id);
        return askOnScreen(app, { kind: 'add', cardId: card_id, cardTitle: card.title, position, requests, normalizeVolume: normalize_volume, allowDuplicates: allow_duplicates });
      }
      if (youtube || canAskWithForm(server, ctx)) {
        const card = await app.cards.get(card_id);
        const where = position ? `before track ${position}` : 'at the end';
        const message = `Add ${requests.length} track(s) to "${card.title}" (${where})?\n${planLines(requests)}${youtube ? `\n\n${YOUTUBE_RIGHTS}` : ''}`;
        const approval = youtube ? confirmAction(server, ctx, message, confirm) : approvePlan(server, ctx, message);
        if (!approval.confirmed) return approval.result;
      }
      const job = await startAddTracks(
        { cards: app.cards, jobs: app.jobs, sourceOptions: app.sourceOptions, normalizeVolume: normalize_volume, allowDuplicates: allow_duplicates },
        card_id,
        requests,
        position,
      );
      const latest = (await app.jobs.wait(job.jobId, (wait_seconds ?? 25) * 1000)) ?? job;
      const { summary, data } = describeJob(latest);
      return forView(server, ctx, ok(summary, data), () => ({ job: jobView(latest) }));
    },
  );

  defineTool(
    server,
    'get_job',
    {
      title: 'Check an upload job',
      description: 'Progress and result of a create_card or add_tracks job. Waits up to wait_seconds for it to finish.',
      input: z.object({ job_id: z.string().min(4).max(36), wait_seconds: WaitInput }),
      annotations: READ_ONLY,
    },
    async ({ job_id, wait_seconds }, ctx) => {
      const job = await app.jobs.wait(job_id, (wait_seconds ?? 25) * 1000);
      if (!job) return ok(`No job "${job_id}". Use list_jobs to see recent ones.`);
      const { summary, data } = describeJob(job);
      return forView(server, ctx, ok(summary, data), () => ({ job: jobView(job) }));
    },
  );

  defineTool(
    server,
    'list_jobs',
    {
      title: 'Recent upload jobs',
      description: 'The most recent create_card / add_tracks jobs and their status.',
      input: z.object({ limit: z.number().int().min(1).max(50).optional() }),
      annotations: READ_ONLY,
    },
    async ({ limit }) => {
      const jobs = await app.jobs.list(limit ?? 10);
      return ok(`${jobs.length} recent job(s).`, jobs.map(j => ({ jobId: j.jobId, status: j.status, summary: j.summary, createdAt: j.createdAt })));
    },
  );

  defineTool(
    server,
    'cancel_job',
    {
      title: 'Cancel an upload job',
      description: 'Stop a running job. Tracks are only written at the end, so a cancelled job leaves the card unchanged.',
      input: z.object({ job_id: z.string().min(4).max(36) }),
      annotations: WRITE,
    },
    async ({ job_id }) => ok((await app.jobs.cancel(job_id)) ? 'Cancelling; the card will not be changed.' : 'That job is not running.'),
  );

  defineTool(
    server,
    'rename_track',
    {
      title: 'Rename a track',
      description: 'Change one track\'s title. Keep titles in the content\'s own language.',
      input: z.object({ card_id: CardIdInput, track: TrackNumber, title: z.string().min(1).max(140) }),
      annotations: WRITE,
    },
    async ({ card_id, track, title }) => {
      const { card } = await app.cards.update(card_id, `before renaming track ${track}`, c => renameTrack(c, track, title));
      return ok(`Track ${track} is now "${title}".`, summarizeCard(card).tracks);
    },
  );

  defineTool(
    server,
    'move_track',
    {
      title: 'Move a track',
      description: 'Move one track to a new position; the others shift to make room.',
      input: z.object({ card_id: CardIdInput, from: TrackNumber, to: TrackNumber }),
      annotations: WRITE,
    },
    async ({ card_id, from, to }) => {
      const { card } = await app.cards.update(card_id, `before moving track ${from} to ${to}`, c => moveTrack(c, from, to));
      return ok(`Moved track ${from} to position ${to}.`, summarizeCard(card).tracks);
    },
  );

  defineTool(
    server,
    'reorder_tracks',
    {
      title: 'Reorder all tracks',
      description: 'Put every track in a new order. `order` lists each current track number exactly once, e.g. [3,1,2].',
      input: z.object({ card_id: CardIdInput, order: z.array(TrackNumber).min(1).max(100) }),
      annotations: WRITE,
    },
    async ({ card_id, order }) => {
      const { card } = await app.cards.update(card_id, 'before reordering tracks', c => reorderTracks(c, order));
      return ok('Tracks reordered.', summarizeCard(card).tracks);
    },
  );

  defineTool(
    server,
    'remove_tracks',
    {
      title: 'Remove tracks',
      description: 'Remove tracks from a card; the rest are renumbered. Asks the parent to confirm. A backup is kept.',
      input: z.object({
        card_id: CardIdInput,
        tracks: z.array(TrackNumber).min(1).max(100).describe('Track numbers to remove.'),
        confirm: z.boolean().optional().describe('Only set true after the parent explicitly agreed in this conversation.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async ({ card_id, tracks, confirm }, ctx) => {
      const card = await app.cards.get(card_id);
      const names = tracks.map(n => `${n}. ${card.content.chapters[n - 1]?.title ?? '(missing)'}`).join(', ');
      const decision = confirmAction(server, ctx, `Remove ${tracks.length} track(s) from "${card.title}": ${names}?`, confirm);
      if (!decision.confirmed) return decision.result;
      const { card: saved, backup } = await app.cards.update(card_id, `before removing tracks ${tracks.join(', ')}`, c => removeTracks(c, tracks));
      return ok(`Removed ${tracks.length} track(s). restore_card with backup "${backup.backupId}" undoes this.`, summarizeCard(saved).tracks);
    },
  );
}

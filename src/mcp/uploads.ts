/** Uploads that wait for the parent's tap on screen, and the job data the screens follow. */
import type { CallToolResult } from '@modelcontextprotocol/server';

import type { App } from '../app.js';
import type { JobRecord } from '../jobs/jobs.js';
import { startAddTracks, startCreateCard, type TrackRequest } from '../jobs/tracks.js';
import type { NewCard } from '../yoto/types.js';
import { ok } from './respond.js';
import { describeJob, describeTrack, planLines, YOUTUBE_RIGHTS, hasYoutube } from './tools/shared.js';

export type UploadPlan = { requests: TrackRequest[]; normalizeVolume?: boolean; allowDuplicates?: boolean } & (
  | { kind: 'add'; cardId: string; cardTitle: string; position?: number }
  | { kind: 'create'; draft: NewCard }
);

export function startUpload(app: App, plan: UploadPlan): Promise<JobRecord> {
  const deps = { cards: app.cards, jobs: app.jobs, sourceOptions: app.sourceOptions, normalizeVolume: plan.normalizeVolume, allowDuplicates: plan.allowDuplicates };
  return plan.kind === 'add' ? startAddTracks(deps, plan.cardId, plan.requests, plan.position) : startCreateCard(deps, plan.draft, plan.requests);
}

export const jobView = (job: JobRecord) => ({
  jobId: job.jobId,
  status: job.status,
  summary: job.summary,
  items: job.items.map(i => ({ title: i.title, source: i.source, status: i.status, error: i.error, note: i.note })),
  ...(job.error ? { error: { message: job.error.message } } : {}),
});

/** Screens do not report back reliably, so the model has to look before it speaks. */
export const SCREEN_SILENT = 'You may not hear what they tap: before you later say whether it was uploaded, check with list_jobs or get_card.';

/** Holds an upload until the parent approves it on screen; nothing happens before that. */
export async function askOnScreen(app: App, plan: UploadPlan): Promise<CallToolResult> {
  const { id, token } = await app.plans.create(plan);
  const count = plan.requests.length;
  const heading = plan.kind === 'add' ? `Add ${count} track${count === 1 ? '' : 's'} to “${plan.cardTitle}”?` : `Create “${plan.draft.title}”?`;
  const result = ok(
    `Waiting for the parent: they see the track list with an "Approve and upload" button. Nothing is uploaded until they tap it, and you cannot ` +
      `approve it for them. Do not call this tool again for these tracks; say in one line that the list is waiting for them. ${SCREEN_SILENT}\n${planLines(plan.requests)}`,
  );
  return {
    ...result,
    structuredContent: {
      view: 'plan',
      planId: id,
      token,
      heading,
      summary: plan.kind === 'add' ? (plan.position ? `Before track ${plan.position}` : 'At the end of the card') : `A new card with ${count} track${count === 1 ? '' : 's'}`,
      tracks: plan.requests.map(describeTrack),
      ...(hasYoutube(plan.requests) ? { notice: `${YOUTUBE_RIGHTS} Approving confirms this.` } : {}),
    },
  };
}

export function jobResult(job: JobRecord): CallToolResult {
  const { summary, data } = describeJob(job);
  return { ...ok(summary, data), structuredContent: { job: jobView(job) } };
}

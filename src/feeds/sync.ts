import type { App } from '../app.js';
import type { JobRecord } from '../jobs/jobs.js';
import { startAddTracks, type TrackRequest } from '../jobs/tracks.js';
import { describeError, UserFacingError } from '../util/errors.js';
import type { Card } from '../yoto/types.js';
import { type Feed, readFeed } from './feed.js';
import { planUpdate, type Subscription, Subscriptions, type UpdatePlan } from './subscriptions.js';

export interface UpdateCheck {
  subscription: Subscription;
  card: Card;
  feed: Feed;
  plan: UpdatePlan;
}

export function subscriptionsFor(app: App): Subscriptions {
  return new Subscriptions(app.store);
}

export async function checkUpdates(app: App, cardId: string): Promise<UpdateCheck> {
  const subs = subscriptionsFor(app);
  const subscription = await subs.require(cardId);
  const [card, feed] = await Promise.all([app.cards.get(cardId), readFeed(subscription.feedUrl, app.sourceOptions)]);
  subscription.lastCheckedAt = new Date().toISOString();
  await subs.save(subscription);
  return { subscription, card, feed, plan: planUpdate(subscription, card, feed) };
}

/**
 * Adds the planned episodes as one upload job. Episodes that can never go on
 * a card are recorded as skipped at once; added ones are recorded only after
 * the card write succeeds, so a failed run simply tries again next time.
 */
export async function addPlannedEpisodes(app: App, check: UpdateCheck, opts: { max?: number; normalizeVolume?: boolean } = {}): Promise<JobRecord | undefined> {
  const subs = subscriptionsFor(app);
  const sub = await subs.require(check.card.cardId);
  if (sub.activeJobId) {
    const active = await app.jobs.get(sub.activeJobId);
    if (active?.status === 'running') {
      throw new UserFacingError(
        'update_running',
        `New episodes are already being added to this card (job ${sub.activeJobId}).`,
        'Wait for that job with get_job, then check again; starting another now could add an episode twice.',
      );
    }
  }
  const episodes = check.plan.toAdd.slice(0, opts.max ?? check.plan.toAdd.length);
  const neverFit = check.plan.left.filter(l => l.reason !== 'the card is full');
  const full = check.plan.left.length - neverFit.length;
  const notice = full > 0 ? `${full} new episode(s) are waiting: the card is full. Start a second card for them.` : undefined;
  if (neverFit.length) await subs.markHandled(check.card.cardId, neverFit.map(l => ({ episode: l.episode, outcome: 'skipped' as const, reason: l.reason })), notice);
  if (episodes.length === 0) {
    if (notice) await subs.markHandled(check.card.cardId, [], notice);
    return undefined;
  }
  const requests: TrackRequest[] = episodes.map(e => ({ source: { url: e.audioUrl! }, title: e.title }));
  const job = await startAddTracks(
    { cards: app.cards, jobs: app.jobs, sourceOptions: app.sourceOptions, normalizeVolume: opts.normalizeVolume },
    check.card.cardId,
    requests,
    undefined,
    async ({ added }) => {
      await subs.markHandled(
        check.card.cardId,
        added.map(i => ({ episode: episodes[i]!, outcome: 'added' as const })),
        notice,
      );
    },
  );
  const latest = await subs.require(check.card.cardId);
  latest.activeJobId = job.jobId;
  await subs.save(latest);
  return job;
}

export interface SyncReport {
  cardId: string;
  show: string;
  added: string[];
  failed: string[];
  notice?: string;
  error?: string;
}

/**
 * The scheduled run: for every card the parent opted in to, add new episodes
 * that fit. Never asks, so it only touches cards with `autoAdd` on, and never
 * part-fills silently: anything left over is reported.
 */
export async function syncAutoCards(app: App, opts: { dryRun?: boolean; jobTimeoutMs?: number } = {}): Promise<SyncReport[]> {
  const reports: SyncReport[] = [];
  for (const sub of (await subscriptionsFor(app).list()).filter(s => s.autoAdd)) {
    const report: SyncReport = { cardId: sub.cardId, show: sub.showTitle, added: [], failed: [] };
    try {
      const check = await checkUpdates(app, sub.cardId);
      const waiting = check.plan.left.filter(l => l.reason === 'the card is full').length;
      if (waiting) report.notice = `${waiting} new episode(s) do not fit: the card is full.`;
      if (opts.dryRun) {
        report.added = check.plan.toAdd.map(e => e.title);
      } else {
        const job = await addPlannedEpisodes(app, check);
        if (job) {
          const done = await app.jobs.wait(job.jobId, opts.jobTimeoutMs ?? 60 * 60_000);
          for (const item of done?.items ?? []) {
            if (item.status === 'added') report.added.push(item.title ?? item.source);
            else if (item.status === 'failed') report.failed.push(`${item.title ?? item.source}: ${item.error}`);
          }
          if (done?.status === 'failed') report.error = done.error?.message;
          if (done?.status === 'running') report.error = 'Still uploading after the time limit; the job continues in the background only while this process runs.';
        }
      }
    } catch (error) {
      report.error = describeError(error).message;
    }
    reports.push(report);
  }
  return reports;
}

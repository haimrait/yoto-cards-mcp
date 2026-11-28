import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { formatDuration } from '../../cards/edit.js';
import type { Episode } from '../../feeds/feed.js';
import { readFeed } from '../../feeds/feed.js';
import { startFollowing } from '../../feeds/subscriptions.js';
import { addPlannedEpisodes, checkUpdates, subscriptionsFor } from '../../feeds/sync.js';
import { approvePlan } from '../confirm.js';
import { ok } from '../respond.js';
import { defineTool, READ_ONLY, WRITE } from '../tool.js';
import { CardIdInput, describeJob, WaitInput } from './shared.js';

const brief = (e: Episode) => ({
  title: e.title,
  ...(e.published ? { published: e.published.slice(0, 10) } : {}),
  length: e.seconds !== undefined ? formatDuration(e.seconds) : 'unknown',
});

export function registerPodcastTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'follow_podcast',
    {
      title: 'Follow a podcast with a card',
      description:
        'Link a card to the podcast it was made from, so new episodes can be added later. Episodes already on the card are matched by title, ' +
        'and only episodes published after the newest one on the card count as new (older ones missing from the card are listed, never added automatically). ' +
        'Set auto_add only when the parent wants new episodes added without asking, by the scheduled sync. Calling again changes auto_add.',
      input: z.object({
        card_id: CardIdInput,
        url: z.string().min(4).describe('Feed URL, Apple Podcasts link, or the show\'s website.'),
        auto_add: z.boolean().optional().describe('Add new episodes automatically during scheduled syncs (default false).'),
      }),
      annotations: WRITE,
    },
    async ({ card_id, url, auto_add }) => {
      const subs = subscriptionsFor(app);
      const existing = await subs.get(card_id);
      const [card, feed] = await Promise.all([app.cards.get(card_id), readFeed(url, app.sourceOptions)]);
      if (existing && existing.feedUrl === feed.show.feedUrl) {
        if (auto_add !== undefined) existing.autoAdd = auto_add;
        await subs.save(existing);
        return ok(`"${card.title}" already follows "${feed.show.title}". Automatic adding is ${existing.autoAdd ? 'on' : 'off'}.`);
      }
      const { subscription, onCard, olderMissing } = startFollowing(card, feed, auto_add ?? false);
      await subs.save(subscription);
      const check = await checkUpdates(app, card_id);
      const lines = [
        `"${card.title}" now follows "${feed.show.title}".`,
        onCard.length
          ? `${onCard.length} of its episodes are already on the card; episodes published after ${subscription.publishedAfter.slice(0, 10)} count as new.`
          : 'None of the card\'s tracks match episode titles, so only episodes published from now on count as new.',
        check.plan.toAdd.length ? `${check.plan.toAdd.length} new episode(s) are ready: add_new_episodes adds them.` : 'No new episodes right now.',
        `Automatic adding is ${subscription.autoAdd ? 'on (the scheduled sync adds new episodes)' : 'off'}.`,
      ];
      return ok(lines.join(' '), {
        newEpisodes: check.plan.toAdd.map(brief),
        ...(olderMissing.length ? { olderEpisodesNotOnCard: { count: olderMissing.length, examples: olderMissing.slice(-5).map(brief) } } : {}),
      });
    },
  );

  defineTool(
    server,
    'podcast_updates',
    {
      title: 'Check for new episodes',
      description:
        'Check followed podcasts for new episodes. With card_id, checks that card in detail (what is new, what fits, what is waiting because the card is full); ' +
        'without it, lists every followed card with its count of new episodes. Changes nothing.',
      input: z.object({ card_id: CardIdInput.optional() }),
      annotations: READ_ONLY,
    },
    async ({ card_id }) => {
      if (card_id) {
        const { subscription, card, feed, plan } = await checkUpdates(app, card_id);
        const summary =
          `"${card.title}" (${feed.show.title}): ${plan.toAdd.length} new episode(s) fit` +
          (plan.left.length ? `, ${plan.left.length} cannot be added now (see waiting)` : '') +
          `. Room left: ${plan.room.tracks} tracks, ${formatDuration(Math.max(0, plan.room.seconds))}.`;
        return ok(summary, {
          newEpisodes: plan.toAdd.map(brief),
          waiting: plan.left.map(l => ({ ...brief(l.episode), reason: l.reason })),
          autoAdd: subscription.autoAdd,
          ...(subscription.lastSync ? { lastSync: subscription.lastSync } : {}),
        });
      }
      const all = await subscriptionsFor(app).list();
      if (all.length === 0) return ok('No cards follow a podcast yet. Use follow_podcast after making a card from a podcast.');
      const rows = [];
      for (const sub of all) {
        try {
          const { card, plan } = await checkUpdates(app, sub.cardId);
          rows.push({ cardId: sub.cardId, card: card.title, show: sub.showTitle, newEpisodes: plan.toAdd.length, waiting: plan.left.length, autoAdd: sub.autoAdd, lastSync: sub.lastSync });
        } catch (error) {
          rows.push({ cardId: sub.cardId, show: sub.showTitle, error: (error as Error).message });
        }
      }
      const total = rows.reduce((n, r) => n + ('newEpisodes' in r ? (r.newEpisodes as number) : 0), 0);
      return ok(`${all.length} followed card(s), ${total} new episode(s) in total.`, rows);
    },
  );

  defineTool(
    server,
    'add_new_episodes',
    {
      title: 'Add new episodes',
      description:
        'Add a followed podcast\'s new episodes to its card, oldest first, as many as fit within Yoto\'s limits. Episodes that do not fit are reported ' +
        '(offer a second card), never squeezed in. Runs as an upload job like add_tracks. Each episode is only ever added once.',
      input: z.object({
        card_id: CardIdInput,
        max: z.number().int().min(1).max(100).optional().describe('Add at most this many.'),
        normalize_volume: z.boolean().optional(),
        wait_seconds: WaitInput,
      }),
      annotations: WRITE,
    },
    async ({ card_id, max, normalize_volume, wait_seconds }, ctx) => {
      const check = await checkUpdates(app, card_id);
      const count = Math.min(check.plan.toAdd.length, max ?? Infinity);
      if (count > 0) {
        const names = check.plan.toAdd.slice(0, count).map((e, i) => `${i + 1}. ${e.title}`).join('\n');
        const approval = approvePlan(server, ctx, `Add ${count} new episode(s) of "${check.feed.show.title}" to "${check.card.title}"?\n${names}`);
        if (!approval.confirmed) return approval.result;
      }
      const job = await addPlannedEpisodes(app, check, { ...(max ? { max } : {}), normalizeVolume: normalize_volume });
      const moreFit = check.plan.toAdd.length - count;
      const full = check.plan.left.filter(l => l.reason === 'the card is full').length;
      const tail =
        (moreFit ? ` ${moreFit} more new episode(s) fit and can be added next.` : '') +
        (full ? ` ${full} wait because the card is full: offer the parent a second card for them.` : '');
      if (!job) return ok(`No new episodes to add to "${check.card.title}".${tail}`);
      const latest = (await app.jobs.wait(job.jobId, (wait_seconds ?? 25) * 1000)) ?? job;
      const { summary, data } = describeJob(latest);
      return ok(`${summary}${tail}`, data);
    },
  );

  defineTool(
    server,
    'unfollow_podcast',
    {
      title: 'Stop following a podcast',
      description: 'Stop tracking new episodes for a card. The card and its tracks are not changed.',
      input: z.object({ card_id: CardIdInput }),
      annotations: WRITE,
    },
    async ({ card_id }) =>
      ok((await subscriptionsFor(app).remove(card_id)) ? 'Stopped following; the card itself is unchanged.' : 'That card was not following a podcast.'),
  );
}

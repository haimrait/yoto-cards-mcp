import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { cardTotals, summarizeCard } from '../../cards/edit.js';
import { startCreateCard } from '../../jobs/tracks.js';
import { CARD_LANGUAGES, CATEGORIES } from '../../yoto/types.js';
import { approvalHint, forView, supportsApps, viewMeta } from '../apps.js';
import { approvePlan, canAskWithForm, confirmAction } from '../confirm.js';
import { ok } from '../respond.js';
import { DESTRUCTIVE, defineTool, READ_ONLY, WRITE } from '../tool.js';
import { askOnScreen, jobView } from '../uploads.js';
import { AllowDuplicatesInput, CardIdInput, ConfirmRightsInput, describeJob, hasYoutube, planLines, toTrackRequests, TrackInput, WaitInput, YOUTUBE_RIGHTS } from './shared.js';

const DetailsInput = {
  description: z.string().max(2000).optional().describe('Short description shown in the Yoto app.'),
  category: z.enum(CATEGORIES).optional(),
  languages: z
    .array(z.enum(CARD_LANGUAGES))
    .max(5)
    .optional()
    .describe(
      'Language of the audio, for the Yoto app. Yoto only accepts these values; for any other language (Hebrew, Arabic, …) leave this out. Titles can still be in any language.',
    ),
  min_age: z.number().int().min(0).max(18).optional(),
  max_age: z.number().int().min(0).max(18).optional(),
};

export function registerCardTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'list_cards',
    {
      title: 'List Make Your Own cards',
      description: 'List the parent\'s Make Your Own cards (ID, title, whether it has a cover). Use query to filter by title.',
      input: z.object({
        query: z.string().optional().describe('Only cards whose title contains this text (case-insensitive).'),
      }),
      annotations: READ_ONLY,
    },
    async ({ query }, ctx) => {
      const cards = await app.client.listCards();
      const q = query?.toLowerCase().trim();
      const rows = cards
        .filter(c => !q || c.title.toLowerCase().includes(q))
        .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
        .map(c => ({ cardId: c.cardId, title: c.title, hasCover: Boolean(c.metadata?.cover?.imageL), updatedAt: c.updatedAt }));
      return ok(`${rows.length} card${rows.length === 1 ? '' : 's'}${q ? ` matching "${query}"` : ''}.${approvalHint(server, ctx)}`, rows);
    },
  );

  defineTool(
    server,
    'get_card',
    {
      title: 'Show a card',
      description: 'Show one card\'s tracks (numbered as on the player), durations, icons, cover, and how full it is against Yoto\'s limits.',
      input: z.object({ card_id: CardIdInput }),
      annotations: READ_ONLY,
    },
    async ({ card_id }, ctx) => {
      const card = await app.cards.get(card_id);
      return forView(server, ctx, ok(`"${card.title}" has ${card.content.chapters.length} track(s).${approvalHint(server, ctx)}`, summarizeCard(card)), () => ({ card: summarizeCard(card), used: cardTotals(card.content.chapters) }));
    },
  );

  defineTool(
    server,
    'edit_card',
    {
      title: 'Edit a card on screen',
      description:
        'Show the parent a card so they can reorder, rename and remove tracks themselves. Use it when they want to arrange a card; for your own ' +
        'checks use get_card. In apps without screens it only lists the tracks.',
      input: z.object({ card_id: CardIdInput }),
      annotations: READ_ONLY,
      meta: viewMeta('card'),
    },
    async ({ card_id }, ctx) => {
      const card = await app.cards.get(card_id);
      const note = supportsApps(server, ctx) ? ' The parent can change it on screen; wait for them, and call get_card before changing it yourself.' : '';
      return forView(server, ctx, ok(`"${card.title}" has ${card.content.chapters.length} track(s).${note}`, summarizeCard(card)), () => ({ card: summarizeCard(card) }));
    },
  );

  defineTool(
    server,
    'create_card',
    {
      title: 'Create a card',
      description:
        'Create a new Make Your Own card, optionally with its tracks. Tracks are downloaded, checked, uploaded and transcoded by Yoto in the background, then the card is written once with all of them in order. ' +
        'Before calling, show the parent the planned track list and get their OK, unless a result said this app has an approval screen. A card holds at most 100 tracks and 5 hours; each track at most 60 minutes and 100 MB.',
      input: z.object({
        title: z.string().min(1).max(140).describe('Card title in the content\'s own language.'),
        tracks: z.array(TrackInput).max(100).optional(),
        normalize_volume: z.boolean().optional().describe('Ask Yoto to even out loudness while transcoding.'),
        allow_duplicates: AllowDuplicatesInput,
        wait_seconds: WaitInput,
        confirm: ConfirmRightsInput,
        ...DetailsInput,
      }),
      annotations: WRITE,
      meta: viewMeta('upload'),
    },
    async ({ title, tracks, normalize_volume, allow_duplicates, wait_seconds, confirm, description, category, languages, min_age, max_age }, ctx) => {
      const metadata = {
        ...(description ? { description } : {}),
        ...(category ? { category } : {}),
        ...(languages ? { languages } : {}),
        ...(min_age !== undefined ? { minAge: min_age } : {}),
        ...(max_age !== undefined ? { maxAge: max_age } : {}),
      };
      const draft = { title, content: { chapters: [] }, metadata };
      if (!tracks?.length) {
        const card = await app.cards.create(draft);
        return ok(`Created the empty card "${card.title}". Add tracks with add_tracks.`, { cardId: card.cardId });
      }
      const requests = toTrackRequests(tracks);
      const youtube = hasYoutube(requests);
      if (!canAskWithForm(server, ctx) && supportsApps(server, ctx)) {
        return askOnScreen(app, { kind: 'create', draft, requests, normalizeVolume: normalize_volume, allowDuplicates: allow_duplicates });
      }
      const message = `Create the Yoto card "${title}" with ${requests.length} track(s)?\n${planLines(requests)}${youtube ? `\n\n${YOUTUBE_RIGHTS}` : ''}`;
      const approval = youtube ? confirmAction(server, ctx, message, confirm) : approvePlan(server, ctx, message);
      if (!approval.confirmed) return approval.result;
      const job = await startCreateCard({ cards: app.cards, jobs: app.jobs, sourceOptions: app.sourceOptions, normalizeVolume: normalize_volume, allowDuplicates: allow_duplicates }, draft, requests);
      const latest = (await app.jobs.wait(job.jobId, (wait_seconds ?? 25) * 1000)) ?? job;
      const { summary, data } = describeJob(latest);
      return forView(server, ctx, ok(summary, data), () => ({ job: jobView(latest) }));
    },
  );

  defineTool(
    server,
    'update_card_details',
    {
      title: 'Edit card details',
      description: 'Change a card\'s title, description, category, languages, ages, or playback options. Tracks are not touched. A backup is kept.',
      input: z.object({
        card_id: CardIdInput,
        title: z.string().min(1).max(140).optional(),
        autoadvance: z.enum(['next', 'repeat', 'none']).optional().describe('What the player does when a track ends: play the next, repeat it, or stop.'),
        online_only: z.boolean().optional(),
        ...DetailsInput,
      }),
      annotations: WRITE,
    },
    async ({ card_id, title, autoadvance, online_only, description, category, languages, min_age, max_age }) => {
      const { card, backup } = await app.cards.update(card_id, 'before editing details', current => {
        const next = structuredClone(current);
        if (title) next.title = title;
        if (description !== undefined) next.metadata.description = description;
        if (category) next.metadata.category = category;
        if (languages) next.metadata.languages = languages;
        if (min_age !== undefined) next.metadata.minAge = min_age;
        if (max_age !== undefined) next.metadata.maxAge = max_age;
        if (autoadvance || online_only !== undefined) {
          next.content.config = {
            ...next.content.config,
            ...(autoadvance ? { autoadvance } : {}),
            ...(online_only !== undefined ? { onlineOnly: online_only } : {}),
          };
        }
        return next;
      });
      return ok(`Updated "${card.title}". The parent may need to sync the player to see changes.`, { cardId: card.cardId, backupId: backup.backupId });
    },
  );

  defineTool(
    server,
    'delete_card',
    {
      title: 'Delete a card',
      description: 'Permanently delete a Make Your Own card from the parent\'s account. Asks the parent to confirm. A local backup is kept so restore_card can recreate it.',
      input: z.object({
        card_id: CardIdInput,
        confirm: z.boolean().optional().describe('Only set true after the parent explicitly agreed in this conversation.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async ({ card_id, confirm }, ctx) => {
      const card = await app.cards.get(card_id);
      const decision = confirmAction(server, ctx, `Delete the card "${card.title}" (${card.content.chapters.length} tracks) from your Yoto account?`, confirm);
      if (!decision.confirmed) return decision.result;
      const backup = await app.cards.delete(card_id);
      return ok(`Deleted "${card.title}". A backup was kept; restore_card can bring it back as a new card.`, { backupId: backup.backupId });
    },
  );
}

import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { discover } from '../../discovery/discover.js';
import { describeProfile } from '../../profiles/profiles.js';
import { confirmAction } from '../confirm.js';
import { ok } from '../respond.js';
import { DESTRUCTIVE, defineTool, READ_ONLY, WRITE } from '../tool.js';

const ProfileId = z.string().regex(/^[a-f0-9]{8}$/).describe('From list_child_profiles.');

export function registerProfileTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'save_child_profile',
    {
      title: 'Save a child profile',
      description:
        'Create or update a child\'s profile, used to find content that suits them. Keep it minimal: a nickname (no surname), ' +
        'birth month and year (the age is worked out each time), languages, interests, things to avoid, preferred episode length. ' +
        'Never store surnames, schools, addresses, photos or health details. Stored on this computer and read by this chat; the podcast search only gets search words and a country code. ' +
        'Pass profile_id to update (fields you leave out keep their values where it makes sense).',
      input: z.object({
        profile_id: ProfileId.optional(),
        nickname: z.string().min(1).max(40),
        birth_month: z.string().regex(/^\d{4}-\d{2}$/).describe('"YYYY-MM", e.g. "2021-04".'),
        languages: z.array(z.string().min(2).max(12)).min(1).max(5).describe('Languages the child listens in, e.g. ["he", "en"].'),
        interests: z.array(z.string().min(1).max(60)).max(20).describe('In the parent\'s words: "dinosaurs", "space", "חיות".'),
        avoid: z.array(z.string().min(1).max(60)).max(20).optional().describe('Topics to leave out, e.g. "scary", "war".'),
        max_episode_minutes: z.number().int().min(1).max(120).optional(),
        country: z.string().regex(/^[A-Z]{2}$/).optional().describe('Podcast store country for searches, e.g. "IL", "GB", "US".'),
        notes: z.string().max(300).optional().describe('A short note in the parent\'s words, e.g. "won\'t sit still for long stories".'),
      }),
      annotations: WRITE,
    },
    async ({ profile_id, nickname, birth_month, languages, interests, avoid, max_episode_minutes, country, notes }) => {
      const profile = await app.profiles.save(
        {
          nickname,
          birthMonth: birth_month,
          languages,
          interests,
          ...(avoid ? { avoid } : {}),
          ...(max_episode_minutes ? { maxEpisodeMinutes: max_episode_minutes } : {}),
          ...(country ? { country } : {}),
          ...(notes ? { notes } : {}),
        },
        profile_id,
      );
      return ok(`${profile_id ? 'Updated' : 'Saved'} ${profile.nickname}'s profile (stored on this computer).`, describeProfile(profile));
    },
  );

  defineTool(
    server,
    'list_child_profiles',
    {
      title: 'List child profiles',
      description: 'The children profiles saved on this computer, with their current ages.',
      input: z.object({}),
      annotations: READ_ONLY,
    },
    async () => {
      const profiles = await app.profiles.list();
      if (!profiles.length) return ok('No child profiles yet. save_child_profile creates one.');
      return ok(`${profiles.length} profile(s).`, profiles.map(describeProfile));
    },
  );

  defineTool(
    server,
    'delete_child_profile',
    {
      title: 'Delete a child profile',
      description: 'Permanently delete a child\'s profile and its suggestion history from this computer. Cards are not affected. Asks the parent to confirm.',
      input: z.object({ profile_id: ProfileId, confirm: z.boolean().optional() }),
      annotations: DESTRUCTIVE,
    },
    async ({ profile_id, confirm }, ctx) => {
      const profile = await app.profiles.get(profile_id);
      const decision = confirmAction(server, ctx, `Delete ${profile.nickname}'s profile and suggestion history from this computer?`, confirm);
      if (!decision.confirmed) return decision.result;
      await app.profiles.delete(profile_id);
      return ok(`Deleted ${profile.nickname}'s profile. Nothing about them is kept by this server any more.`);
    },
  );

  defineTool(
    server,
    'discover_content',
    {
      title: 'Find shows for a child',
      description:
        'Find podcasts that suit one child. Give `queries`: 3-8 short search phrases built from the child\'s interests, IN EACH OF THEIR LANGUAGES ' +
        '(e.g. ["dinosaurs for kids", "דינוזאורים לילדים", "סיפורים לילדים"]). Only these words are sent to the podcast search, never the name or age. ' +
        'Each show\'s real feed is checked: language, number of episodes, last episode, typical length, downloadable audio; explicit shows, ' +
        'things to avoid and shows already suggested are left out. Returns ranked candidates with plain notes. You still judge age-fit from ' +
        'the descriptions before proposing anything, and nothing is added to a card until the parent says yes.',
      input: z.object({
        profile_id: ProfileId,
        queries: z.array(z.string().min(2).max(80)).min(1).max(8),
        country: z.string().regex(/^[A-Z]{2}$/).optional().describe('Overrides the profile\'s store country for this search.'),
        limit: z.number().int().min(1).max(15).optional(),
      }),
      annotations: READ_ONLY,
    },
    async ({ profile_id, queries, country, limit }) => {
      const profile = await app.profiles.get(profile_id);
      const result = await discover(profile, queries, {
        search: app.podcastSearch,
        sourceOptions: app.sourceOptions,
        ...(country ? { country } : {}),
        limit: limit ?? 8,
      });
      for (const c of result.candidates) await app.profiles.record(profile_id, c.feedUrl, c.title, 'suggested');
      const { age } = describeProfile(profile);
      const summary =
        result.candidates.length === 0
          ? `Nothing new found for ${profile.nickname}. Try other words, the other language, or ask the parent where they usually find shows.`
          : `${result.candidates.length} show(s) for ${profile.nickname} (${age}), best first. Read each "about" and judge age-fit, then propose the good ones ` +
            'in a short table with WHY each suits this child. Record the parent\'s answers with record_suggestion.';
      return ok(summary, {
        candidates: result.candidates.map(({ score: _s, ...c }) => c),
        leftOut: result.rejected.slice(0, 15),
        searchedFor: result.queries,
      });
    },
  );

  defineTool(
    server,
    'record_suggestion',
    {
      title: 'Record the parent\'s answer to a suggestion',
      description: 'Remember whether the parent accepted or rejected a suggested show, so it is never suggested again.',
      input: z.object({
        profile_id: ProfileId,
        feed_url: z.string().min(4),
        title: z.string().min(1).max(200),
        decision: z.enum(['accepted', 'rejected']),
      }),
      annotations: WRITE,
    },
    async ({ profile_id, feed_url, title, decision }) => {
      await app.profiles.record(profile_id, feed_url, title, decision);
      return ok(`Noted: "${title}" ${decision}.`);
    },
  );
}

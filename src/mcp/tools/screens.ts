/** Tools only the screens call. Hosts keep them out of the model's tool list (`visibility: ["app"]`). */
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { UserFacingError } from '../../util/errors.js';
import { APP_ONLY } from '../apps.js';
import { ok } from '../respond.js';
import { defineTool, READ_ONLY, WRITE } from '../tool.js';
import { jobResult, jobView, startUpload, type UploadPlan } from '../uploads.js';
import { CardIdInput } from './shared.js';

const Grant = { token: z.string().min(20).max(64) };

export function registerScreenTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'approve_plan',
    {
      title: 'Approve an upload (screen only)',
      description: 'Used by the approval screen when the parent taps a button. Not for the assistant.',
      input: z.object({ plan_id: z.string().max(20), ...Grant, approve: z.boolean() }),
      annotations: WRITE,
      meta: APP_ONLY,
    },
    async ({ plan_id, token, approve }) => {
      const plan = await app.plans.use(plan_id, token, true);
      if (!approve) {
        await app.plans.settle(plan_id, { declined: true });
        return ok('The parent did not approve; nothing was uploaded.');
      }
      const job = await startUpload(app, plan);
      await app.plans.settle(plan_id, { jobId: job.jobId });
      return jobResult(job);
    },
  );

  defineTool(
    server,
    'upload_episodes',
    {
      title: 'Upload ticked episodes (screen only)',
      description: 'Used by the episode picker when the parent taps its button. Not for the assistant.',
      input: z.object({
        list_id: z.string().max(20),
        ...Grant,
        episodes: z.array(z.number().int().min(1)).min(1).max(100),
        title: z.string().min(1).max(140).optional(),
        card_id: CardIdInput.optional(),
      }),
      annotations: WRITE,
      meta: APP_ONLY,
    },
    async ({ list_id, token, episodes, title, card_id }) => {
      if (Boolean(title) === Boolean(card_id)) throw new UserFacingError('bad_choice', 'Choose a new card name or an existing card.');
      const list = await app.episodeLists.use(list_id, token, false);
      // Only episodes that were on the screen can be uploaded.
      const requests = episodes.map(n => {
        const episode = list[n];
        if (!episode) throw new UserFacingError('bad_choice', `Episode ${n} is not on that list.`);
        return { source: { url: episode.url }, title: episode.title };
      });
      const card = card_id ? await app.cards.get(card_id) : undefined;
      const plan: UploadPlan = card
        ? { kind: 'add', cardId: card.cardId, cardTitle: card.title, requests }
        : { kind: 'create', draft: { title: title!, content: { chapters: [] }, metadata: {} }, requests };
      await app.episodeLists.use(list_id, token, true); // one upload per list
      const job = await startUpload(app, plan);
      await app.episodeLists.settle(list_id, { jobId: job.jobId });
      return jobResult(job);
    },
  );

  defineTool(
    server,
    'open_sign_in',
    {
      title: 'Open the Yoto sign-in page (screen only)',
      description: 'Used by the sign-in screen when the parent taps its button. Not for the assistant.',
      input: z.object({ url: z.string().max(2000) }),
      annotations: WRITE,
      meta: APP_ONLY,
    },
    // The app's own built-in browser cannot return to this computer, so the computer's browser is used.
    async ({ url }) => {
      const asked = URL.canParse(url) ? new URL(url) : undefined;
      if (asked?.origin !== new URL(app.config.authBaseUrl).origin || asked.pathname !== '/authorize') {
        throw new UserFacingError('bad_link', 'Only the Yoto sign-in page can be opened.');
      }
      if (!(await app.openBrowser(asked.href))) throw new UserFacingError('no_browser', 'No browser could be opened on this computer.');
      return ok('The Yoto sign-in page was opened in the browser.');
    },
  );

  defineTool(
    server,
    'screen_state',
    {
      title: 'What happened on a screen (screen only)',
      description: 'Used by a screen that is shown again, to see whether its button was already used. Not for the assistant.',
      input: z.object({ kind: z.enum(['upload', 'episodes']), id: z.string().max(20), ...Grant }),
      annotations: READ_ONLY,
      meta: APP_ONLY,
    },
    async ({ kind, id, token }) => {
      const was = await (kind === 'upload' ? app.plans : app.episodeLists).state(id, token);
      const job = was.state === 'used' && was.jobId ? await app.jobs.get(was.jobId) : undefined;
      const state = was.state === 'used' && was.declined ? 'declined' : was.state;
      return { ...ok(`Screen state: ${state}.`), structuredContent: { state, ...(job ? { job: jobView(job) } : {}) } };
    },
  );
}

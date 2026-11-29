import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { McpServer } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';

import type { App } from '../app.js';
import { log } from '../util/log.js';
import { registerViews } from './apps.js';
import { registerAccountTools } from './tools/account.js';
import { registerArtTools } from './tools/art.js';
import { registerBackupTools } from './tools/backups.js';
import { registerCardTools } from './tools/cards.js';
import { registerFeedTools } from './tools/feeds.js';
import { registerLabelTools } from './tools/labels.js';
import { registerPlayerTools } from './tools/players.js';
import { registerPodcastTools } from './tools/podcasts.js';
import { registerProfileTools } from './tools/profiles.js';
import { registerScreenTools } from './tools/screens.js';
import { registerTrackTools } from './tools/tracks.js';
import { registerYoutubeTools } from './tools/youtube.js';

export const SERVER_INFO = { name: 'yoto-cards', title: 'Yoto Cards (independent)', version: '0.3.0' } as const;

/**
 * The essentials every agent reads, including ones that never load skills.
 * The full playbooks live in the `yoto-cards` skill.
 */
export const INSTRUCTIONS = `Builds and edits Yoto Make Your Own cards for a family. Independent tool that works with Yoto; not made by Yoto.

Rules:
- Reply in the parent's language; keep track and card titles in the content's own language.
- Before creating a card or adding tracks, show the parent the planned track list (number, title, length, source) and wait for their OK. Exception: when a result says this app shows an approval screen, call the tool straight away; the screen is the plan and the approval, so do not ask twice.
- Uploads run as background jobs: create_card/add_tracks return a job; follow up with get_job until it is done, then report which tracks were added and which failed and why.
- One card holds at most 100 tracks and 5 hours (500 MB); one track at most 60 minutes (100 MB). Plan splits before uploading.
- Every change is backed up automatically; list_backups and restore_card undo mistakes.
- Destructive actions (delete_card, remove_tracks, restore_card, replacing a cover) ask the parent to confirm. Never set confirm: true unless the parent clearly agreed in this conversation.
- Use audio the family owns or that is published for download (podcast feeds, the creator's own files, open archives). YouTube links work locally only for audio the family has the right to use (their own, Creative Commons, or with permission); the parent confirms this.
- Child profiles hold as little as possible (nickname, birth month and year, languages, interests) and are stored on this computer (you read them, the podcast search never gets name or age); never store surnames, schools or other identifying details.
- Some apps show screens (upload approval, episode, cover and icon pickers, card editor). When a tool says the parent is choosing or approving on screen, wait for them; do not repeat the call or do it yourself. You may not hear what they tapped, so check with get_card or list_jobs before saying whether it was done.
- After changes, remind the parent to sync the player if they do not see them.
If the yoto-cards skill is available, load it for the step-by-step workflows.`;

let skillCatalog: Promise<SkillCatalog | undefined> | undefined;

function skillsDir(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [join(here, '..', '..', 'skills'), join(here, '..', 'skills')]) {
    if (existsSync(join(candidate, 'yoto-cards', 'SKILL.md'))) return candidate;
  }
  return undefined;
}

/** Loads the skill folder once per process; a broken skill never stops the tools from working. */
export function loadSkillCatalog(): Promise<SkillCatalog | undefined> {
  skillCatalog ??= (async () => {
    const dir = skillsDir();
    if (!dir) {
      log.warn('skills folder not found; serving tools only');
      return undefined;
    }
    try {
      return await loadSkills(dir);
    } catch (error) {
      log.warn('could not load skills; serving tools only', { error: String(error) });
      return undefined;
    }
  })();
  return skillCatalog;
}

export function buildServer(app: App, skills?: SkillCatalog): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  registerAccountTools(server, app);
  registerCardTools(server, app);
  registerTrackTools(server, app);
  registerArtTools(server, app);
  registerViews(server);
  registerScreenTools(server, app);
  registerFeedTools(server, app);
  if (app.config.allowYoutube) registerYoutubeTools(server, app);
  registerPodcastTools(server, app);
  registerLabelTools(server, app);
  registerProfileTools(server, app);
  if (app.config.playerControl) registerPlayerTools(server, app);
  registerBackupTools(server, app);
  skills?.attach(server);
  return server;
}

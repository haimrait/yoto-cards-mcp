import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { setTrackIcon } from '../../cards/edit.js';
import { normalizeIconRef, searchIcons } from '../../cards/icons.js';
import { prepareImage } from '../../media/source.js';
import { mapLimit } from '../../util/async.js';
import { UserFacingError } from '../../util/errors.js';
import { COVER_TYPES } from '../../yoto/types.js';
import { confirmAction } from '../confirm.js';
import { ok } from '../respond.js';
import { defineTool, READ_ONLY, WRITE } from '../tool.js';
import { CardIdInput } from './shared.js';

const ImageInput = {
  image_url: z.string().optional().describe('Link to a PNG, JPEG, GIF or WebP image.'),
  image_path: z.string().optional().describe('Absolute path to an image on the computer running this server (local use only).'),
};

function imageSource(input: { image_url?: string; image_path?: string }, what: string) {
  if (Boolean(input.image_url) === Boolean(input.image_path)) {
    throw new UserFacingError('bad_image', `${what}: give exactly one of image_url or image_path.`);
  }
  return input.image_url ? { url: input.image_url } : { path: input.image_path! };
}

export function registerArtTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'search_icons',
    {
      title: 'Find track icons',
      description:
        'Search Yoto\'s library of ready-made 16x16 pixel icons by English keywords (e.g. "dinosaur", "moon star", "train"). ' +
        'Returns "yoto:#…" values to use as a track\'s icon. Search with a few different words per track when the first gives nothing good.',
      input: z.object({ query: z.string().min(1).max(100), limit: z.number().int().min(1).max(40).optional() }),
      annotations: READ_ONLY,
    },
    async ({ query, limit }) => {
      const matches = searchIcons(await app.client.listPublicIcons(), query, limit ?? 12);
      if (matches.length === 0) return ok(`No Yoto icons match "${query}". Try simpler or related English words.`);
      return ok(`${matches.length} icon(s) for "${query}", best first.`, matches.map(({ score: _s, ...m }) => m));
    },
  );

  defineTool(
    server,
    'set_track_icons',
    {
      title: 'Set track icons',
      description:
        'Give tracks their 16x16 player icons, all in one change. For each track pass either `icon` (a "yoto:#…" value from search_icons) or an image to upload ' +
        '(Yoto shrinks it to 16x16; simple, bold pixel art reads best). A backup is kept.',
      input: z.object({
        card_id: CardIdInput,
        icons: z
          .array(z.object({ track: z.number().int().min(1).max(100), icon: z.string().optional(), ...ImageInput }))
          .min(1)
          .max(100),
      }),
      annotations: WRITE,
    },
    async ({ card_id, icons }) => {
      const resolved = await mapLimit(icons, 3, async entry => {
        const given = [entry.icon, entry.image_url, entry.image_path].filter(Boolean).length;
        if (given !== 1) throw new UserFacingError('bad_icon', `Track ${entry.track}: give exactly one of icon, image_url or image_path.`);
        if (entry.icon) {
          const ref = normalizeIconRef(entry.icon);
          if (!ref) throw new UserFacingError('bad_icon', `Track ${entry.track}: "${entry.icon}" is not a "yoto:#…" icon reference.`);
          return { track: entry.track, ref };
        }
        const image = await prepareImage(imageSource(entry, `Track ${entry.track}`), app.sourceOptions);
        return { track: entry.track, ref: await app.client.uploadIcon(image.blob, image.filename) };
      });
      const { card, backup } = await app.cards.update(card_id, `before setting ${resolved.length} icon(s)`, current =>
        resolved.reduce((c, { track, ref }) => setTrackIcon(c, track, ref), current),
      );
      return ok(`Set ${resolved.length} icon(s) on "${card.title}". The parent may need to sync the player.`, { backupId: backup.backupId, icons: resolved });
    },
  );

  defineTool(
    server,
    'set_cover',
    {
      title: 'Set card cover',
      description:
        'Upload an image as the card\'s cover in the Yoto app (portrait, about 638x1011 for most cards; Yoto crops to fit). ' +
        'If the card already has a cover, the parent is asked to confirm replacing it; the old one stays in the backup.',
      input: z.object({
        card_id: CardIdInput,
        ...ImageInput,
        cover_type: z.enum(COVER_TYPES).optional().describe('Shapes the crop: "default" (portrait), "podcast"/"radio" (square), "myo".'),
        confirm: z.boolean().optional().describe('Only set true after the parent explicitly agreed to replace the existing cover.'),
      }),
      annotations: WRITE,
    },
    async ({ card_id, image_url, image_path, cover_type, confirm }, ctx) => {
      const source = imageSource({ image_url, image_path }, 'Cover');
      const card = await app.cards.get(card_id);
      if (card.metadata.cover?.imageL) {
        const decision = confirmAction(server, ctx, `Replace the current cover of "${card.title}"? The old cover is kept in a backup.`, confirm);
        if (!decision.confirmed) return decision.result;
      }
      const image = await prepareImage(source, app.sourceOptions);
      const coverUrl = await app.client.uploadCover({ image: image.blob, filename: image.filename }, cover_type ?? 'default');
      const { backup } = await app.cards.update(card_id, 'before changing the cover', current => ({
        ...current,
        metadata: { ...current.metadata, cover: { ...current.metadata.cover, imageL: coverUrl } },
      }));
      return ok(`New cover set on "${card.title}".`, { coverUrl, backupId: backup.backupId });
    },
  );
}

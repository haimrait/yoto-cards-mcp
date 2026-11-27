import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { setTrackIcon } from '../../cards/edit.js';
import { normalizeIconRef, searchIcons } from '../../cards/icons.js';
import { DRAFT_PREFIX } from '../../icons/drafts.js';
import { emojiToIcon } from '../../icons/emoji.js';
import { gridFromImage, iconPng, previewSheet, renderGrid } from '../../icons/grid.js';
import { prepareImage } from '../../media/source.js';
import { mapLimit } from '../../util/async.js';
import { UserFacingError } from '../../util/errors.js';
import { COVER_TYPES } from '../../yoto/types.js';
import { confirmAction } from '../confirm.js';
import { ok, okWithImage } from '../respond.js';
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
    'make_icon',
    {
      title: 'Make a pixel icon',
      description:
        'Make a 16x16 pixel icon when search_icons has nothing fitting, and SEE it before using it. Either:\n' +
        '- `emoji`: one or more emoji (e.g. ["🦖", "🦕"]) turned into crisp pixel art; several give numbered options to pick from; or\n' +
        '- `grid` + `palette`: draw it yourself, 16 rows of 16 characters, each a palette key ("A": "#2e7d32"), "." for transparent.\n' +
        'Returns a preview image, a "draft:…" reference for set_track_icons, and each icon as an editable grid: to tweak one ' +
        '(recolour, add a detail), edit its grid and call make_icon again. Bold shapes, few colours and a clear outline read best on the player.',
      input: z.object({
        emoji: z.array(z.string().min(1).max(32)).min(1).max(6).optional(),
        grid: z.array(z.string()).optional().describe('Exactly 16 strings of 16 characters each.'),
        palette: z.record(z.string(), z.string()).optional().describe('Map of grid character to colour, e.g. {"A": "#ff8800"}.'),
      }),
      annotations: READ_ONLY,
    },
    async ({ emoji, grid, palette }) => {
      if (Boolean(emoji?.length) === Boolean(grid)) throw new UserFacingError('bad_icon', 'Give either emoji or grid (with palette), not both.');
      const made: { icon: ReturnType<typeof renderGrid>; source: string }[] = [];
      if (grid) {
        made.push({ icon: renderGrid({ rows: grid, palette: palette ?? {} }), source: 'drawn grid' });
      } else {
        for (const e of emoji!) made.push({ icon: await emojiToIcon(e, app.emojiSource), source: `emoji ${e}` });
      }
      const options = [];
      for (const [i, { icon, source }] of made.entries()) {
        const draft = await app.iconDrafts.save(icon, source);
        options.push({ option: i + 1, icon: `draft:${draft.draftId}`, source, ...gridFromImage(icon) });
      }
      const summary =
        options.length === 1
          ? `Icon ready (${options[0]!.source}). Look at the preview; if it reads well at this size, use "${options[0]!.icon}" in set_track_icons.`
          : `${options.length} icon options, numbered in the preview. Show them to the parent or pick the clearest, then use its "draft:…" value in set_track_icons.`;
      return okWithImage(summary, previewSheet(made.map(m => m.icon)), options);
    },
  );

  defineTool(
    server,
    'set_track_icons',
    {
      title: 'Set track icons',
      description:
        'Give tracks their 16x16 player icons, all in one change. For each track pass exactly one of: `icon` (a "yoto:#…" value from ' +
        'search_icons or a "draft:…" value from make_icon), `emoji` (turned into a pixel icon directly, without a preview), or an image to upload ' +
        '(Yoto shrinks it to 16x16; simple, bold pictures read best). A backup is kept.',
      input: z.object({
        card_id: CardIdInput,
        icons: z
          .array(
            z.object({
              track: z.number().int().min(1).max(100),
              icon: z.string().optional(),
              emoji: z.string().min(1).max(32).optional(),
              ...ImageInput,
            }),
          )
          .min(1)
          .max(100),
      }),
      annotations: WRITE,
    },
    async ({ card_id, icons }) => {
      const resolved = await mapLimit(icons, 3, async entry => {
        const given = [entry.icon, entry.emoji, entry.image_url, entry.image_path].filter(Boolean).length;
        if (given !== 1) throw new UserFacingError('bad_icon', `Track ${entry.track}: give exactly one of icon, emoji, image_url or image_path.`);
        if (entry.icon?.startsWith(DRAFT_PREFIX)) {
          const draft = await app.iconDrafts.get(entry.icon);
          const png = new Blob([new Uint8Array(Buffer.from(draft.pngBase64, 'base64'))], { type: 'image/png' });
          return { track: entry.track, ref: await app.client.uploadIcon(png, `icon-${draft.draftId}.png`) };
        }
        if (entry.icon) {
          const ref = normalizeIconRef(entry.icon);
          if (!ref) throw new UserFacingError('bad_icon', `Track ${entry.track}: "${entry.icon}" is not a "yoto:#…" or "draft:…" icon reference.`);
          return { track: entry.track, ref };
        }
        if (entry.emoji) {
          const icon = await emojiToIcon(entry.emoji, app.emojiSource);
          const png = new Blob([new Uint8Array(iconPng(icon))], { type: 'image/png' });
          return { track: entry.track, ref: await app.client.uploadIcon(png, 'emoji-icon.png') };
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

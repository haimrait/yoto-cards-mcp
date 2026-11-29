import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { setTrackIcon } from '../../cards/edit.js';
import { normalizeIconRef, searchIcons } from '../../cards/icons.js';
import { COVER_STYLES, COVER_PREVIEW, coverPreview, renderCovers } from '../../covers/design.js';
import { MAX_DRAWING_CHARS, readDrawing } from '../../covers/drawing.js';
import { DRAFT_PREFIX } from '../../icons/drafts.js';
import { emojiToIcon } from '../../icons/emoji.js';
import { encodeGif } from '../../icons/gif.js';
import { gridFromImage, iconPixels, iconPng, motionSheet, previewSheet, renderGrid } from '../../icons/grid.js';
import type { Rgba } from '../../icons/png.js';
import { animate, MOTION_HELP, MOTIONS } from '../../icons/motion.js';
import { prepareImage } from '../../media/source.js';
import { mapLimit } from '../../util/async.js';
import { UserFacingError } from '../../util/errors.js';
import { COVER_TYPES } from '../../yoto/types.js';
import { forView, supportsApps, viewMeta } from '../apps.js';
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
    'choose_icon',
    {
      title: 'Choose a track icon on screen',
      description:
        'Show the parent several icons for one track to tap: Yoto library matches for `query` (English words) and/or pixel art made from ' +
        '`emoji`. Use it when the parent wants to choose; otherwise pick with search_icons / make_icon and use set_track_icons. In apps ' +
        'without screens it returns a numbered preview to show in chat.',
      input: z.object({
        card_id: CardIdInput,
        track: z.number().int().min(1).max(100),
        query: z.string().min(1).max(100).optional(),
        emoji: z.array(z.string().min(1).max(32)).min(1).max(6).optional(),
      }),
      annotations: READ_ONLY,
      meta: viewMeta('icons'),
    },
    async ({ card_id, track, query, emoji }, ctx) => {
      if (!query && !emoji?.length) throw new UserFacingError('bad_icon', 'Give query (English words), emoji, or both.');
      const card = await app.cards.get(card_id);
      const chapter = card.content.chapters[track - 1];
      if (!chapter) throw new UserFacingError('bad_track_number', `"${card.title}" has no track ${track}.`);
      const options: { icon: string; label: string; image: Rgba }[] = [];
      for (const e of emoji ?? []) {
        const image = await emojiToIcon(e, app.emojiSource);
        const draft = await app.iconDrafts.save(image, `emoji ${e}`);
        options.push({ icon: `draft:${draft.draftId}`, label: `Pixel ${e}`, image });
      }
      if (query) {
        const matches = searchIcons(await app.client.listPublicIcons(), query, 12 - options.length);
        const found = await mapLimit(matches, 4, async match => {
          if (!match.previewUrl) return undefined;
          try {
            const picture = await prepareImage({ url: match.previewUrl }, app.sourceOptions);
            return { icon: match.icon, label: match.title || 'icon', image: iconPixels(new Uint8Array(await picture.blob.arrayBuffer()), picture.blob.type) };
          } catch {
            return undefined; // an icon whose picture cannot be read is left out
          }
        });
        options.push(...found.filter((f): f is NonNullable<typeof f> => Boolean(f)));
      }
      if (!options.length) return ok(`No icons to show for "${query}". Try simpler English words, or emoji.`);
      const screen = supportsApps(server, ctx);
      const result = okWithImage(
        `${options.length} icon(s) for track ${track} "${chapter.title}", numbered in the preview. ` +
          (screen ? 'The parent can tap one on screen; wait for them.' : 'Show them and use the chosen value with set_track_icons.'),
        previewSheet(options.map(o => o.image)),
        options.map((o, i) => ({ option: i + 1, icon: o.icon, label: o.label })),
      );
      return forView(server, ctx, result, () => ({
        view: 'icons',
        cardId: card_id,
        track,
        trackTitle: chapter.title,
        options: options.map(o => ({ icon: o.icon, label: o.label, ...gridFromImage(o.image) })),
      }));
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
        '(recolour, add a detail), edit its grid and call make_icon again. Bold shapes, few colours and a clear outline read best on the player.\n' +
        'Add `motion` for an animated icon the player plays on a loop (the preview then shows every frame in a row): ' +
        Object.entries(MOTION_HELP).map(([m, h]) => `${m}: ${h}`).join('; ') + '. Keep animation for a few special tracks; most icons are best still.',
      input: z.object({
        emoji: z.array(z.string().min(1).max(32)).min(1).max(6).optional(),
        grid: z.array(z.string()).optional().describe('Exactly 16 strings of 16 characters each.'),
        palette: z.record(z.string(), z.string()).optional().describe('Map of grid character to colour, e.g. {"A": "#ff8800"}.'),
        motion: z.enum(MOTIONS).optional(),
      }),
      annotations: READ_ONLY,
    },
    async ({ emoji, grid, palette, motion }) => {
      if (Boolean(emoji?.length) === Boolean(grid)) throw new UserFacingError('bad_icon', 'Give either emoji or grid (with palette), not both.');
      const made: { icon: ReturnType<typeof renderGrid>; source: string }[] = [];
      if (grid) {
        made.push({ icon: renderGrid({ rows: grid, palette: palette ?? {} }), source: 'drawn grid' });
      } else {
        for (const e of emoji!) made.push({ icon: await emojiToIcon(e, app.emojiSource), source: `emoji ${e}` });
      }
      const options = [];
      const strips: ReturnType<typeof renderGrid>[][] = [];
      for (const [i, { icon, source }] of made.entries()) {
        let draft;
        if (motion) {
          const frames = animate(icon, motion);
          strips.push(frames.map(f => f.image));
          draft = await app.iconDrafts.saveAnimated(encodeGif(frames), `${source}, ${motion}`);
        } else {
          draft = await app.iconDrafts.save(icon, source);
        }
        options.push({ option: i + 1, icon: `draft:${draft.draftId}`, source: draft.source, ...(motion ? { frames: strips.at(-1)!.length } : {}), ...gridFromImage(icon) });
      }
      const what = motion ? `animated icon (${motion}); the preview shows its frames left to right` : 'icon';
      const summary =
        options.length === 1
          ? `${what[0]!.toUpperCase()}${what.slice(1)} ready (${options[0]!.source}). Look at the preview; if it reads well at this size, use "${options[0]!.icon}" in set_track_icons.`
          : `${options.length} ${motion ? 'animated ' : ''}icon options, numbered in the preview. Show them to the parent or pick the clearest, then use its "draft:…" value in set_track_icons.`;
      return okWithImage(summary, motion ? motionSheet(strips) : previewSheet(made.map(m => m.icon)), options);
    },
  );

  defineTool(
    server,
    'set_track_icons',
    {
      title: 'Set track icons',
      description:
        'Give tracks their 16x16 player icons, all in one change. For each track pass exactly one of: `icon` (a "yoto:#…" value from ' +
        'search_icons or a "draft:…" value from make_icon, still or animated), `emoji` (turned into a pixel icon directly, without a preview; ' +
        'add `motion` to animate it), or an image to upload ' +
        '(Yoto shrinks it to 16x16; simple, bold pictures read best). A backup is kept.',
      input: z.object({
        card_id: CardIdInput,
        icons: z
          .array(
            z.object({
              track: z.number().int().min(1).max(100),
              icon: z.string().optional(),
              emoji: z.string().min(1).max(32).optional(),
              motion: z.enum(MOTIONS).optional().describe('With `emoji`: animate it (see make_icon).'),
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
          const animated = draft.mimeType === 'image/gif';
          const blob = new Blob([draft.bytes as Uint8Array<ArrayBuffer>], { type: draft.mimeType });
          return {
            track: entry.track,
            ref: await app.client.uploadIcon(blob, `icon-${draft.draftId}.${animated ? 'gif' : 'png'}`, { autoConvert: !animated }),
          };
        }
        if (entry.icon) {
          const ref = normalizeIconRef(entry.icon);
          if (!ref) throw new UserFacingError('bad_icon', `Track ${entry.track}: "${entry.icon}" is not a "yoto:#…" or "draft:…" icon reference.`);
          return { track: entry.track, ref };
        }
        if (entry.emoji) {
          const icon = await emojiToIcon(entry.emoji, app.emojiSource);
          if (entry.motion) {
            const gif = new Blob([encodeGif(animate(icon, entry.motion)) as Uint8Array<ArrayBuffer>], { type: 'image/gif' });
            return { track: entry.track, ref: await app.client.uploadIcon(gif, 'emoji-icon.gif', { autoConvert: false }) };
          }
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
    'design_cover',
    {
      title: 'Design cover options',
      description:
        'Design up to four cover options for a card and SEE them before anything is uploaded. Make them special with `drawings`: ' +
        'pictures YOU draw as SVG from what the parent asked for, or from what happens in the content (characters, places, objects), each a ' +
        'genuinely different idea and composition. Canvas viewBox="0 0 638 1011": fill all of it with a background, make the main character big, ' +
        'use flat layered shapes and a few gradients, and leave the top third (or the bottom third with title_at "bottom") calm, because the ' +
        'title is placed there for you; never draw letters. Remaining options are ready-made layouts (poster, framed, playful, arch) built ' +
        'around the show\'s own artwork (pass its image, e.g. from read_feed) or a `hero_emoji`, with emoji decorations. ' +
        'Titles are plain readable text, Hebrew and other right-to-left text included. Returns one numbered preview and a "cover:…" value per ' +
        'option for set_cover. Look at the preview, redraw anything that came out badly, then let the parent pick a number.',
      input: z.object({
        title: z.string().min(1).max(80).describe('Usually the card title, in the content\'s own language.'),
        subtitle: z.string().max(80).optional().describe('Optional second line, e.g. "Season 1" or "Episodes 1-16". Keep it in one language.'),
        artwork_url: z.string().optional().describe('Link to the show\'s own picture (podcast or album art).'),
        artwork_path: z.string().optional().describe('Absolute path to a picture on this computer (local use only).'),
        hero_emoji: z.string().max(32).optional().describe('Main picture when there is no artwork, e.g. "🦖".'),
        decorations: z.array(z.string().max(32)).max(6).optional().describe('Up to 6 emoji for things that happen in the content, e.g. ["🐙", "🌊", "⭐"].'),
        drawings: z
          .array(
            z.object({
              svg: z.string().max(MAX_DRAWING_CHARS).describe('One <svg viewBox="0 0 638 1011"> of shapes, groups and gradients; no text, images or style.'),
              idea: z.string().min(1).max(40).describe('A few words in the parent\'s language, shown under the option, e.g. "Octopus astronaut".'),
              title_at: z.enum(['top', 'bottom']).optional().describe('Where the title goes (default top).'),
            }),
          )
          .min(1)
          .max(4)
          .optional()
          .describe('Pictures you drew for this card; up to four.'),
        styles: z.array(z.enum(COVER_STYLES)).min(1).max(4).optional().describe('Which ready-made layouts to add (default: as many as are needed to show four options).'),
        accent_color: z.string().optional().describe('Override the main colour, e.g. "#7b1fa2".'),
        card_id: CardIdInput.optional().describe('The card the cover is for, if it exists. Lets apps with a cover picker set the chosen one in one tap.'),
      }),
      annotations: READ_ONLY,
      meta: viewMeta('cover-picker'),
    },
    async ({ title, subtitle, artwork_url, artwork_path, hero_emoji, decorations, drawings, styles, accent_color, card_id }, ctx) => {
      const card = card_id ? await app.cards.get(card_id) : undefined;
      let artwork: { bytes: Uint8Array; mimeType: string } | undefined;
      if (artwork_url || artwork_path) {
        const image = await prepareImage(imageSource({ image_url: artwork_url, image_path: artwork_path }, 'Artwork'), app.sourceOptions);
        artwork = { bytes: new Uint8Array(await image.blob.arrayBuffer()), mimeType: image.blob.type };
      }
      const covers = await renderCovers(
        {
          title,
          ...(subtitle ? { subtitle } : {}),
          ...(artwork ? { artwork } : {}),
          ...(hero_emoji ? { heroEmoji: hero_emoji } : {}),
          ...(decorations ? { decorations } : {}),
          ...(accent_color ? { colors: { accent: accent_color } } : {}),
        },
        (styles ?? COVER_STYLES).slice(0, 4 - (drawings?.length ?? 0)),
        app.emojiSource,
        (drawings ?? []).map(d => ({ drawing: readDrawing(d.svg), idea: d.idea, titleAt: d.title_at })),
      );
      const options = [];
      const picker = supportsApps(server, ctx);
      for (const [i, cover] of covers.entries()) {
        const draft = await app.coverDrafts.save(cover.png, cover.style, title);
        options.push({ option: i + 1, style: cover.style, ...(cover.idea ? { idea: cover.idea } : {}), cover: `cover:${draft.draftId}` });
      }
      const summary =
        `${options.length} cover option(s), numbered in the preview. Check that the title reads clearly and the picture is right, ` +
        'show the parent, and pass the chosen "cover:…" value to set_cover.' +
        (artwork || drawings ? '' : ' (No artwork or drawings were given: covers use emoji. Drawing the content yourself, or the show\'s own picture, looks better.)');
      const result = okWithImage(
        picker ? `${summary} The parent can also tap a cover in the picker shown with this result.` : summary,
        Buffer.from(coverPreview(covers)),
        options,
      );
      if (!picker) return result;
      // The view cuts each cover out of the preview image above, so no pictures are sent twice.
      return {
        ...result,
        structuredContent: {
          ...(card ? { cardId: card.cardId, cardTitle: card.title, hasCover: Boolean(card.metadata.cover?.imageL) } : {}),
          preview: COVER_PREVIEW,
          options,
        },
      };
    },
  );

  defineTool(
    server,
    'set_cover',
    {
      title: 'Set card cover',
      description:
        'Set the card\'s cover in the Yoto app: either `cover` (a "cover:…" value from design_cover) or an image to upload ' +
        '(portrait, about 638x1011 for most cards; Yoto crops to fit). ' +
        'If the card already has a cover, the parent is asked to confirm replacing it; the old one stays in the backup.',
      input: z.object({
        card_id: CardIdInput,
        cover: z.string().optional().describe('A "cover:…" value from design_cover.'),
        ...ImageInput,
        cover_type: z.enum(COVER_TYPES).optional().describe('Shapes the crop: "default" (portrait), "podcast"/"radio" (square), "myo".'),
        confirm: z.boolean().optional().describe('Only set true after the parent explicitly agreed to replace the existing cover.'),
      }),
      annotations: WRITE,
    },
    async ({ card_id, cover, image_url, image_path, cover_type, confirm }, ctx) => {
      if ([cover, image_url, image_path].filter(Boolean).length !== 1) {
        throw new UserFacingError('bad_cover', 'Give exactly one of cover, image_url or image_path.');
      }
      const draft = cover ? await app.coverDrafts.get(cover) : undefined;
      const card = await app.cards.get(card_id);
      if (card.metadata.cover?.imageL) {
        const decision = confirmAction(server, ctx, `Replace the current cover of "${card.title}"? The old cover is kept in a backup.`, confirm);
        if (!decision.confirmed) return decision.result;
      }
      const image = draft
        ? { blob: new Blob([new Uint8Array(Buffer.from(draft.pngBase64, 'base64'))], { type: 'image/png' }), filename: `cover-${draft.draftId}.png` }
        : await prepareImage(imageSource({ image_url, image_path }, 'Cover'), app.sourceOptions);
      const coverUrl = await app.client.uploadCover({ image: image.blob, filename: image.filename }, cover_type ?? 'default');
      const { backup } = await app.cards.update(card_id, 'before changing the cover', current => ({
        ...current,
        metadata: { ...current.metadata, cover: { ...current.metadata.cover, imageL: coverUrl } },
      }));
      return ok(`New cover set on "${card.title}".`, { coverUrl, backupId: backup.backupId });
    },
  );
}

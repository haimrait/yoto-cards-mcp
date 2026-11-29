import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { type LabelArt, labelsPdf, labelsPreview, PAPERS, trackListArt } from '../../labels/labels.js';
import { prepareImage } from '../../media/source.js';
import { UserFacingError } from '../../util/errors.js';
import { okWithImage } from '../respond.js';
import { defineTool, WRITE } from '../tool.js';
import { CardIdInput } from './shared.js';

const MAX_LABELS = 90;

function defaultOutput(app: App): string {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const downloads = join(homedir(), 'Downloads');
  return join(existsSync(downloads) ? downloads : join(app.config.dataDir, 'labels'), `yoto-labels-${stamp}.pdf`);
}

export function registerLabelTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'make_labels',
    {
      title: 'Print card stickers',
      description:
        'Make a PDF of stickers for the physical cards at real card size (52 x 83.6 mm, 1 mm inside the 54 x 85.6 mm card so it is forgiving ' +
        'to stick; size "exact" for full size), rounded corners, a grey line to cut along, 11 per A4 sheet (10 per US Letter). ' +
        'Per label give `card_id` (uses that card\'s cover in Yoto), `cover` (a "cover:…" design from design_cover) or an image, and optional `copies`. ' +
        'With `card_id`, `face` "track_list" makes a sticker for the back of the card listing its tracks, and "both" makes front and back. ' +
        'A half-used sticker sheet can be printed on again: pass `skip`, the number of places already used. ' +
        'Returns a picture of the first page and where the PDF was saved (local use). Tell the parent to print at 100% / "Actual size".',
      input: z.object({
        labels: z
          .array(
            z.object({
              card_id: CardIdInput.optional(),
              cover: z.string().optional(),
              image_url: z.string().optional(),
              image_path: z.string().optional(),
              copies: z.number().int().min(1).max(11).optional(),
              face: z.enum(['cover', 'track_list', 'both']).optional().describe('Front (default), the list of tracks for the back, or both. The list needs card_id.'),
            }),
          )
          .min(1)
          .max(MAX_LABELS),
        size: z.enum(['sticker', 'exact']).optional(),
        paper: z.enum(['a4', 'letter']).optional().describe('Sticker paper (default a4; letter in the US and Canada).'),
        skip: z.number().int().min(0).max(10).optional().describe('Places already used on the sticker sheet in the printer, counted in printing order.'),
        output_path: z.string().optional().describe('Absolute path for the PDF (default: the Downloads folder).'),
      }),
      annotations: WRITE,
    },
    async ({ labels, size, paper = 'a4', skip = 0, output_path }) => {
      if (!app.config.allowLocalFiles) {
        throw new UserFacingError('local_files_disabled', 'This server cannot save files on this computer, so it cannot make a PDF here.');
      }
      const target = output_path ?? defaultOutput(app);
      if (!isAbsolute(target) || !target.toLowerCase().endsWith('.pdf')) {
        throw new UserFacingError('bad_path', 'output_path must be an absolute path ending in .pdf.');
      }
      if (existsSync(target)) throw new UserFacingError('file_exists', `${target} already exists; pick another name.`);

      const arts: LabelArt[] = [];
      for (const [i, entry] of labels.entries()) {
        const given = [entry.card_id, entry.cover, entry.image_url, entry.image_path].filter(Boolean).length;
        if (given !== 1) throw new UserFacingError('bad_label', `Label ${i + 1}: give exactly one of card_id, cover, image_url or image_path.`);
        const face = entry.face ?? 'cover';
        if (face !== 'cover' && !entry.card_id) throw new UserFacingError('bad_label', `Label ${i + 1}: a track list needs card_id.`);
        const card = entry.card_id ? await app.cards.get(entry.card_id) : undefined;
        const faces: LabelArt[] = [];
        if (face !== 'track_list') {
          if (entry.cover) {
            const draft = await app.coverDrafts.get(entry.cover);
            faces.push({ bytes: new Uint8Array(Buffer.from(draft.pngBase64, 'base64')), mimeType: 'image/png', name: draft.title });
          } else {
            const url = card?.metadata.cover?.imageL;
            if (card && !url) {
              throw new UserFacingError('no_cover', `"${card.title}" has no cover yet, so there is nothing to print.`, 'Design one with design_cover and set it with set_cover, or pass the design as `cover`.');
            }
            const image = await prepareImage(url ? { url } : entry.image_url ? { url: entry.image_url } : { path: entry.image_path! }, app.sourceOptions);
            faces.push({ bytes: new Uint8Array(await image.blob.arrayBuffer()), mimeType: image.blob.type, name: card?.title ?? image.filename });
          }
        }
        if (face !== 'cover' && card) faces.push(trackListArt(card.title, card.content.chapters.map((c, n) => c.title || `Track ${n + 1}`)));
        for (let c = 0; c < (entry.copies ?? 1); c++) arts.push(...faces);
      }
      if (arts.length > MAX_LABELS) throw new UserFacingError('too_many_labels', `That is ${arts.length} labels; make at most ${MAX_LABELS} at a time.`);

      const sheet = { paper, skip };
      const { pdf, pages, layout, nextSkip } = await labelsPdf(arts, size ?? 'sticker', sheet);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, pdf, { flag: 'wx' });
      const free = nextSkip ? layout.perPage - nextSkip : 0;
      return okWithImage(
        `Saved ${arts.length} label(s) on ${pages} ${PAPERS[paper].name} page(s) to ${target}. Print at 100% ("Actual size", not "Fit to page") on sticker paper ` +
          '(matte is easiest), then cut along the grey lines.' +
          (free ? ` ${free} more label(s) would fit on the last page: keep that sheet, and next time pass skip: ${nextSkip} to print on what is left.` : ''),
        Buffer.from(labelsPreview(arts, size ?? 'sticker', sheet)),
        { pdfPath: target, pages, labels: arts.length, labelSizeMm: `${layout.width} x ${layout.height}`, perPage: layout.perPage, ...(nextSkip ? { nextSkip } : {}) },
      );
    },
  );
}

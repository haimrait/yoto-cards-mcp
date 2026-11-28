import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { type LabelArt, labelsPdf, labelsPreview } from '../../labels/labels.js';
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
        'Make an A4 PDF of stickers for the physical cards: each label is the card\'s cover at real card size (52 x 83.6 mm, 1 mm inside the ' +
        '54 x 85.6 mm card so it is forgiving to stick; size "exact" for full size), rounded corners, a thin grey line to cut along, 9 per page. ' +
        'Per label give `card_id` (uses that card\'s cover in Yoto), `cover` (a "cover:…" design from design_cover) or an image, and optional `copies`. ' +
        'Returns a picture of the first page and where the PDF was saved (local use). Tell the parent to print at 100% / "Actual size" on A4 sticker paper.',
      input: z.object({
        labels: z
          .array(
            z.object({
              card_id: CardIdInput.optional(),
              cover: z.string().optional(),
              image_url: z.string().optional(),
              image_path: z.string().optional(),
              copies: z.number().int().min(1).max(9).optional(),
            }),
          )
          .min(1)
          .max(MAX_LABELS),
        size: z.enum(['sticker', 'exact']).optional(),
        output_path: z.string().optional().describe('Absolute path for the PDF (default: the Downloads folder).'),
      }),
      annotations: WRITE,
    },
    async ({ labels, size, output_path }) => {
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
        let art: LabelArt;
        if (entry.cover) {
          const draft = await app.coverDrafts.get(entry.cover);
          art = { bytes: new Uint8Array(Buffer.from(draft.pngBase64, 'base64')), mimeType: 'image/png', name: draft.title };
        } else if (entry.card_id) {
          const card = await app.cards.get(entry.card_id);
          const url = card.metadata.cover?.imageL;
          if (!url) {
            throw new UserFacingError('no_cover', `"${card.title}" has no cover yet, so there is nothing to print.`, 'Design one with design_cover and set it with set_cover, or pass the design as `cover`.');
          }
          const image = await prepareImage({ url }, app.sourceOptions);
          art = { bytes: new Uint8Array(await image.blob.arrayBuffer()), mimeType: image.blob.type, name: card.title };
        } else {
          const image = await prepareImage(entry.image_url ? { url: entry.image_url } : { path: entry.image_path! }, app.sourceOptions);
          art = { bytes: new Uint8Array(await image.blob.arrayBuffer()), mimeType: image.blob.type, name: image.filename };
        }
        for (let c = 0; c < (entry.copies ?? 1); c++) arts.push(art);
      }
      if (arts.length > MAX_LABELS) throw new UserFacingError('too_many_labels', `That is ${arts.length} labels; make at most ${MAX_LABELS} at a time.`);

      const { pdf, pages, layout } = await labelsPdf(arts, size ?? 'sticker');
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, pdf, { flag: 'wx' });
      const free = pages * layout.perPage - arts.length;
      return okWithImage(
        `Saved ${arts.length} label(s) on ${pages} A4 page(s) to ${target}. Print at 100% ("Actual size", not "Fit to page") on A4 sticker paper ` +
          '(matte is easiest), then cut along the grey lines.' +
          (free ? ` ${free} more label(s) would fit on the last page at no extra paper.` : ''),
        Buffer.from(labelsPreview(arts, size ?? 'sticker')),
        { pdfPath: target, pages, labels: arts.length, labelSizeMm: `${layout.width} x ${layout.height}`, perPage: layout.perPage },
      );
    },
  );
}

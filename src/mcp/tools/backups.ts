import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { forView, viewMeta } from '../apps.js';
import { confirmAction } from '../confirm.js';
import { ok } from '../respond.js';
import { defineTool, READ_ONLY, WRITE } from '../tool.js';
import { CardIdInput } from './shared.js';

export function registerBackupTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'list_backups',
    {
      title: 'List card backups',
      description: 'Versions of a card saved automatically before each change this server made (newest first, up to 25).',
      input: z.object({ card_id: CardIdInput }),
      annotations: READ_ONLY,
      meta: viewMeta('history'),
    },
    async ({ card_id }, ctx) => {
      const backups = await app.cards.listBackups(card_id);
      const result =
        backups.length === 0
          ? ok('No backups for that card yet. Backups are made before every change this server makes.')
          : ok(`${backups.length} backup(s), newest first.`, backups);
      return forView(server, ctx, result, () => ({ view: 'history', cardId: card_id, title: backups[0]?.title, backups }));
    },
  );

  defineTool(
    server,
    'restore_card',
    {
      title: 'Restore a card from a backup',
      description:
        'Put a card back the way it was in a backup from list_backups (tracks, icons, cover, details). The current version is backed up first, so this can be undone too. ' +
        'A card that was deleted comes back as a new card with a new ID. Asks the parent to confirm.',
      input: z.object({
        card_id: CardIdInput,
        backup_id: z.string().min(10).max(40),
        confirm: z.boolean().optional().describe('Only set true after the parent explicitly agreed in this conversation.'),
      }),
      annotations: WRITE,
    },
    async ({ card_id, backup_id, confirm }, ctx) => {
      const record = await app.cards.getBackup(card_id, backup_id);
      const decision = confirmAction(server, ctx, `Restore "${record.title}" to how it was on ${record.savedAt} (${record.tracks} tracks)?`, confirm);
      if (!decision.confirmed) return decision.result;
      const result = await app.cards.restore(card_id, backup_id);
      return result.recreated
        ? ok(`The card had been deleted, so it was recreated as a new card "${result.card.title}".`, { cardId: result.card.cardId })
        : ok(`Restored "${result.card.title}". The version it replaced is backup "${result.backup?.backupId}".`, { cardId: result.card.cardId });
    },
  );
}

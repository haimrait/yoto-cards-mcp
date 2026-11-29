import type { Store } from '../storage/store.js';
import { KeyedMutex } from '../util/async.js';
import { UserFacingError, YotoApiError } from '../util/errors.js';
import type { YotoClient } from '../yoto/client.js';
import { type Card, CardSchema, type NewCard } from '../yoto/types.js';
import { limitProblems, normalizeCard } from './edit.js';

export interface BackupInfo {
  backupId: string;
  cardId: string;
  title: string;
  reason: string;
  savedAt: string;
  tracks: number;
}

interface BackupRecord extends BackupInfo {
  card: Card;
}

const KEEP_BACKUPS = 25;
const CARD_ID = /^[A-Za-z0-9]{1,32}$/;

export function assertCardId(cardId: string): void {
  if (!CARD_ID.test(cardId)) throw new UserFacingError('bad_card_id', `"${cardId}" is not a valid card ID.`);
}

/**
 * Every write to a card goes through here: it is serialised per card, reads
 * the latest version first (so edits from the Yoto app are not overwritten
 * with stale data), refuses changes that break Yoto's limits, and keeps a
 * restorable backup of the previous version.
 */
export class CardService {
  private readonly mutex = new KeyedMutex();

  constructor(
    readonly client: YotoClient,
    private readonly store: Store,
    private readonly accountId = 'default',
  ) {}

  /** One write to a card at a time, also across copies of the server sharing this store. */
  private exclusive<T>(cardId: string, fn: () => Promise<T>): Promise<T> {
    return this.mutex.run(cardId, () => this.store.withLock(`card-${cardId}`, fn));
  }

  private backupPrefix(cardId: string) {
    return `accounts/${this.accountId}/backups/${cardId}`;
  }

  async backup(card: Card, reason: string): Promise<BackupInfo> {
    const savedAt = new Date().toISOString();
    const backupId = savedAt.replace(/[:.]/g, '-');
    const info: BackupInfo = { backupId, cardId: card.cardId, title: card.title, reason, savedAt, tracks: card.content.chapters.length };
    await this.store.set(`${this.backupPrefix(card.cardId)}/${backupId}`, { ...info, card } satisfies BackupRecord);
    const keys = await this.store.list(this.backupPrefix(card.cardId));
    for (const old of keys.slice(0, Math.max(0, keys.length - KEEP_BACKUPS))) await this.store.delete(old);
    return info;
  }

  async listBackups(cardId: string): Promise<BackupInfo[]> {
    assertCardId(cardId);
    const keys = await this.store.list(this.backupPrefix(cardId));
    const out: BackupInfo[] = [];
    for (const key of keys.reverse()) {
      const record = await this.store.get<BackupRecord>(key);
      if (record) {
        const { card: _card, ...info } = record;
        out.push(info);
      }
    }
    return out;
  }

  async getBackup(cardId: string, backupId: string): Promise<BackupRecord> {
    assertCardId(cardId);
    if (!/^[0-9TZ-]+$/.test(backupId)) throw new UserFacingError('bad_backup_id', `"${backupId}" is not a valid backup ID.`);
    const record = await this.store.get<BackupRecord>(`${this.backupPrefix(cardId)}/${backupId}`);
    if (!record) throw new UserFacingError('backup_not_found', `No backup ${backupId} for card ${cardId}. Use list_backups.`);
    return record;
  }

  async get(cardId: string): Promise<Card> {
    assertCardId(cardId);
    return this.client.getCard(cardId);
  }

  /**
   * Applies `change` to the latest version of the card and saves it.
   * Returns the saved card and the backup taken before the write.
   */
  async update(cardId: string, reason: string, change: (card: Card) => Card | Promise<Card>): Promise<{ card: Card; backup: BackupInfo }> {
    assertCardId(cardId);
    return this.exclusive(cardId, async () => {
      const current = await this.client.getCard(cardId);
      const next = normalizeCard(await change(current));
      const before = new Set(limitProblems(current.content.chapters));
      const introduced = limitProblems(next.content.chapters).filter(p => !before.has(p));
      if (introduced.length) {
        throw new UserFacingError('over_card_limits', `That change would break Yoto's card limits: ${introduced.join(' ')}`, 'Split the content across two cards.');
      }
      const backup = await this.backup(current, reason);
      const saved = await this.client.saveCard({ ...next, cardId });
      return { card: saved, backup };
    });
  }

  async create(card: NewCard): Promise<Card> {
    const normalized = normalizeCard(card);
    const problems = limitProblems(normalized.content.chapters);
    if (problems.length) throw new UserFacingError('over_card_limits', `This card would break Yoto's limits: ${problems.join(' ')}`, 'Split the content across two cards.');
    return this.client.saveCard(normalized);
  }

  async delete(cardId: string): Promise<BackupInfo> {
    assertCardId(cardId);
    return this.exclusive(cardId, async () => {
      const current = await this.client.getCard(cardId);
      const backup = await this.backup(current, 'before delete');
      await this.client.deleteCard(cardId);
      return backup;
    });
  }

  /** Writes a backup's content back over the card, backing up the current version first. */
  async restore(cardId: string, backupId: string): Promise<{ card: Card; backup?: BackupInfo; recreated: boolean }> {
    const record = await this.getBackup(cardId, backupId);
    const snapshot = CardSchema.parse(record.card);
    try {
      const result = await this.update(cardId, `before restoring ${backupId}`, () => ({ ...snapshot, cardId }));
      return { ...result, recreated: false };
    } catch (error) {
      // A deleted card cannot be restored in place, so it comes back as a new card.
      const gone = error instanceof YotoApiError && (error.status === 404 || /deleted/i.test(error.message));
      if (!gone) throw error;
      const { cardId: _old, createdAt: _c, updatedAt: _u, ...rest } = snapshot;
      return { card: await this.create(rest), recreated: true };
    }
  }
}

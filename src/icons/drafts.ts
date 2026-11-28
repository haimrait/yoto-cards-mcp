import { createHash } from 'node:crypto';

import type { Store } from '../storage/store.js';
import { UserFacingError } from '../util/errors.js';
import { iconPng } from './grid.js';
import type { Rgba } from './png.js';

export interface IconDraft {
  draftId: string;
  /** What it was made from, e.g. "emoji 🦖" or "drawn grid, bounce". */
  source: string;
  /** PNG for still icons, GIF for animated ones. */
  mimeType: 'image/png' | 'image/gif';
  dataBase64: string;
  createdAt: string;
  /** Older drafts (before animation support) stored PNG data here. */
  pngBase64?: string;
}

const KEEP_DRAFTS = 200;
export const DRAFT_PREFIX = 'draft:';

/**
 * Icons made by make_icon wait here until one is put on a track, so trying a
 * few options never clutters the family's Yoto icon library. The ID is the
 * content hash: the same picture always gets the same draft.
 */
export class IconDrafts {
  constructor(
    private readonly store: Store,
    private readonly accountId = 'default',
  ) {}

  private prefix() {
    return `accounts/${this.accountId}/icon-drafts`;
  }

  async save(icon: Rgba, source: string): Promise<IconDraft> {
    return this.saveBytes(iconPng(icon), 'image/png', source);
  }

  async saveAnimated(gif: Uint8Array, source: string): Promise<IconDraft> {
    return this.saveBytes(gif, 'image/gif', source);
  }

  private async saveBytes(bytes: Uint8Array, mimeType: IconDraft['mimeType'], source: string): Promise<IconDraft> {
    const draftId = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    const draft: IconDraft = { draftId, source, mimeType, dataBase64: Buffer.from(bytes).toString('base64'), createdAt: new Date().toISOString() };
    await this.store.set(`${this.prefix()}/${draftId}`, draft);
    const keys = await this.store.list(this.prefix());
    if (keys.length > KEEP_DRAFTS) {
      const all = await Promise.all(keys.map(async k => ({ k, d: await this.store.get<IconDraft>(k) })));
      all.sort((a, b) => (a.d?.createdAt ?? '').localeCompare(b.d?.createdAt ?? ''));
      for (const { k } of all.slice(0, keys.length - KEEP_DRAFTS)) await this.store.delete(k);
    }
    return draft;
  }

  async get(ref: string): Promise<IconDraft & { bytes: Uint8Array }> {
    const draftId = ref.startsWith(DRAFT_PREFIX) ? ref.slice(DRAFT_PREFIX.length) : ref;
    if (!/^[a-f0-9]{12}$/.test(draftId)) throw new UserFacingError('bad_icon', `"${ref}" is not an icon draft from make_icon.`);
    const draft = await this.store.get<IconDraft>(`${this.prefix()}/${draftId}`);
    if (!draft) throw new UserFacingError('draft_not_found', `Icon draft ${draftId} was not found. Make it again with make_icon.`);
    const data = draft.dataBase64 ?? draft.pngBase64 ?? '';
    return { ...draft, mimeType: draft.mimeType ?? 'image/png', bytes: new Uint8Array(Buffer.from(data, 'base64')) };
  }
}

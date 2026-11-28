import { createHash } from 'node:crypto';

import type { Store } from '../storage/store.js';
import { UserFacingError } from '../util/errors.js';

export interface CoverDraft {
  draftId: string;
  style: string;
  title: string;
  pngBase64: string;
  createdAt: string;
}

export const COVER_DRAFT_PREFIX = 'cover:';
const KEEP = 30;

/** Designed covers wait here until the parent picks one; only the chosen one is uploaded. */
export class CoverDrafts {
  constructor(
    private readonly store: Store,
    private readonly accountId = 'default',
  ) {}

  private prefix() {
    return `accounts/${this.accountId}/cover-drafts`;
  }

  async save(png: Uint8Array, style: string, title: string): Promise<CoverDraft> {
    const draftId = createHash('sha256').update(png).digest('hex').slice(0, 12);
    const draft: CoverDraft = { draftId, style, title, pngBase64: Buffer.from(png).toString('base64'), createdAt: new Date().toISOString() };
    await this.store.set(`${this.prefix()}/${draftId}`, draft);
    const keys = await this.store.list(this.prefix());
    if (keys.length > KEEP) {
      const all = await Promise.all(keys.map(async k => ({ k, d: await this.store.get<CoverDraft>(k) })));
      all.sort((a, b) => (a.d?.createdAt ?? '').localeCompare(b.d?.createdAt ?? ''));
      for (const { k } of all.slice(0, keys.length - KEEP)) await this.store.delete(k);
    }
    return draft;
  }

  async get(ref: string): Promise<CoverDraft> {
    const draftId = ref.startsWith(COVER_DRAFT_PREFIX) ? ref.slice(COVER_DRAFT_PREFIX.length) : ref;
    if (!/^[a-f0-9]{12}$/.test(draftId)) throw new UserFacingError('bad_cover', `"${ref}" is not a cover from design_cover.`);
    const draft = await this.store.get<CoverDraft>(`${this.prefix()}/${draftId}`);
    if (!draft) throw new UserFacingError('draft_not_found', `Cover ${draftId} was not found. Design it again with design_cover.`);
    return draft;
  }
}

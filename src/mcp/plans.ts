import { createHash, randomBytes } from 'node:crypto';

import type { Store } from '../storage/store.js';
import { UserFacingError } from '../util/errors.js';

const TTL_MS = 30 * 60_000;
/** How long an old screen can still show what became of its button. */
const OUTCOME_MS = 30 * 24 * 60 * 60_000;
const KEEP_WAITING = 20;
const KEEP_USED = 50;
const ID = /^[a-f0-9]{12}$/;

export interface Outcome {
  jobId?: string;
  declined?: boolean;
}

export type GrantState = { state: 'waiting' } | { state: 'expired' } | ({ state: 'used' } & Outcome);

/** Waiting grants hold `data`; used ones hold only what happened. */
interface Saved<T> {
  tokenHash: string;
  expires: number;
  data?: T;
  used?: Outcome;
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const expired = () => new UserFacingError('approval_expired', 'This has already been used or has expired. Ask again in the chat.');

/**
 * Things a view may do on the parent's tap. The id and a secret token reach
 * only the view (structured content is not given to the model), and the tools
 * that use them are hidden from the model, so the agent cannot approve its own
 * plan. Saved in the store, because a host may run several copies of this
 * server and send the view's tap to a different one than the chat's call.
 * Only a hash of the token is saved.
 */
export class Grants<T> {
  constructor(
    private readonly store: Store,
    private readonly kind: 'uploads' | 'episodes',
    private readonly accountId = 'default',
  ) {}

  private get prefix() {
    return `accounts/${this.accountId}/grants/${this.kind}`;
  }

  async create(data: T): Promise<{ id: string; token: string }> {
    const id = randomBytes(6).toString('hex');
    const token = randomBytes(18).toString('hex');
    await this.store.set(this.key(id), { tokenHash: hash(token), expires: Date.now() + TTL_MS, data } satisfies Saved<T>);
    await this.prune();
    return { id, token };
  }

  /** The granted data; with `consume`, it cannot be used again. */
  async use(id: string, token: string, consume: boolean): Promise<T> {
    if (!ID.test(id)) throw expired();
    // Locked so that two taps can never both consume it.
    return this.store.withLock(`grant-${id}`, async () => {
      const saved = await this.read(id, token);
      if (!saved || saved.used || saved.data === undefined) throw expired();
      if (consume) await this.store.set(this.key(id), { tokenHash: saved.tokenHash, expires: Date.now() + OUTCOME_MS, used: {} } satisfies Saved<T>);
      return saved.data;
    });
  }

  /** Remembers what a used grant led to. */
  async settle(id: string, outcome: Outcome): Promise<void> {
    const saved = await this.store.get<Saved<T>>(this.key(id));
    if (saved?.used) await this.store.set(this.key(id), { ...saved, used: outcome } satisfies Saved<T>);
  }

  /** For a screen that is drawn again: is its button still waiting? */
  async state(id: string, token: string): Promise<GrantState> {
    const saved = ID.test(id) ? await this.read(id, token) : undefined;
    if (!saved) return { state: 'expired' };
    return saved.used ? { state: 'used', ...saved.used } : { state: 'waiting' };
  }

  private key(id: string) {
    return `${this.prefix}/${id}`;
  }

  private async read(id: string, token: string): Promise<Saved<T> | undefined> {
    const saved = await this.store.get<Saved<T>>(this.key(id));
    return saved && saved.tokenHash === hash(token) && saved.expires >= Date.now() ? saved : undefined;
  }

  private async prune(): Promise<void> {
    const items = await Promise.all((await this.store.list(this.prefix)).map(async key => ({ key, saved: await this.store.get<Saved<T>>(key) })));
    items.sort((a, b) => (b.saved?.expires ?? 0) - (a.saved?.expires ?? 0));
    let waiting = 0;
    let used = 0;
    for (const { key, saved } of items) {
      const tooMany = saved?.used ? ++used > KEEP_USED : ++waiting > KEEP_WAITING;
      if (!saved || saved.expires < Date.now() || tooMany) await this.store.delete(key);
    }
  }
}

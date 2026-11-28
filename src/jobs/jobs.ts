import { randomUUID } from 'node:crypto';

import type { Store } from '../storage/store.js';
import { describeError, UserFacingError } from '../util/errors.js';
import { log } from '../util/log.js';

export type JobStatus = 'running' | 'completed' | 'partial' | 'failed' | 'interrupted';
/** `duplicate`: the same audio is already on the card, so it was not added again. */
export type ItemStatus = 'pending' | 'downloading' | 'uploading' | 'transcoding' | 'ready' | 'added' | 'duplicate' | 'failed';

export interface JobItem {
  index: number;
  source: string;
  title?: string;
  status: ItemStatus;
  error?: string;
  note?: string;
}

export interface JobRecord {
  jobId: string;
  kind: string;
  status: JobStatus;
  summary: string;
  createdAt: string;
  updatedAt: string;
  items: JobItem[];
  result?: Record<string, unknown>;
  error?: { code: string; message: string; hint?: string };
}

export interface JobContext {
  record: JobRecord;
  setItem(index: number, patch: Partial<JobItem>): void;
  signal: AbortSignal;
}

const TERMINAL: ReadonlySet<JobStatus> = new Set(['completed', 'partial', 'failed', 'interrupted']);
const KEEP_JOBS = 50;

/**
 * Long work (download → upload → transcode → card write) runs here, detached
 * from the tool call that started it, so no client times out waiting. Records
 * are persisted, so a job's outcome can still be read after a restart; a job
 * that was running when the process died is reported as interrupted.
 */
export class JobManager {
  private live = new Map<string, { record: JobRecord; done: Promise<void>; abort: AbortController }>();
  private recovered = false;

  constructor(
    private readonly store: Store,
    private readonly accountId = 'default',
  ) {}

  private key(jobId: string) {
    return `accounts/${this.accountId}/jobs/${jobId}`;
  }

  private async recover(): Promise<void> {
    if (this.recovered) return;
    this.recovered = true;
    for (const key of await this.store.list(`accounts/${this.accountId}/jobs`)) {
      const record = await this.store.get<JobRecord>(key);
      if (record && !TERMINAL.has(record.status) && !this.live.has(record.jobId)) {
        record.status = 'interrupted';
        record.error = { code: 'interrupted', message: 'The server stopped before this job finished. Check the card and add any missing tracks again.' };
        record.updatedAt = new Date().toISOString();
        await this.store.set(key, record);
      }
    }
  }

  async start(kind: string, summary: string, items: Omit<JobItem, 'index' | 'status'>[], run: (ctx: JobContext) => Promise<Record<string, unknown>>): Promise<JobRecord> {
    await this.recover();
    const now = new Date().toISOString();
    const record: JobRecord = {
      jobId: randomUUID().slice(0, 8),
      kind,
      status: 'running',
      summary,
      createdAt: now,
      updatedAt: now,
      items: items.map((item, index) => ({ ...item, index: index + 1, status: 'pending' })),
    };
    const abort = new AbortController();
    let persistChain = Promise.resolve();
    const persist = () => {
      record.updatedAt = new Date().toISOString();
      const snapshot = structuredClone(record);
      persistChain = persistChain.then(() => this.store.set(this.key(record.jobId), snapshot)).catch(error => log.warn('job persist failed', { error: String(error) }));
      return persistChain;
    };
    await persist();

    const ctx: JobContext = {
      record,
      signal: abort.signal,
      setItem: (index, patch) => {
        const item = record.items[index - 1];
        if (!item) return;
        Object.assign(item, patch);
        void persist();
      },
    };

    const done = (async () => {
      try {
        record.result = await run(ctx);
        const failed = record.items.filter(i => i.status === 'failed').length;
        record.status = failed === 0 ? 'completed' : 'partial';
      } catch (error) {
        record.status = 'failed';
        record.error = describeError(error);
        if (!(error instanceof UserFacingError)) log.error('job crashed', { jobId: record.jobId, error: String(error) });
      }
      await persist();
      await this.prune();
    })();

    this.live.set(record.jobId, { record, done, abort });
    void done.finally(() => setTimeout(() => this.live.delete(record.jobId), 10 * 60_000).unref());
    return structuredClone(record);
  }

  async get(jobId: string): Promise<JobRecord | undefined> {
    await this.recover();
    const live = this.live.get(jobId);
    if (live) return structuredClone(live.record);
    if (!/^[a-f0-9-]{4,36}$/.test(jobId)) return undefined;
    return this.store.get<JobRecord>(this.key(jobId));
  }

  /** Waits up to `ms` for a job to finish; returns its latest state either way. */
  async wait(jobId: string, ms: number): Promise<JobRecord | undefined> {
    const live = this.live.get(jobId);
    if (live && ms > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([live.done, new Promise<void>(resolve => (timer = setTimeout(resolve, ms)))]);
      clearTimeout(timer);
    }
    return this.get(jobId);
  }

  async list(limit = 10): Promise<JobRecord[]> {
    await this.recover();
    const keys = await this.store.list(`accounts/${this.accountId}/jobs`);
    const records = (await Promise.all(keys.map(k => this.store.get<JobRecord>(k)))).filter((r): r is JobRecord => Boolean(r));
    for (const live of this.live.values()) {
      const i = records.findIndex(r => r.jobId === live.record.jobId);
      if (i >= 0) records[i] = structuredClone(live.record);
    }
    return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  cancel(jobId: string): boolean {
    const live = this.live.get(jobId);
    if (!live || TERMINAL.has(live.record.status)) return false;
    live.abort.abort(new UserFacingError('cancelled', 'The job was cancelled.'));
    return true;
  }

  private async prune(): Promise<void> {
    const keys = await this.store.list(`accounts/${this.accountId}/jobs`);
    if (keys.length <= KEEP_JOBS) return;
    const records = (await Promise.all(keys.map(async k => ({ k, r: await this.store.get<JobRecord>(k) }))))
      .filter(x => x.r && TERMINAL.has(x.r.status))
      .sort((a, b) => a.r!.createdAt.localeCompare(b.r!.createdAt));
    for (const { k } of records.slice(0, keys.length - KEEP_JOBS)) await this.store.delete(k);
  }
}

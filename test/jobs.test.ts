import { describe, expect, it } from 'vitest';

import { type JobContext, JobManager, type JobRecord } from '../src/jobs/jobs.js';
import { MemoryStore } from '../src/storage/store.js';

/** A job that runs until `finish` is called or it is cancelled. */
async function startHeld(jobs: JobManager) {
  let finish = () => {};
  const record = await jobs.start('add_tracks', 'held', [{ source: 'a.mp3' }], (ctx: JobContext) =>
    new Promise((resolve, reject) => {
      finish = () => resolve({});
      ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason));
    }),
  );
  return { record, finish: () => finish() };
}

describe('jobs shared by copies of the server', () => {
  it('can be followed from another copy without being taken for a dead job', async () => {
    const store = new MemoryStore();
    const owner = new JobManager(store);
    const other = new JobManager(store);
    const { record, finish } = await startHeld(owner);
    expect((await other.get(record.jobId))!.status).toBe('running');
    expect((await other.list())[0]!.status).toBe('running');
    setTimeout(finish, 100);
    expect((await other.wait(record.jobId, 5_000))!.status).toBe('completed');
  });

  it('can be cancelled from another copy', async () => {
    const store = new MemoryStore();
    const { record } = await startHeld(new JobManager(store));
    const other = new JobManager(store);
    expect(await other.cancel(record.jobId)).toBe(true);
    const ended = (await other.wait(record.jobId, 8_000))!;
    expect(ended.error).toMatchObject({ code: 'cancelled' });
    expect(await other.cancel(record.jobId)).toBe(false);
  }, 10_000);

  it('reports a job nobody is saving any more as interrupted', async () => {
    const store = new MemoryStore();
    const old = new Date(Date.now() - 60_000).toISOString();
    const dead: JobRecord = { jobId: 'deadbeef', kind: 'add_tracks', status: 'running', summary: 'old', createdAt: old, updatedAt: old, items: [] };
    await store.set('accounts/default/jobs/deadbeef', dead);
    const jobs = new JobManager(store);
    expect((await jobs.wait('deadbeef', 5_000))!.status).toBe('interrupted');
    expect(await jobs.cancel('deadbeef')).toBe(false);
  });
});

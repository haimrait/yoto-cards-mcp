import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { sleep } from '../util/async.js';

/**
 * Small JSON key/value store. Keys are `/`-separated (`tokens/default`,
 * `backups/abc12/2026-11-27T10-00-00Z`). The file implementation is for local
 * mode; a hosted deployment swaps in a database-backed implementation with
 * the same interface.
 */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Keys directly or indirectly under `prefix`, sorted ascending. */
  list(prefix: string): Promise<string[]>;
  /** Exclusive section across every process sharing this store. */
  withLock<T>(name: string, fn: () => Promise<T>): Promise<T>;
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;

function assertKey(key: string): string[] {
  const parts = key.split('/');
  if (parts.length === 0 || parts.some(p => !SEGMENT.test(p) || p === '.' || p === '..')) {
    throw new TypeError(`Invalid store key: ${key}`);
  }
  return parts;
}

export class FileStore implements Store {
  constructor(private readonly root: string) {}

  private path(key: string): string {
    return `${join(this.root, ...assertKey(key))}.json`;
  }

  async get<T>(key: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(this.path(key), 'utf8')) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async set(key: string, value: unknown): Promise<void> {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    // Write-then-rename so a crash never leaves a half-written token file.
    const temp = `${target}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await rename(temp, target);
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  async list(prefix: string): Promise<string[]> {
    const parts = prefix === '' ? [] : assertKey(prefix);
    const base = join(this.root, ...parts);
    const out: string[] = [];
    const walk = async (dir: string, keyPrefix: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) await walk(join(dir, entry.name), `${keyPrefix}${entry.name}/`);
        else if (entry.isFile() && entry.name.endsWith('.json')) out.push(`${keyPrefix}${entry.name.slice(0, -5)}`);
      }
    };
    await walk(base, parts.length ? `${parts.join('/')}/` : '');
    return out.sort();
  }

  async withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    assertKey(name);
    const lockPath = join(this.root, 'locks', `${name.replaceAll('/', '_')}.lock`);
    await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
    const staleAfterMs = 60_000;
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        const handle = await open(lockPath, 'wx', 0o600);
        await handle.writeFile(String(process.pid));
        await handle.close();
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const info = await stat(lockPath).catch(() => undefined);
        if (info && Date.now() - info.mtimeMs > staleAfterMs) {
          await rm(lockPath, { force: true });
          continue;
        }
        if (Date.now() > deadline) throw new Error(`Timed out waiting for lock ${name}`);
        await sleep(100);
      }
    }
    try {
      return await fn();
    } finally {
      await rm(lockPath, { force: true });
    }
  }
}

/** In-memory store for tests and for hosts with no writable disk. */
export class MemoryStore implements Store {
  private data = new Map<string, string>();
  private locks = new Map<string, Promise<unknown>>();

  async get<T>(key: string): Promise<T | undefined> {
    assertKey(key);
    const raw = this.data.get(key);
    return raw === undefined ? undefined : (JSON.parse(raw) as T);
  }
  async set(key: string, value: unknown): Promise<void> {
    assertKey(key);
    this.data.set(key, JSON.stringify(value));
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
  async list(prefix: string): Promise<string[]> {
    const p = prefix === '' ? '' : `${prefix}/`;
    return [...this.data.keys()].filter(k => k.startsWith(p)).sort();
  }
  async withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(name) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(fn);
    this.locks.set(name, current);
    return current;
  }
}

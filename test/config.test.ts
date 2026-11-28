import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config.js';

describe('data folder', () => {
  it('keeps using the folder from the earlier name until a new one exists', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cfy-config-'));
    const env = { XDG_CONFIG_HOME: home };
    expect(loadConfig(env).dataDir).toBe(join(home, 'cards-for-yoto-mcp'));

    await mkdir(join(home, 'yoto-cards-mcp'));
    expect(loadConfig(env).dataDir).toBe(join(home, 'yoto-cards-mcp'));

    await mkdir(join(home, 'cards-for-yoto-mcp'));
    expect(loadConfig(env).dataDir).toBe(join(home, 'cards-for-yoto-mcp'));
    expect(loadConfig({ ...env, YOTO_DATA_DIR: '/elsewhere' }).dataDir).toBe('/elsewhere');
  });
});

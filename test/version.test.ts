import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { SERVER_INFO } from '../src/mcp/server.js';

describe('version', () => {
  it('the server reports the same version as the package', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(SERVER_INFO.version).toBe(pkg.version);
  });
});

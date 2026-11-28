#!/usr/bin/env node
// Packs the project, installs the tarball into an empty folder the way a user would,
// and checks that the installed server starts and works. Run after `npm ci`.
import { execSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'yoto-smoke-'));
const run = (command, cwd) => execSync(command, { cwd, stdio: 'inherit' });

run(`npm pack --pack-destination "${work}"`, root);
const tarball = readdirSync(work).find(f => f.endsWith('.tgz'));
writeFileSync(join(work, 'package.json'), '{"name":"smoke","private":true}');
run(`npm install --omit=dev --no-audit --no-fund "./${tarball}"`, work);
const installed = join(work, 'node_modules', 'yoto-cards-mcp');

const client = new Client({ name: 'smoke', version: '1' });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [join(installed, 'dist', 'bin', 'cli.js'), 'stdio'],
    env: { ...process.env, YOTO_CLIENT_ID: 'smoke-test', YOTO_DATA_DIR: join(work, 'data') },
    stderr: 'inherit',
  }),
);

function check(ok, what) {
  if (!ok) throw new Error(`smoke test failed: ${what}`);
  console.log(`ok: ${what}`);
}

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
check(client.getServerVersion()?.version === version, `server reports version ${version}`);
const tools = (await client.listTools()).tools.map(t => t.name);
check(tools.includes('create_card') && tools.includes('read_youtube'), `${tools.length} tools listed`);
const resources = (await client.listResources()).resources.map(r => r.uri);
check(resources.includes('skill://yoto-cards/SKILL.md'), 'the skill is served');
const view = (await client.readResource({ uri: 'ui://yoto-cards/cover-picker.html' })).contents[0];
check(view.mimeType === 'text/html;profile=mcp-app' && view.text.includes('ui/initialize'), 'the cover picker screen is packaged');
const icon = await client.callTool({ name: 'make_icon', arguments: { grid: Array(16).fill('a'.repeat(16)), palette: { a: '#ff0000' } } });
check(!icon.isError && icon.content.some(c => c.type === 'image'), 'an icon preview is drawn');
await client.close();

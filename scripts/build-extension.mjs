#!/usr/bin/env node
// Builds the Claude Desktop extension (.mcpb): one file a parent double-clicks to install.
//
//   npm run extension            -> extension/out/<name>-<version>.mcpb
//
// The bundle carries the built server, the skill, fonts and production dependencies.
// The icon renderer (resvg) is a compiled module, so its binaries for every supported
// computer are added explicitly; npm would otherwise install only this machine's.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stage = join(root, 'extension', 'build');
const outDir = join(root, 'extension', 'out');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

const RESVG_TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64-msvc', 'win32-arm64-msvc', 'linux-x64-gnu', 'linux-arm64-gnu'];

// 1. Build and stage.
run(npm, ['run', 'build']);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const item of ['dist', 'skills', 'assets', 'LICENSE', 'NOTICE', 'PRIVACY.md', 'README.md', 'package.json', 'package-lock.json']) {
  cpSync(join(root, item), join(stage, item), { recursive: true, filter: src => !src.endsWith('.map') });
}

// 2. Production dependencies, plus the icon renderer for every platform.
run(npm, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], stage);
const resvg = JSON.parse(readFileSync(join(stage, 'node_modules/@resvg/resvg-js/package.json'), 'utf8'));
// npm skips packages built for other platforms even with --force, so fetch and unpack them directly.
const tarballs = join(root, 'extension', 'tarballs');
rmSync(tarballs, { recursive: true, force: true });
mkdirSync(tarballs, { recursive: true });
for (const target of RESVG_TARGETS) {
  const name = `@resvg/resvg-js-${target}`;
  const dest = join(stage, 'node_modules', name);
  if (existsSync(dest)) continue;
  const tgz = execFileSync(npm, ['pack', `${name}@${resvg.version}`, '--pack-destination', tarballs, '--silent'], { cwd: root, encoding: 'utf8' }).trim().split('\n').pop();
  mkdirSync(dest, { recursive: true });
  run('tar', ['-xzf', join(tarballs, tgz), '-C', dest, '--strip-components=1']);
}
rmSync(tarballs, { recursive: true, force: true });
rmSync(join(stage, 'package-lock.json'));

// 3. Icon.
const { Resvg } = await import(pathToFileURL(join(root, 'node_modules/@resvg/resvg-js/index.js')));
writeFileSync(join(stage, 'icon.png'), new Resvg(readFileSync(join(root, 'extension/icon.svg'), 'utf8'), { fitTo: { mode: 'width', value: 512 } }).render().asPng());

// 4. The tool list, read from the server itself so it never drifts.
const { Client, InMemoryTransport } = await import('@modelcontextprotocol/client');
const { loadConfig } = await import(pathToFileURL(join(root, 'dist/config.js')));
const { createApp } = await import(pathToFileURL(join(root, 'dist/app.js')));
const { buildServer, SERVER_INFO } = await import(pathToFileURL(join(root, 'dist/mcp/server.js')));
const { MemoryStore } = await import(pathToFileURL(join(root, 'dist/storage/store.js')));
const app = createApp(loadConfig({ YOTO_PLAYER_CONTROL: 'true' }), { store: new MemoryStore() });
const client = new Client({ name: 'build', version: '1' });
const [a, b] = InMemoryTransport.createLinkedPair();
await buildServer(app).connect(b);
await client.connect(a);
const tools = (await client.listTools()).tools.map(t => ({ name: t.name, description: (t.description ?? '').split(/(?<=\.)\s/)[0] }));
await client.close();

// 5. Manifest.
const manifest = {
  manifest_version: '0.3',
  name: pkg.name,
  display_name: SERVER_INFO.title,
  version: pkg.version,
  description: 'Make and look after Yoto Make Your Own cards by chatting: podcasts, files and YouTube, icons, covers, stickers and undo.',
  long_description:
    'Build **Yoto Make Your Own** cards from podcasts, your own files and (on this computer) YouTube videos you have the right to use. ' +
    'Pick pixel icons and covers, print stickers, reorder and fix tracks, keep podcast cards up to date, and undo any change.\n\n' +
    'Every change is backed up first, and deleting or removing anything asks you to confirm. Sign-in uses Yoto\'s own page. ' +
    'There is no server, analytics or tracking of our own; PRIVACY.md lists what goes where.\n\n' +
    'Independent project that works with Yoto. Not made by, endorsed by, or affiliated with Yoto.',
  author: { name: 'Haim Raitsev' },
  repository: { type: 'git', url: pkg.repository.url.replace(/^git\+/, '') },
  homepage: pkg.homepage,
  documentation: pkg.homepage,
  support: pkg.bugs.url,
  privacy_policies: [`${pkg.repository.url.replace(/^git\+|\.git$/g, '')}/blob/main/PRIVACY.md`],
  license: pkg.license,
  keywords: ['yoto', 'kids', 'audio', 'podcasts', 'cards'],
  icon: 'icon.png',
  server: {
    type: 'node',
    entry_point: 'dist/bin/cli.js',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/dist/bin/cli.js', 'stdio'],
      env: {
        YOTO_CLIENT_ID: '${user_config.client_id}',
        YOTO_ALLOW_YOUTUBE: '${user_config.youtube}',
        YOTO_PLAYER_CONTROL: '${user_config.player_control}',
      },
    },
  },
  tools,
  tools_generated: true,
  compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=22.0.0' } },
  user_config: {
    client_id: {
      type: 'string',
      title: 'Yoto client ID',
      description:
        'Free and not a secret. Create a public client at dashboard.yoto.dev, add the callback URL http://127.0.0.1:8787/callback, and paste its ID here.',
      required: true,
    },
    youtube: {
      type: 'boolean',
      title: 'YouTube audio',
      description: 'Use YouTube videos the family has the right to use (needs yt-dlp installed, plus Deno or Node 22+).',
      default: true,
    },
    player_control: {
      type: 'boolean',
      title: 'Player control',
      description: 'Play, pause, volume, night light and alarms on your Yoto players. Needs three extra Yoto permissions; Yoto does not verify apps that use them.',
      default: false,
    },
  },
};
writeFileSync(join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

// 6. Validate and pack.
const mcpb = join(root, 'node_modules/.bin', process.platform === 'win32' ? 'mcpb.cmd' : 'mcpb');
run(mcpb, ['validate', join(stage, 'manifest.json')]);
mkdirSync(outDir, { recursive: true });
const file = join(outDir, `${pkg.name}-${pkg.version}.mcpb`);
rmSync(file, { force: true });
run(mcpb, ['pack', stage, file]);
console.log(`\nExtension: ${file}`);

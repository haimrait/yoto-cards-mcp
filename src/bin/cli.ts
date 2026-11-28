#!/usr/bin/env node
import { createServer } from 'node:http';

import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';

import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { buildServer, loadSkillCatalog, SERVER_INFO } from '../mcp/server.js';
import { missingScopesMessage } from '../mcp/tools/account.js';
import { syncAutoCards } from '../feeds/sync.js';
import { describeError } from '../util/errors.js';

const HELP = `${SERVER_INFO.title} ${SERVER_INFO.version}

Usage:
  cards-for-yoto-mcp                 Serve MCP over stdio (what desktop and CLI agents launch)
  cards-for-yoto-mcp http [--port N] Serve MCP over Streamable HTTP on 127.0.0.1 (default port 3939)
  cards-for-yoto-mcp login           Sign in to Yoto from the terminal
  cards-for-yoto-mcp status          Show whether a Yoto account is connected
  cards-for-yoto-mcp logout          Forget the stored Yoto session
  cards-for-yoto-mcp sync [--dry-run]
                                 Add new podcast episodes to cards set to update automatically
                                 (for a daily schedule; see the README)

Environment:
  YOTO_CLIENT_ID      Public client ID from https://dashboard.yoto.dev (required to sign in)
  YOTO_REDIRECT_URI   Registered callback (default http://127.0.0.1:8787/callback)
  YOTO_DATA_DIR       Where tokens, backups and job records are kept (default ~/.cards-for-yoto-mcp)
  YOTO_ALLOW_LOCAL_FILES=false   Accept URLs only, never local file paths
`;

async function main(argv: string[]): Promise<void> {
  const [command = 'stdio', ...rest] = argv;
  const config = loadConfig();
  const app = createApp(config);

  switch (command) {
    case 'stdio': {
      const skills = await loadSkillCatalog();
      await serveStdio(() => buildServer(app, skills));
      return;
    }
    case 'http': {
      const portFlag = rest.indexOf('--port');
      const port = portFlag >= 0 ? Number(rest[portFlag + 1]) : 3939;
      const skills = await loadSkillCatalog();
      const handler = toNodeHandler(createMcpHandler(() => buildServer(app, skills)));
      const validateHost = localhostHostValidation();
      const validateOrigin = localhostOriginValidation();
      createServer((req, res) => {
        if (!validateHost(req, res) || !validateOrigin(req, res)) return;
        if (!req.url?.startsWith('/mcp')) {
          res.writeHead(404).end();
          return;
        }
        void handler(req, res);
      }).listen(port, '127.0.0.1', () => process.stderr.write(`Serving MCP on http://127.0.0.1:${port}/mcp\n`));
      return;
    }
    case 'login': {
      const started = await app.signIn.begin();
      process.stderr.write(`\nOpen this link and approve access to your Yoto account:\n\n  ${started.url}\n\n`);
      if (!started.listening) {
        process.stderr.write(`Could not listen on ${config.redirectUri} (${started.listenError}).\nIs another copy of this server signing in? Close it, or sign in from your agent with sign_in and finish_sign_in.\n`);
        process.exitCode = 1;
        return;
      }
      const outcome = await app.signIn.wait(started.state, 10 * 60_000);
      if (outcome?.ok) {
        const warning = missingScopesMessage((await app.tokens.status()).missingScopes);
        process.stderr.write(warning ? `${warning}\n` : 'Signed in to Yoto.\n');
      } else {
        process.stderr.write(`Sign-in did not finish: ${outcome && !outcome.ok ? outcome.message : 'timed out'}\n`);
      }
      app.signIn.close();
      process.exitCode = outcome?.ok ? 0 : 1;
      return;
    }
    case 'status': {
      if (!config.clientId) process.stderr.write('YOTO_CLIENT_ID is not set.\n');
      const status = await app.tokens.status();
      process.stdout.write(
        `${JSON.stringify({ signedIn: status.signedIn, dataDir: config.dataDir, scope: status.scope, missingScopes: status.missingScopes }, null, 2)}\n`,
      );
      return;
    }
    case 'sync': {
      const dryRun = rest.includes('--dry-run');
      const reports = await syncAutoCards(app, { dryRun });
      const stamp = new Date().toISOString();
      if (reports.length === 0) process.stdout.write(`${stamp} No cards are set to update automatically.\n`);
      for (const r of reports) {
        const parts = [`${stamp} "${r.show}" (card ${r.cardId}):`];
        parts.push(r.added.length ? `${dryRun ? 'would add' : 'added'} ${r.added.length}: ${r.added.join('; ')}` : 'nothing new');
        if (r.failed.length) parts.push(`failed: ${r.failed.join('; ')}`);
        if (r.notice) parts.push(r.notice);
        if (r.error) parts.push(`error: ${r.error}`);
        process.stdout.write(`${parts.join(' ')}\n`);
      }
      process.exitCode = reports.some(r => r.error || r.failed.length) ? 1 : 0;
      return;
    }
    case 'logout': {
      await app.tokens.signOut();
      process.stderr.write('Signed out.\n');
      return;
    }
    case '-h':
    case '--help':
    case 'help':
      process.stdout.write(HELP);
      return;
    default:
      process.stderr.write(`Unknown command "${command}".\n\n${HELP}`);
      process.exitCode = 2;
  }
}

main(process.argv.slice(2)).catch(error => {
  const info = describeError(error);
  process.stderr.write(`${info.message}${info.hint ? `\n${info.hint}` : ''}\n`);
  process.exit(1);
});

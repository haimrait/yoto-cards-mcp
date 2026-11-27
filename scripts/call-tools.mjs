#!/usr/bin/env node
// Dev helper: runs a list of tool calls against the built server in ONE stdio session,
// following running jobs with get_job until they finish.
//
//   node scripts/call-tools.mjs '[{"name":"list_cards","arguments":{}}]'
//   node scripts/call-tools.mjs calls.json
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const input = process.argv[2] ?? '[]';
const calls = JSON.parse(existsSync(input) ? readFileSync(input, 'utf8') : input);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(root, 'dist/bin/cli.js')],
  env: { ...process.env },
  stderr: 'ignore',
});
const client = new Client({ name: 'call-tools', version: '1' }, { versionNegotiation: { mode: 'auto' } });
await client.connect(transport);

const textOf = result => (result.content ?? []).map(c => c.text ?? '').join('\n');

for (const call of calls) {
  process.stdout.write(`\n=== ${call.name} ${JSON.stringify(call.arguments ?? {})}\n`);
  let result = await client.callTool({ name: call.name, arguments: call.arguments ?? {} }, undefined, { timeout: 300_000 });
  let text = textOf(result);
  process.stdout.write(`${result.isError ? '[isError] ' : ''}${text}\n`);
  const jobId = /"jobId": "([a-f0-9-]+)"/.exec(text)?.[1];
  while (jobId && /^Still working/.test(text)) {
    result = await client.callTool({ name: 'get_job', arguments: { job_id: jobId, wait_seconds: 50 } }, undefined, { timeout: 300_000 });
    text = textOf(result);
    process.stdout.write(`--- get_job ${jobId}\n${text}\n`);
  }
}
await client.close();

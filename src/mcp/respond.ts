import type { CallToolResult } from '@modelcontextprotocol/server';

import { describeError } from '../util/errors.js';
import { log } from '../util/log.js';

/**
 * Tool results lead with one plain sentence (what happened, what to do next)
 * followed by the data as JSON, which every agent can read.
 */
export function ok(summary: string, data?: unknown): CallToolResult {
  const text = data === undefined ? summary : `${summary}\n\n${JSON.stringify(data, null, 2)}`;
  return { content: [{ type: 'text', text }] };
}

/** A result with a picture the agent can look at (and the parent sees in clients that show images). */
export function okWithImage(summary: string, png: Buffer, data?: unknown): CallToolResult {
  const text = data === undefined ? summary : `${summary}\n\n${JSON.stringify(data, null, 2)}`;
  return {
    content: [
      { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
      { type: 'text', text },
    ],
  };
}

export function fail(error: unknown, tool: string): CallToolResult {
  const info = describeError(error);
  if (info.code === 'internal_error') log.error('tool failed', { tool, error: info.message, stack: (error as Error)?.stack });
  const lines = [`Error (${info.code}): ${info.message}`];
  if (info.hint) lines.push(`What to do: ${info.hint}`);
  return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
}

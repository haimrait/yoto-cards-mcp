/**
 * MCP Apps (`io.modelcontextprotocol/ui`): interactive views a host shows inside
 * the chat. Tools keep returning normal text, so clients without apps are unaffected.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { McpServer, ServerContext } from '@modelcontextprotocol/server';

import { clientCapabilities } from './confirm.js';

export const UI_EXTENSION = 'io.modelcontextprotocol/ui';
export const UI_MIME_TYPE = 'text/html;profile=mcp-app';
export const COVER_PICKER_URI = 'ui://yoto-cards/cover-picker.html';

/** Links a tool to its view. The flat key is for hosts built before `_meta.ui`. */
export const uiToolMeta = (resourceUri: string) => ({ ui: { resourceUri }, 'ui/resourceUri': resourceUri });

export function supportsApps(server: McpServer, ctx: ServerContext): boolean {
  const ui = (clientCapabilities(server, ctx)?.extensions as Record<string, { mimeTypes?: unknown }> | undefined)?.[UI_EXTENSION];
  return Array.isArray(ui?.mimeTypes) && ui.mimeTypes.includes(UI_MIME_TYPE);
}

function viewFile(name: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [join(here, '..', '..', 'assets', 'apps', name), join(here, '..', 'assets', 'apps', name)]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`View ${name} is missing from assets/apps.`);
}

export function registerViews(server: McpServer): void {
  // No `_meta.ui.csp`: the view gets the strictest policy (no network, data: images only).
  server.registerResource(
    'cover-picker',
    COVER_PICKER_URI,
    { title: 'Cover picker', description: 'Tap one of the designed covers.', mimeType: UI_MIME_TYPE },
    async () => ({
      contents: [{ uri: COVER_PICKER_URI, mimeType: UI_MIME_TYPE, text: await readFile(viewFile('cover-picker.html'), 'utf8'), _meta: { ui: { prefersBorder: true } } }],
    }),
  );
}

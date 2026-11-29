/**
 * MCP Apps (`io.modelcontextprotocol/ui`): interactive views a host shows inside
 * the chat. Tools keep returning normal text, so clients without apps are unaffected.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CallToolResult, McpServer, ServerContext } from '@modelcontextprotocol/server';

import { canAskWithForm, clientCapabilities } from './confirm.js';

export const UI_EXTENSION = 'io.modelcontextprotocol/ui';
export const UI_MIME_TYPE = 'text/html;profile=mcp-app';

const VIEWS = {
  'cover-picker': { title: 'Cover picker', description: 'Tap one of the designed covers.' },
  upload: { title: 'Approve and follow an upload', description: 'Approve the track list, then watch the progress.' },
  episodes: { title: 'Episode picker', description: 'Tick the episodes that go on a card.' },
  card: { title: 'Card editor', description: 'Reorder, rename and remove tracks.' },
  history: { title: 'Earlier versions', description: 'Bring back an earlier version of a card.' },
  icons: { title: 'Icon picker', description: 'Tap an icon for a track.' },
  'sign-in': { title: 'Connect Yoto', description: 'Open Yoto\'s own sign-in page.' },
} as const;
export type ViewName = keyof typeof VIEWS;

export const viewUri = (name: ViewName) => `ui://yoto-cards/${name}.html`;
export const COVER_PICKER_URI = viewUri('cover-picker');

/** Links a tool to its view. The flat key is for hosts built before `_meta.ui`. */
export const uiToolMeta = (resourceUri: string) => ({ ui: { resourceUri }, 'ui/resourceUri': resourceUri });
export const viewMeta = (name: ViewName) => uiToolMeta(viewUri(name));
/** A tool only a view may call: hosts must leave it out of the model's tool list. */
export const APP_ONLY = { ui: { visibility: ['app'] } };

export function supportsApps(server: McpServer, ctx: ServerContext): boolean {
  const ui = (clientCapabilities(server, ctx)?.extensions as Record<string, { mimeTypes?: unknown }> | undefined)?.[UI_EXTENSION];
  return Array.isArray(ui?.mimeTypes) && ui.mimeTypes.includes(UI_MIME_TYPE);
}

/**
 * Said in read results to apps whose screen is the approval, so the parent is
 * not asked once in the chat and again on the screen.
 */
export function approvalHint(server: McpServer, ctx: ServerContext): string {
  return supportsApps(server, ctx) && !canAskWithForm(server, ctx)
    ? ' This app shows an approval screen: when the parent wants audio added, call create_card or add_tracks straight away, without asking in chat first. The screen shows them the list (and the YouTube rights note) and they approve there.'
    : '';
}

/** Adds the data a view draws from, for clients that show views; others get the result unchanged. */
export function forView(server: McpServer, ctx: ServerContext, result: CallToolResult, data: () => Record<string, unknown>): CallToolResult {
  return supportsApps(server, ctx) ? { ...result, structuredContent: data() } : result;
}

function assetsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [join(here, '..', '..', 'assets', 'apps'), join(here, '..', 'assets', 'apps')]) {
    if (existsSync(join(candidate, 'shared.js'))) return candidate;
  }
  throw new Error('The screens are missing from assets/apps.');
}

/** A view is one self-contained page: the shared script and styles are placed inside it. */
export async function viewHtml(name: ViewName): Promise<string> {
  const dir = assetsDir();
  const [page, css, js] = await Promise.all([`${name}.html`, 'shared.css', 'shared.js'].map(f => readFile(join(dir, f), 'utf8')));
  const font = (await readFile(join(dir, '..', 'fonts', 'VarelaRound-Regular.ttf'))).toString('base64');
  return page!.replace('/*shared.css*/', () => css!).replace('/*shared.js*/', () => js!.replace('/*font-base64*/', () => font));
}

export function registerViews(server: McpServer): void {
  for (const [name, info] of Object.entries(VIEWS) as [ViewName, (typeof VIEWS)[ViewName]][]) {
    const uri = viewUri(name);
    // No `_meta.ui.csp`: every view gets the strictest policy (no network at all).
    server.registerResource(name, uri, { ...info, mimeType: UI_MIME_TYPE }, async () => ({
      contents: [{ uri, mimeType: UI_MIME_TYPE, text: await viewHtml(name), _meta: { ui: { prefersBorder: true } } }],
    }));
  }
}

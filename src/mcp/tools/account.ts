import { inputRequired, inputResponse, type McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { supportsApps, viewMeta } from '../apps.js';
import { canOpenUrl } from '../confirm.js';
import { ok } from '../respond.js';
import { DESTRUCTIVE, defineTool, READ_ONLY, WRITE } from '../tool.js';

const SCOPE_HELP: Record<string, string> = {
  'user:content:view': 'read Make Your Own cards',
  'user:content:manage': 'create and edit Make Your Own cards, upload audio, icons and covers',
  offline_access: 'stay signed in without logging in again every few hours',
  'family:devices:view': 'see the family\'s players',
  'family:devices:control': 'play, pause, set volume, night light and sleep timer on players',
  'family:devices:manage': 'change player settings such as alarms and volume limits',
};

/** A ready-to-relay explanation when Yoto granted less than the tools need. */
export function missingScopesMessage(missing: string[]): string | undefined {
  if (missing.length === 0) return undefined;
  const list = missing.map(s => `${s} (${SCOPE_HELP[s] ?? 'needed by this server'})`).join('; ');
  return (
    `Signed in, but Yoto did not grant: ${list}. ` +
    'Enable these permissions for this app at https://dashboard.yoto.dev, then call sign_in again so the parent approves them.'
  );
}

async function signedInResult(app: App) {
  const status = await app.tokens.status();
  const warning = missingScopesMessage(status.missingScopes);
  return warning
    ? ok(warning, { signedIn: true, missingScopes: status.missingScopes, granted: status.scope?.split(' ') })
    : ok('Signed in to Yoto. You can continue.', { signedIn: true });
}

export function registerAccountTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'account_status',
    {
      title: 'Yoto account status',
      description: 'Check whether this server is signed in to a Yoto account and ready. Call this first when unsure; it costs nothing.',
      input: z.object({}),
      annotations: READ_ONLY,
    },
    async () => {
      if (!app.config.clientId) {
        return ok('Not ready: YOTO_CLIENT_ID is not configured.', {
          signedIn: false,
          setup: 'Create a free public client at https://dashboard.yoto.dev, add the callback URL http://127.0.0.1:8787/callback, then set YOTO_CLIENT_ID in this server\'s MCP config and restart the app. The ID is not a secret.',
        });
      }
      const status = await app.tokens.status();
      if (!status.signedIn) return ok('Not signed in. Call sign_in to connect a Yoto account.', { signedIn: false });
      const warning = missingScopesMessage(status.missingScopes);
      if (warning) return ok(warning, { signedIn: true, missingScopes: status.missingScopes, granted: status.scope?.split(' ') });
      return ok('Signed in to Yoto.', {
        signedIn: true,
        scopes: status.scope?.split(' '),
        localFiles: app.config.allowLocalFiles ? 'allowed (absolute paths on this computer)' : 'disabled (URLs only)',
      });
    },
  );

  defineTool(
    server,
    'sign_in',
    {
      title: 'Sign in to Yoto',
      description:
        'Start connecting the parent\'s Yoto account. Returns a link for the parent to open and approve. ' +
        'The server catches the approval automatically and this call waits briefly for it; if it returns before the parent finishes, call account_status afterwards. ' +
        'Tell the parent this is the official Yoto login page and that this tool is independent and not made by Yoto.',
      input: z.object({
        open_browser: z.boolean().optional().describe('Also open the link in the default browser of the computer running this server (local use only).'),
        wait_seconds: z.number().int().min(0).max(55).optional().describe('How long to wait for the approval before returning (default 30).'),
        show_link: z.boolean().optional().describe('Give the link as text instead of a button, when the parent sees no button.'),
      }),
      annotations: WRITE,
      meta: viewMeta('sign-in'),
    },
    async ({ open_browser, wait_seconds, show_link }, ctx) => {
      // Where the client can open links itself, it shows the parent the real Yoto address and
      // asks before opening it; the link never passes through the conversation.
      let started: Awaited<ReturnType<typeof app.signIn.begin>> | undefined;
      if (canOpenUrl(server, ctx)) {
        const answer = inputResponse(ctx.mcpReq.inputResponses, 'signin');
        if (answer.kind === 'elicit') {
          if (answer.action !== 'accept') return ok('The parent did not open the Yoto sign-in, so nothing changed. Call sign_in again when they are ready.');
          // The state only says which pending sign-in to wait for; the PKCE verifier never leaves the server.
          const state = ctx.mcpReq.requestState<string>();
          if (state) await app.signIn.wait(state, (wait_seconds ?? 45) * 1000);
          const status = await app.tokens.status();
          if (status.signedIn) return signedInResult(app);
          return ok('Still waiting for the parent to approve on the Yoto page. Once they have, call account_status to confirm.');
        }
        started = await app.signIn.begin();
        if (started.listening) {
          return inputRequired({
            requestState: started.state,
            inputRequests: {
              signin: inputRequired.elicitUrl({
                message: 'Sign in to your Yoto account and approve access for this independent tool (it is not made by Yoto).',
                url: started.url,
              }),
            },
          });
        }
      }

      started ??= await app.signIn.begin();
      if (open_browser) await app.openBrowser(started.url);
      // A screen with a button: the link goes to the parent's screen, not into the conversation.
      if (started.listening && supportsApps(server, ctx) && !show_link) {
        const result = ok(
          'The parent sees a "Connect Yoto" button that opens Yoto\'s own sign-in page. Ask them to tap it, then check account_status when they say they are done. ' +
            'If the button does nothing, call sign_in with open_browser: true; if they see no button, call sign_in with show_link: true.',
        );
        return { ...result, structuredContent: { view: 'sign-in', url: started.url } };
      }
      const instructions = started.listening
        ? 'Ask the parent to open the link in their normal web browser (not a browser inside this app, which cannot come back to this computer) and approve. ' +
          'When they see "Signed in to Yoto" they can close the tab.'
        : `Ask the parent to open the link and approve. The browser will then show an error page at ${app.config.redirectUri}; that is expected. ` +
          'Ask them to copy the full address from the address bar and pass it to finish_sign_in.';
      if (!started.listening) return ok(instructions, { signInUrl: started.url, note: started.listenError });
      const outcome = await app.signIn.wait(started.state, (wait_seconds ?? 30) * 1000);
      if (outcome?.ok) return signedInResult(app);
      if (outcome && !outcome.ok) return ok(`Sign-in did not finish: ${outcome.message}. Call sign_in again for a new link.`);
      return ok(`${instructions} Still waiting: once they approve, call account_status to confirm.`, { signInUrl: started.url });
    },
  );

  defineTool(
    server,
    'finish_sign_in',
    {
      title: 'Finish Yoto sign-in manually',
      description: 'Only needed when sign_in said it could not listen for the approval: pass the full address the browser ended on after the parent approved.',
      input: z.object({ callback_url: z.string().min(10).describe('The full URL from the browser address bar, including ?code=…&state=…') }),
      annotations: WRITE,
    },
    async ({ callback_url }) => {
      await app.signIn.complete(callback_url);
      return signedInResult(app);
    },
  );

  defineTool(
    server,
    'sign_out',
    {
      title: 'Sign out of Yoto',
      description: 'Forget the stored Yoto session on this server. Cards are not affected. Only when the parent asks.',
      input: z.object({}),
      annotations: DESTRUCTIVE,
    },
    async () => {
      await app.tokens.signOut();
      return ok('Signed out. The Yoto session stored on this computer was deleted.');
    },
  );
}

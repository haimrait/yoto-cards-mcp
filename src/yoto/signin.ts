import { createServer, type Server } from 'node:http';

import type { Config } from '../config.js';
import { UserFacingError } from '../util/errors.js';
import { log } from '../util/log.js';
import { buildAuthorizeUrl, createPkcePair, createState, missingClientId, type TokenManager } from './auth.js';

interface Pending {
  verifier: string;
  expiresAt: number;
  settle: (outcome: SignInOutcome) => void;
  done: Promise<SignInOutcome>;
}

export type SignInOutcome = { ok: true } | { ok: false; message: string };

const PENDING_TTL_MS = 10 * 60_000;

const page = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
  `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1d1d1f}h1{font-size:1.4rem}</style></head>` +
  `<body><h1>${title}</h1><p>${body}</p></body></html>`;

/**
 * Local sign-in: a short-lived listener on the registered loopback callback
 * catches Yoto's redirect, so nobody has to copy a code out of the address
 * bar. If the port is taken, `complete()` accepts the pasted callback URL.
 */
export class SignInCoordinator {
  private pending = new Map<string, Pending>();
  private server?: Server;
  private closeTimer?: NodeJS.Timeout;

  constructor(
    private readonly config: Config,
    private readonly tokens: TokenManager,
  ) {}

  async begin(): Promise<{ url: string; state: string; listening: boolean; listenError?: string }> {
    if (!this.config.clientId) throw missingClientId();
    this.sweep();
    const pkce = createPkcePair();
    const state = createState();
    let settle!: (o: SignInOutcome) => void;
    const done = new Promise<SignInOutcome>(resolve => (settle = resolve));
    this.pending.set(state, { verifier: pkce.verifier, expiresAt: Date.now() + PENDING_TTL_MS, settle, done });
    const url = buildAuthorizeUrl(this.config, pkce, state);
    try {
      await this.listen();
      return { url, state, listening: true };
    } catch (error) {
      return { url, state, listening: false, listenError: (error as Error).message };
    }
  }

  async wait(state: string, ms: number): Promise<SignInOutcome | undefined> {
    const pending = this.pending.get(state);
    if (!pending) return undefined;
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([pending.done, new Promise<undefined>(resolve => (timer = setTimeout(() => resolve(undefined), ms)))]);
    clearTimeout(timer);
    return outcome;
  }

  /** Finishes a sign-in from the full callback URL (or its query string) the browser ended on. */
  async complete(callbackUrl: string): Promise<void> {
    let params: URLSearchParams;
    try {
      params = callbackUrl.includes('?') ? new URL(callbackUrl, 'http://127.0.0.1').searchParams : new URLSearchParams(callbackUrl);
    } catch {
      throw new UserFacingError('bad_callback', 'That does not look like the address the browser ended on after approving.');
    }
    await this.handleParams(params);
  }

  private async handleParams(params: URLSearchParams): Promise<void> {
    const error = params.get('error');
    const state = params.get('state') ?? '';
    const pending = this.pending.get(state);
    if (error) {
      pending?.settle({ ok: false, message: params.get('error_description') ?? error });
      this.pending.delete(state);
      throw new UserFacingError('sign_in_denied', `Yoto sign-in was not completed: ${params.get('error_description') ?? error}.`);
    }
    if (!pending || pending.expiresAt < Date.now()) {
      throw new UserFacingError('sign_in_expired', 'That sign-in link expired or was already used.', 'Call sign_in for a fresh link.');
    }
    const code = params.get('code');
    if (!code) throw new UserFacingError('bad_callback', 'The callback address has no code in it.');
    this.pending.delete(state);
    try {
      await this.tokens.exchangeCode(code, pending.verifier);
      pending.settle({ ok: true });
    } catch (err) {
      pending.settle({ ok: false, message: (err as Error).message });
      throw err;
    } finally {
      this.scheduleClose();
    }
  }

  private async listen(): Promise<void> {
    if (this.server?.listening) return;
    const redirect = new URL(this.config.redirectUri);
    const host = redirect.hostname === 'localhost' ? '127.0.0.1' : redirect.hostname.replace(/^\[|\]$/g, '');
    if (!['127.0.0.1', '::1'].includes(host)) {
      throw new Error(`The redirect URI ${this.config.redirectUri} is not a loopback address, so there is nothing local to listen on.`);
    }
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? host}`);
      if (url.pathname !== redirect.pathname) {
        res.writeHead(404).end();
        return;
      }
      this.handleParams(url.searchParams).then(
        () => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Signed in to Yoto', 'You can close this tab and go back to your assistant.')),
        error => {
          const message = String((error as Error).message).replace(/[<>&"]/g, '');
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Sign-in did not finish', message));
        },
      );
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(redirect.port || 80), host, () => resolve());
    });
    server.unref();
    this.server = server;
    log.info('sign-in listener started', { redirectUri: this.config.redirectUri });
    this.scheduleClose(PENDING_TTL_MS);
  }

  private scheduleClose(afterMs = 5_000): void {
    clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => {
      this.sweep();
      if (this.pending.size === 0) {
        this.server?.close();
        this.server = undefined;
      } else this.scheduleClose(PENDING_TTL_MS);
    }, afterMs);
    this.closeTimer.unref();
  }

  private sweep(): void {
    for (const [state, p] of this.pending) {
      if (p.expiresAt < Date.now()) {
        p.settle({ ok: false, message: 'expired' });
        this.pending.delete(state);
      }
    }
  }

  close(): void {
    clearTimeout(this.closeTimer);
    this.server?.close();
  }
}

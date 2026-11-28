import { createHash, randomBytes } from 'node:crypto';

import { type Config, PLAYER_SCOPES } from '../config.js';
import type { Store } from '../storage/store.js';
import { NotSignedInError, UserFacingError } from '../util/errors.js';
import { log } from '../util/log.js';

export type FetchFn = typeof fetch;

export interface StoredTokens {
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope?: string;
  obtainedAt: number;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

export interface PkcePair {
  verifier: string;
  challenge: string;
}

const base64url = (buf: Buffer) => buf.toString('base64url');

export function createPkcePair(): PkcePair {
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function createState(): string {
  return base64url(randomBytes(24));
}

export function buildAuthorizeUrl(config: Config, pkce: PkcePair, state: string): string {
  if (!config.clientId) throw missingClientId();
  const url = new URL('/authorize', config.authBaseUrl);
  url.search = new URLSearchParams({
    audience: 'https://api.yotoplay.com',
    scope: config.scopes.join(' '),
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    state,
  }).toString();
  return url.toString();
}

export function missingClientId(): UserFacingError {
  return new UserFacingError(
    'missing_client_id',
    'YOTO_CLIENT_ID is not set, so the server cannot sign in to Yoto.',
    'Create a free public client at https://dashboard.yoto.dev, register the callback URL ' +
      'http://127.0.0.1:8787/callback, and set YOTO_CLIENT_ID in this server\'s MCP config. The ID is not a secret.',
  );
}

/** Reads `exp` from a JWT without verifying it; used only to schedule refreshes. */
export function jwtExpiry(token: string): number | undefined {
  const payload = token.split('.')[1];
  if (!payload) return undefined;
  try {
    const exp = (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** Reads the granted scopes from a JWT access token (`scope` string or `permissions` list). */
export function jwtScopes(token: string): string | undefined {
  const payload = token.split('.')[1];
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { scope?: unknown; permissions?: unknown };
    if (typeof claims.scope === 'string') return claims.scope;
    if (Array.isArray(claims.permissions)) return claims.permissions.filter(p => typeof p === 'string').join(' ');
  } catch {
    /* not a JWT we can read */
  }
  return undefined;
}

/** Permissions every card tool depends on. */
export const REQUIRED_SCOPES = ['user:content:view', 'user:content:manage'] as const;

/**
 * Required permissions Yoto did not grant. Returns [] when the grant is
 * unknown, so a server that omits `scope` never blocks anyone.
 */
export function missingScopes(tokens: Pick<StoredTokens, 'scope' | 'refreshToken'>, required: readonly string[] = REQUIRED_SCOPES): string[] {
  const missing: string[] = [];
  if (tokens.scope) {
    const granted = new Set(tokens.scope.split(/\s+/));
    for (const scope of required) if (!granted.has(scope)) missing.push(scope);
  }
  if (!tokens.refreshToken) missing.push('offline_access');
  return missing;
}

function toStored(body: TokenResponse, previousRefresh?: string, previousScope?: string): StoredTokens {
  const now = Date.now();
  const expiresAt = body.expires_in ? now + body.expires_in * 1000 : (jwtExpiry(body.access_token) ?? now + 3_600_000);
  const scope = body.scope ?? jwtScopes(body.access_token) ?? previousScope;
  return {
    accessToken: body.access_token,
    // Yoto refresh tokens are single-use: always keep the one that came back.
    refreshToken: body.refresh_token ?? previousRefresh,
    expiresAt,
    ...(scope ? { scope } : {}),
    obtainedAt: now,
  };
}

async function postToken(config: Config, fetchFn: FetchFn, params: Record<string, string>): Promise<TokenResponse> {
  const response = await fetchFn(new URL('/oauth/token', config.authBaseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const err = (body as { error?: string; error_description?: string } | undefined) ?? {};
    const error = new UserFacingError(
      err.error === 'invalid_grant' ? 'invalid_grant' : 'token_request_failed',
      `Yoto sign-in failed: ${err.error_description ?? err.error ?? `HTTP ${response.status}`}`,
      err.error === 'invalid_grant' ? 'The code or session is no longer valid. Call sign_in for a fresh link.' : undefined,
    );
    throw error;
  }
  const parsed = body as TokenResponse | undefined;
  if (!parsed?.access_token) throw new UserFacingError('token_request_failed', 'Yoto returned no access token.');
  return parsed;
}

/**
 * Owns one account's tokens. Refreshes are serialised across processes,
 * because a local install often runs two copies of the server (a desktop app
 * and a CLI agent) against the same token file, and Yoto refresh tokens can
 * only be used once.
 */
export class TokenManager {
  private readonly key: string;

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly fetchFn: FetchFn = fetch,
    private readonly accountId = 'default',
  ) {
    this.key = `accounts/${accountId}/tokens`;
  }

  async exchangeCode(code: string, verifier: string): Promise<StoredTokens> {
    if (!this.config.clientId) throw missingClientId();
    const body = await postToken(this.config, this.fetchFn, {
      grant_type: 'authorization_code',
      client_id: this.config.clientId,
      code,
      code_verifier: verifier,
      redirect_uri: this.config.redirectUri,
    });
    const tokens = toStored(body);
    await this.store.set(this.key, tokens);
    return tokens;
  }

  async status(): Promise<{ signedIn: boolean; expiresAt?: number; scope?: string; missingScopes: string[] }> {
    const tokens = await this.store.get<StoredTokens>(this.key);
    if (!tokens) return { signedIn: false, missingScopes: [] };
    return {
      signedIn: true,
      expiresAt: tokens.expiresAt,
      ...(tokens.scope ? { scope: tokens.scope } : {}),
      missingScopes: missingScopes(tokens, [...REQUIRED_SCOPES, ...(this.config.playerControl ? PLAYER_SCOPES : [])]),
    };
  }

  async signOut(): Promise<void> {
    await this.store.delete(this.key);
  }

  /** Returns a token valid for at least another minute, refreshing if needed. */
  async getAccessToken(forceRefresh = false): Promise<string> {
    const current = await this.store.get<StoredTokens>(this.key);
    if (!current) throw new NotSignedInError();
    if (!forceRefresh && current.expiresAt - Date.now() > 60_000) return current.accessToken;

    return this.store.withLock(`refresh-${this.accountId}`, async () => {
      // Another process may have refreshed while we waited for the lock.
      const latest = await this.store.get<StoredTokens>(this.key);
      if (!latest) throw new NotSignedInError();
      const rotatedElsewhere = latest.accessToken !== current.accessToken;
      if (rotatedElsewhere && latest.expiresAt - Date.now() > 60_000) return latest.accessToken;
      if (!latest.refreshToken) {
        await this.store.delete(this.key);
        throw new NotSignedInError('The Yoto session expired and cannot be renewed.');
      }
      if (!this.config.clientId) throw missingClientId();
      try {
        const body = await postToken(this.config, this.fetchFn, {
          grant_type: 'refresh_token',
          client_id: this.config.clientId,
          refresh_token: latest.refreshToken,
        });
        const tokens = toStored(body, latest.refreshToken, latest.scope);
        await this.store.set(this.key, tokens);
        log.info('yoto token refreshed', { accountId: this.accountId });
        return tokens.accessToken;
      } catch (error) {
        if (error instanceof UserFacingError && error.code === 'invalid_grant') {
          await this.store.delete(this.key);
          throw new NotSignedInError('The Yoto session was revoked or expired.');
        }
        throw error;
      }
    });
  }
}

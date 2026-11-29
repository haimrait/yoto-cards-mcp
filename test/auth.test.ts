import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildAuthorizeUrl, createPkcePair, jwtScopes, missingScopes, TokenManager } from '../src/yoto/auth.js';
import { FileStore } from '../src/storage/store.js';
import { NotSignedInError } from '../src/util/errors.js';
import { makeTestApp } from './fakes.js';

describe('PKCE and authorize URL', () => {
  it('derives the S256 challenge from the verifier', () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
  });

  it('builds the Yoto authorize URL', async () => {
    const { config } = await makeTestApp();
    const url = new URL(buildAuthorizeUrl(config, createPkcePair(), 'st8'));
    expect(url.origin + url.pathname).toBe('https://login.fake/authorize');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toContain('offline_access');
    // Only cards and icons: nothing that reaches the family's players.
    expect(url.searchParams.get('scope')).not.toContain('family:');
    expect(url.searchParams.get('audience')).toBe('https://api.yotoplay.com');
    expect(url.searchParams.get('state')).toBe('st8');
  });
});

describe('missingScopes', () => {
  it('names the permissions the tools need but Yoto did not grant', () => {
    expect(missingScopes({ scope: 'family:library:view family:library:manage', refreshToken: 'r' })).toEqual(['user:content:view', 'user:content:manage']);
    expect(missingScopes({ scope: 'openid user:content:view user:content:manage' })).toEqual(['offline_access']);
    expect(missingScopes({ scope: 'openid offline_access user:content:view user:content:manage', refreshToken: 'r' })).toEqual([]);
    // Unknown grant: never block.
    expect(missingScopes({ refreshToken: 'r' })).toEqual([]);
  });

  it('flags manage-without-view, which Yoto rejects on reads', () => {
    expect(missingScopes({ scope: 'user:content:manage offline_access', refreshToken: 'r' })).toEqual(['user:content:view']);
  });

  it('reads scopes from the access token when the response has none', () => {
    const jwt = `x.${Buffer.from(JSON.stringify({ scope: 'openid user:content:manage' })).toString('base64url')}.y`;
    expect(jwtScopes(jwt)).toBe('openid user:content:manage');
    const perms = `x.${Buffer.from(JSON.stringify({ permissions: ['family:library:view'] })).toString('base64url')}.y`;
    expect(jwtScopes(perms)).toBe('family:library:view');
  });
});

describe('TokenManager', () => {
  it('refreshes an expiring token once, even when asked concurrently, and keeps the rotated refresh token', async () => {
    const { app, fake, store } = await makeTestApp();
    await store.set('accounts/default/tokens', { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 1000, obtainedAt: Date.now() });
    const tokens = await Promise.all([app.tokens.getAccessToken(), app.tokens.getAccessToken(), app.tokens.getAccessToken()]);
    expect(new Set(tokens)).toEqual(new Set(['access-2']));
    expect(fake.refreshCalls).toBe(1);
    expect(await store.get('accounts/default/tokens')).toMatchObject({ refreshToken: 'refresh-2' });
  });

  it('signs out cleanly when the refresh token was revoked', async () => {
    const { app, store } = await makeTestApp();
    await store.set('accounts/default/tokens', { accessToken: 'a', refreshToken: 'stolen', expiresAt: 0, obtainedAt: 0 });
    await expect(app.tokens.getAccessToken()).rejects.toBeInstanceOf(NotSignedInError);
    expect(await store.get('accounts/default/tokens')).toBeUndefined();
  });

  it('serialises refreshes across two managers sharing a token file', async () => {
    const { config, fake } = await makeTestApp();
    const dir = await mkdtemp(join(tmpdir(), 'yoto-lock-'));
    const storeA = new FileStore(dir);
    const storeB = new FileStore(dir);
    await storeA.set('accounts/default/tokens', { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: 0, obtainedAt: 0 });
    const a = new TokenManager(config, storeA, fake.fetch as typeof fetch);
    const b = new TokenManager(config, storeB, fake.fetch as typeof fetch);
    const [ta, tb] = await Promise.all([a.getAccessToken(), b.getAccessToken()]);
    expect(ta).toBe('access-2');
    expect(tb).toBe('access-2');
    expect(fake.refreshCalls).toBe(1);
  });

  it('exchanges an authorization code', async () => {
    const { app } = await makeTestApp({}, false);
    await app.tokens.exchangeCode('good-code', 'verifier');
    expect(await app.tokens.status()).toMatchObject({ signedIn: true });
    await expect(app.tokens.exchangeCode('bad', 'v')).rejects.toThrow(/sign-in failed/);
  });
});

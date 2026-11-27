import { describe, expect, it } from 'vitest';

import { makeTestApp } from './fakes.js';

describe('local sign-in', () => {
  it('catches the browser redirect on the loopback callback', async () => {
    const { app } = await makeTestApp({ redirectUri: 'http://127.0.0.1:18787/callback' }, false);
    const started = await app.signIn.begin();
    expect(started.listening).toBe(true);
    const state = new URL(started.url).searchParams.get('state')!;

    const page = await fetch(`http://127.0.0.1:18787/callback?code=good-code&state=${state}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toMatch(/Signed in to Yoto/);
    await expect(app.signIn.wait(started.state, 1000)).resolves.toBeUndefined(); // already settled and removed
    expect(await app.tokens.status()).toMatchObject({ signedIn: true });

    const replay = await fetch(`http://127.0.0.1:18787/callback?code=good-code&state=${state}`);
    expect(replay.status).toBe(400);
    app.signIn.close();
  });

  it('accepts a pasted callback URL when it cannot listen', async () => {
    const { app } = await makeTestApp({ redirectUri: 'http://127.0.0.1:18788/callback' }, false);
    const started = await app.signIn.begin();
    const state = new URL(started.url).searchParams.get('state')!;
    await app.signIn.complete(`http://127.0.0.1:18788/callback?code=good-code&state=${state}`);
    expect(await app.tokens.status()).toMatchObject({ signedIn: true });
    await expect(app.signIn.complete(`http://127.0.0.1:18788/callback?code=good-code&state=forged`)).rejects.toThrow(/expired or was already used/);
    app.signIn.close();
  });

  it('reports a denied approval', async () => {
    const { app } = await makeTestApp({ redirectUri: 'http://127.0.0.1:18789/callback' }, false);
    const started = await app.signIn.begin();
    const state = new URL(started.url).searchParams.get('state')!;
    await expect(app.signIn.complete(`?error=access_denied&error_description=User%20said%20no&state=${state}`)).rejects.toThrow(/User said no/);
    app.signIn.close();
  });
});

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/app.js';
import { type Config, loadConfig } from '../src/config.js';
import { MemoryStore } from '../src/storage/store.js';
import type { StoredTokens } from '../src/yoto/auth.js';

type Json = Record<string, any>;

/**
 * An in-memory stand-in for api.yotoplay.com and login.yotoplay.com, just
 * faithful enough for the server's flows. It records every request.
 */
export class FakeYoto {
  cards = new Map<string, Json>();
  uploads = new Map<string, { sha256: string; bytes?: number; polls: number }>();
  requests: { method: string; url: string; body?: unknown }[] = [];
  icons = [
    { mediaId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title: 'Dinosaur', publicTags: ['animal', 'trex'], url: 'https://icons/dino.png' },
    { mediaId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', title: 'Rocket', publicTags: ['space'], url: 'https://icons/rocket.png' },
    { mediaId: 'ccccccccccccccccccccccccccccccccccccccccccc', title: 'Moon and stars', publicTags: ['night', 'sleep'], url: 'https://icons/moon.png' },
  ];
  devices = [
    { deviceId: 'dev0000000001', name: 'Bedroom', online: true, deviceType: 'v3' },
    { deviceId: 'dev0000000002', name: 'Kitchen', online: false, deviceType: 'mini' },
  ];
  deviceConfigs = new Map<string, Json>([
    ['dev0000000001', { alarms: ['0000011,0730,c0001,,,5,1'], ambientColour: '#ff0000', nightAmbientColour: '#330000', dayTime: '07:00', nightTime: '19:00', maxVolumeLimit: '16', nightMaxVolumeLimit: '8', clockFace: 'digital-sun', locale: 'en' }],
  ]);
  refreshCalls = 0;
  failNextSave = 0;
  transcodePolls = 1;
  private nextId = 1;

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? safeJson(init.body) : undefined;
    this.requests.push({ method, url: url.toString(), ...(body !== undefined ? { body } : {}) });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

    if (url.host === 'login.fake') {
      const form = new URLSearchParams(String(init.body));
      if (form.get('grant_type') === 'authorization_code') {
        return form.get('code') === 'good-code'
          ? json(200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, scope: 'user:content:view user:content:manage user:icons:manage offline_access' })
          : json(400, { error: 'invalid_grant', error_description: 'bad code' });
      }
      this.refreshCalls++;
      const n = this.refreshCalls + 1;
      return form.get('refresh_token') === `refresh-${n - 1}`
        ? json(200, { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600 })
        : json(400, { error: 'invalid_grant', error_description: 'refresh token reused' });
    }

    if (url.host === 'upload.fake') {
      const id = url.pathname.slice(1);
      const upload = this.uploads.get(id);
      if (!upload || method !== 'PUT') return new Response('nope', { status: 404 });
      upload.bytes = (init.body as Blob).size;
      return new Response(null, { status: 200 });
    }

    const path = url.pathname;
    if (path === '/content/mine' && method === 'GET') {
      return json(200, { cards: [...this.cards.values()].map(c => ({ cardId: c.cardId, title: c.title, updatedAt: c.updatedAt, metadata: c.metadata })) });
    }
    if (path === '/content' && method === 'POST') {
      if (this.failNextSave > 0) {
        this.failNextSave--;
        return json(500, { error: { code: 'server', message: 'boom' } });
      }
      const card = structuredClone(body) as Json;
      if (card.cardId && !this.cards.has(card.cardId)) return json(400, { error: { code: 'bad-request', message: 'Deleted card cannot be restored' } });
      card.cardId ??= `c${String(this.nextId++).padStart(4, '0')}`;
      card.updatedAt = new Date().toISOString();
      this.cards.set(card.cardId, card);
      return json(200, { card });
    }
    const contentMatch = /^\/content\/([A-Za-z0-9]+)$/.exec(path);
    if (contentMatch) {
      const card = this.cards.get(contentMatch[1]!);
      if (!card) return json(404, { error: { code: 'not-found', message: `Card ${contentMatch[1]} does not exist.` } });
      if (method === 'DELETE') {
        this.cards.delete(card.cardId);
        return json(200, { status: 'ok' });
      }
      return json(200, { card });
    }
    if (path === '/media/transcode/audio/uploadUrl') {
      const sha256 = url.searchParams.get('sha256')!;
      const existing = [...this.uploads.entries()].find(([, u]) => u.sha256 === sha256);
      if (existing) return json(200, { upload: { uploadId: existing[0], uploadUrl: null } });
      const id = `up${this.uploads.size + 1}`;
      this.uploads.set(id, { sha256, polls: 0 });
      return json(200, { upload: { uploadId: id, uploadUrl: `https://upload.fake/${id}` } });
    }
    const transcodeMatch = /^\/media\/upload\/(\w+)\/transcoded$/.exec(path);
    if (transcodeMatch) {
      const upload = this.uploads.get(transcodeMatch[1]!);
      if (!upload) return json(404, { error: { code: 'not-found', message: 'no upload' } });
      upload.polls++;
      if (upload.polls <= this.transcodePolls - 1) return json(200, { transcode: { transcodedSha256: null } });
      return json(200, {
        transcode: { transcodedSha256: `t${upload.sha256.slice(0, 40)}`, transcodedInfo: { duration: 120, fileSize: upload.bytes ?? 1000, channels: 2, format: 'mp3' } },
      });
    }
    if (path === '/device-v2/devices/mine') return json(200, { devices: this.devices });
    const configMatch = /^\/device-v2\/(\w+)\/config$/.exec(path);
    if (configMatch) {
      const id = configMatch[1]!;
      if (method === 'PUT') {
        this.deviceConfigs.set(id, (body as Json).config);
        return json(200, { status: 'ok' });
      }
      return json(200, { device: { deviceId: id, config: this.deviceConfigs.get(id) ?? {} } });
    }
    if (path === '/media/displayIcons/user/yoto') return json(200, { displayIcons: this.icons });
    if (path === '/media/displayIcons/user/me/upload' && method === 'POST') {
      if (!(init.body instanceof Blob) || init.body instanceof FormData) return json(400, { error: { code: 'bad-request', message: 'A binary image file is required' } });
      return json(200, { displayIcon: { mediaId: 'uploadediconuploadediconuploadediconuploade', new: true } });
    }
    if (path === '/media/coverImage/user/me/upload' && method === 'POST') {
      return json(200, { coverImage: { mediaId: 'cov1', mediaUrl: 'https://media.fake/cover1.png' } });
    }
    return json(404, { error: { code: 'not-found', message: `fake has no route ${method} ${path}` } });
  };

  addCard(title: string, trackTitles: string[]): string {
    const cardId = `c${String(this.nextId++).padStart(4, '0')}`;
    this.cards.set(cardId, {
      cardId,
      title,
      userId: 'u1',
      content: {
        chapters: trackTitles.map((t, i) => ({
          key: String(i + 1).padStart(2, '0'),
          title: t,
          overlayLabel: String(i + 1),
          display: { icon16x16: null },
          tracks: [{ key: '01', title: t, trackUrl: `yoto:#${'x'.repeat(43)}`, type: 'audio', format: 'mp3', duration: 60, fileSize: 1000, overlayLabel: String(i + 1) }],
          customField: 'keep-me',
        })),
        config: { resumeTimeout: 2592000 },
      },
      metadata: { description: 'A test card' },
    });
    return cardId;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function makeTestApp(overrides: Partial<Config> = {}, signedIn = true) {
  const fake = new FakeYoto();
  const dataDir = await mkdtemp(join(tmpdir(), 'yoto-test-'));
  const config: Config = {
    ...loadConfig({}),
    clientId: 'test-client',
    authBaseUrl: 'https://login.fake',
    apiBaseUrl: 'https://api.fake',
    dataDir,
    allowLocalFiles: true,
    allowPrivateNetwork: false,
    redirectUri: 'http://127.0.0.1:18787/callback',
    ...overrides,
  };
  const store = new MemoryStore();
  if (signedIn) {
    await store.set('accounts/default/tokens', {
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: Date.now() + 3_600_000,
      obtainedAt: Date.now(),
    } satisfies StoredTokens);
  }
  const opened: string[] = [];
  const openBrowser = async (url: string) => (opened.push(url), true);
  const app = createApp(config, { store, fetch: fake.fetch as typeof fetch, emojiSource: fakeEmojiSource, openBrowser });
  return { app, fake, store, config, dataDir, opened };
}

/** A red circle for every emoji except the "no artwork" one (❓ U+2753). */
export const fakeEmojiSource = async (filename: string) =>
  filename === 'emoji_u2753.svg'
    ? undefined
    : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><circle cx="64" cy="64" r="56" fill="#e53935"/><rect x="40" y="56" width="48" height="16" fill="#ffffff"/></svg>';

/** Writes a small file that sniffs as MP3 (ID3 header) and returns its path. */
export async function writeMp3(dir: string, name: string, size = 4096): Promise<string> {
  const bytes = new Uint8Array(size);
  bytes.set([0x49, 0x44, 0x33, 0x04, 0x00]);
  for (let i = 10; i < size; i++) bytes[i] = (i * 31) % 251;
  const path = join(dir, name);
  await writeFile(path, bytes);
  return path;
}

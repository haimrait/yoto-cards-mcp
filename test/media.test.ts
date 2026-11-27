import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assertPublicUrl, isBlockedAddress } from '../src/media/netguard.js';
import { sniff } from '../src/media/sniff.js';
import { prepareAudio, prepareImage, titleFromName } from '../src/media/source.js';
import { writeMp3 } from './fakes.js';

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap(p => (typeof p === 'string' ? [...p].map(c => c.charCodeAt(0)) : p)).concat(new Array(64).fill(0)));

describe('sniff', () => {
  it('recognises audio formats', () => {
    expect(sniff(bytes('ID3'))).toMatchObject({ kind: 'audio', format: 'mp3' });
    expect(sniff(bytes([0xff, 0xfb]))).toMatchObject({ kind: 'audio', format: 'mp3' });
    expect(sniff(bytes([0xff, 0xf1]))).toMatchObject({ kind: 'audio', format: 'aac' });
    expect(sniff(bytes('OggS'))).toMatchObject({ kind: 'audio', format: 'ogg' });
    expect(sniff(bytes('fLaC'))).toMatchObject({ kind: 'audio', format: 'flac' });
    expect(sniff(bytes('RIFF', [0, 0, 0, 0], 'WAVE'))).toMatchObject({ kind: 'audio', format: 'wav' });
    expect(sniff(bytes([0, 0, 0, 0x20], 'ftypM4A '))).toMatchObject({ kind: 'audio', format: 'x-m4a' });
  });

  it('recognises images', () => {
    expect(sniff(bytes([0x89], 'PNG'))).toMatchObject({ kind: 'image', format: 'png' });
    expect(sniff(bytes([0xff, 0xd8, 0xff]))).toMatchObject({ kind: 'image', format: 'jpeg' });
  });

  it('blocks things that are not media', () => {
    expect(sniff(bytes('<!DOCTYPE html>'))).toMatchObject({ kind: 'blocked' });
    expect(sniff(bytes('  <html>'))).toMatchObject({ kind: 'blocked' });
    expect(sniff(bytes('%PDF-1.7'))).toMatchObject({ kind: 'blocked' });
    expect(sniff(bytes('PK', [3, 4]))).toMatchObject({ kind: 'blocked' });
    expect(sniff(bytes([0x7f], 'ELF'))).toMatchObject({ kind: 'blocked' });
    expect(sniff(bytes('MZ'))).toMatchObject({ kind: 'blocked' });
    expect(sniff(bytes('#!/bin/sh'))).toMatchObject({ kind: 'blocked' });
    expect(sniff(bytes('hello world'))).toEqual({ kind: 'unknown' });
  });
});

describe('netguard', () => {
  it('classifies addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0']) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '151.101.1.1', '2606:4700::1111']) expect(isBlockedAddress(ip), ip).toBe(false);
  });

  it('rejects bad and private URLs', () => {
    expect(() => assertPublicUrl('file:///etc/passwd', false)).toThrow(/http and https/);
    expect(() => assertPublicUrl('http://169.254.169.254/latest', false)).toThrow(/private/);
    expect(() => assertPublicUrl('http://[::1]:8080/', false)).toThrow(/private/);
    expect(() => assertPublicUrl('http://localhost/x', false)).toThrow(/local network name/);
    expect(() => assertPublicUrl('https://user:pw@example.com/a.mp3', false)).toThrow(/credentials/);
    expect(assertPublicUrl('https://example.com/a.mp3', false).host).toBe('example.com');
  });
});

describe('titleFromName', () => {
  it('makes readable titles and keeps non-Latin text', () => {
    expect(titleFromName('01_The_Big_Whale.mp3')).toBe('01 The Big Whale');
    expect(titleFromName('%D7%94%D7%A4%D7%99%D7%9C.mp3')).toBe('הפיל');
    expect(titleFromName('')).toBe('Untitled track');
  });
});

describe('prepareAudio', () => {
  let dir: string;
  let base: string;
  const server = createServer((req, res) => {
    if (req.url === '/ep1.mp3') {
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-disposition': 'attachment; filename="Episode One.mp3"' });
      const body = new Uint8Array(5000);
      body.set([0x49, 0x44, 0x33]);
      res.end(body);
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: '/ep1.mp3' }).end();
    } else if (req.url?.startsWith('/hop/')) {
      // A chain like podcast analytics prefixes: /hop/7 → /hop/6 → … → /ep1.mp3
      const n = Number(req.url.slice(5));
      res.writeHead(302, { location: n > 1 ? `/hop/${n - 1}` : '/ep1.mp3' }).end();
    } else if (req.url === '/paywall.mp3') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(`<!doctype html><html>${'x'.repeat(2000)}</html>`);
    } else if (req.url === '/to-metadata') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }).end();
    } else res.writeHead(404).end();
  });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'yoto-media-'));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  const opts = (allowPrivateNetwork: boolean) => ({ tmpDir: join(dir, 'tmp'), allowLocalFiles: true, allowPrivateNetwork });

  it('downloads, follows redirects, hashes and names', async () => {
    const audio = await prepareAudio({ url: `${base}/redirect` }, opts(true));
    expect(audio).toMatchObject({ bytes: 5000, format: 'mp3', mimeType: 'audio/mpeg', suggestedTitle: 'Episode One' });
    expect(audio.sha256).toMatch(/^[a-f0-9]{64}$/);
    await audio.cleanup();
  });

  it('follows podcast-style redirect chains, but not endlessly', async () => {
    const audio = await prepareAudio({ url: `${base}/hop/7` }, opts(true));
    expect(audio.format).toBe('mp3');
    await audio.cleanup();
    await expect(prepareAudio({ url: `${base}/hop/12` }, opts(true))).rejects.toThrow(/Too many redirects/);
  });

  it('refuses a web page served as audio', async () => {
    await expect(prepareAudio({ url: `${base}/paywall.mp3` }, opts(true))).rejects.toThrow(/web page/);
  });

  it('refuses loopback downloads unless allowed', async () => {
    await expect(prepareAudio({ url: `${base}/ep1.mp3` }, opts(false))).rejects.toThrow(/private/);
  });

  it('reads local files and rejects relative paths and non-audio', async () => {
    const mp3 = await writeMp3(dir, 'song.mp3');
    await expect(prepareAudio({ path: mp3 }, opts(false))).resolves.toMatchObject({ format: 'mp3', suggestedTitle: 'song' });
    await expect(prepareAudio({ path: 'song.mp3' }, opts(false))).rejects.toThrow(/absolute/);
    await expect(prepareAudio({ path: mp3 }, { ...opts(false), allowLocalFiles: false })).rejects.toThrow(/does not accept file paths/);
  });

  it('only accepts real images for art', async () => {
    const mp3 = await writeMp3(dir, 'notimage.png');
    await expect(prepareImage({ path: mp3 }, opts(false))).rejects.toThrow(/not a PNG/);
  });
});

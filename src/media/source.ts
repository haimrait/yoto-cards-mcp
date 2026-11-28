import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';

import { fetch as undiciFetch } from 'undici';

import { UserFacingError } from '../util/errors.js';
import { CARD_LIMITS } from '../yoto/types.js';
import { assertPublicUrl, downloadAgent } from './netguard.js';
import { sniff, type SniffResult } from './sniff.js';
import { downloadYoutubeAudio, parseYoutubeUrl, type YoutubeAccess } from './youtube.js';

/** `youtube` is a video link, downloaded with yt-dlp on this computer. */
export type MediaSource = { url: string } | { path: string } | { youtube: string };

export interface SourceOptions {
  tmpDir: string;
  allowLocalFiles: boolean;
  allowPrivateNetwork: boolean;
  /** Absent or disabled where the server is not on the family's own computer. */
  youtube?: YoutubeAccess;
}

export interface PreparedAudio {
  filePath: string;
  sha256: string;
  bytes: number;
  mimeType: string;
  format: string;
  /** A readable title guessed from the file or URL name, for when none was given. */
  suggestedTitle: string;
  cleanup(): Promise<void>;
}

export interface PreparedImage {
  blob: Blob;
  filename: string;
}

/** Podcast analytics prefixes chain several redirects (six is common), each one re-checked. */
const MAX_REDIRECTS = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function describeSource(source: MediaSource): string {
  if ('youtube' in source) return source.youtube;
  return 'url' in source ? source.url : source.path;
}

/** Turns a file or URL name into something fit to show as a track title. */
export function titleFromName(name: string): string {
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    /* keep raw */
  }
  const cleaned = decoded
    .replace(/\.[A-Za-z0-9]{2,5}$/, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[_+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 120) || 'Untitled track';
}

function filenameFromDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header);
  if (star) return basename(star[1]!.trim().replace(/^"|"$/g, ''));
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plain ? basename(plain[1]!.trim()) : undefined;
}

async function guardedFetch(rawUrl: string, opts: SourceOptions, accept: string) {
  let url = assertPublicUrl(rawUrl, opts.allowPrivateNetwork);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let response;
    try {
      response = await undiciFetch(url, {
        redirect: 'manual',
        dispatcher: downloadAgent(opts.allowPrivateNetwork),
        headers: { 'User-Agent': 'cards-for-yoto-mcp/0.1 (+independent tool that works with Yoto)', Accept: accept },
        signal: AbortSignal.timeout(20 * 60_000),
      });
    } catch (error) {
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      if (cause?.code === 'EBLOCKED') throw new UserFacingError('blocked_url', 'That link resolves to a private or local network address, which is not allowed.');
      throw new UserFacingError('download_failed', `Could not download ${url.host}: ${cause?.message ?? (error as Error).message}`);
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new UserFacingError('download_failed', `${url.host} redirected without a destination.`);
      url = assertPublicUrl(new URL(location, url).toString(), opts.allowPrivateNetwork);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new UserFacingError('download_failed', `Downloading from ${url.host} failed with HTTP ${response.status}.`);
    }
    return { response, finalUrl: url };
  }
  throw new UserFacingError('download_failed', 'Too many redirects.');
}

/**
 * Downloads a text document (a feed, a web page, a JSON API answer) with the
 * same network guards as audio, capped in size. Returns the text and the
 * address it finally came from (after redirects).
 */
export async function fetchText(
  rawUrl: string,
  opts: Pick<SourceOptions, 'allowPrivateNetwork'>,
  { maxBytes = 20 * 1024 * 1024, accept = '*/*' }: { maxBytes?: number; accept?: string } = {},
): Promise<{ text: string; finalUrl: URL; contentType: string }> {
  const { response, finalUrl } = await guardedFetch(rawUrl, opts as SourceOptions, accept);
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new UserFacingError('too_large', `That document is over ${Math.round(maxBytes / 1048576)} MB.`);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += (chunk as Uint8Array).length;
    if (total > maxBytes) throw new UserFacingError('too_large', `That document is over ${Math.round(maxBytes / 1048576)} MB.`);
    chunks.push(chunk as Uint8Array);
  }
  return { text: new TextDecoder('utf-8').decode(concat(...chunks)), finalUrl, contentType: response.headers.get('content-type') ?? '' };
}

function rejectUnlessAudio(result: SniffResult, where: string): asserts result is Extract<SniffResult, { kind: 'audio' }> {
  if (result.kind === 'audio') return;
  const why = result.kind === 'blocked' ? result.reason : 'its contents are not a recognised audio format';
  throw new UserFacingError('not_audio', `Refused ${where}: ${why}.`);
}

/** Downloads or opens an audio source, verifies it is audio, and hashes it for upload. */
export async function prepareAudio(source: MediaSource, opts: SourceOptions, signal?: AbortSignal): Promise<PreparedAudio> {
  if ('path' in source) return prepareLocalAudio(source.path, opts);
  if ('youtube' in source) return prepareYoutubeAudio(source.youtube, opts, signal);

  const { response, finalUrl } = await guardedFetch(source.url, opts, 'audio/*,*/*;q=0.5');
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > CARD_LIMITS.maxTrackBytes) {
    await response.body?.cancel();
    throw new UserFacingError('too_large', `That file is ${Math.round(declared / 1048576)} MB; a single Yoto track can be at most 100 MB.`);
  }
  if (!response.body) throw new UserFacingError('download_failed', 'The download had no content.');

  await mkdir(opts.tmpDir, { recursive: true, mode: 0o700 });
  const filePath = join(opts.tmpDir, `${randomUUID()}.download`);
  const handle = await open(filePath, 'wx', 0o600);
  const hash = createHash('sha256');
  let bytes = 0;
  let detected: SniffResult | undefined;
  let head: Uint8Array = new Uint8Array(0);
  try {
    for await (const chunk of response.body) {
      const piece = chunk as Uint8Array;
      if (!detected) {
        head = concat(head, piece);
        if (head.length >= 64) {
          detected = sniff(head);
          rejectUnlessAudio(detected, finalUrl.host);
        }
      }
      bytes += piece.length;
      if (bytes > CARD_LIMITS.maxTrackBytes) {
        throw new UserFacingError('too_large', 'That file is larger than 100 MB, the most a single Yoto track can hold.');
      }
      hash.update(piece);
      await handle.write(piece);
    }
    detected ??= sniff(head);
    rejectUnlessAudio(detected, finalUrl.host);
    if (bytes < 1024) throw new UserFacingError('too_small', 'The download is too small to be a real recording.');
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(filePath, { force: true });
    throw error;
  }
  await handle.close();
  const audio = detected as Extract<SniffResult, { kind: 'audio' }>;

  const name = filenameFromDisposition(response.headers.get('content-disposition')) ?? basename(finalUrl.pathname) ?? 'track';
  return {
    filePath,
    sha256: hash.digest('hex'),
    bytes,
    mimeType: audio.mimeType,
    format: audio.format,
    suggestedTitle: titleFromName(name),
    cleanup: () => rm(filePath, { force: true }),
  };
}

async function prepareLocalAudio(rawPath: string, opts: SourceOptions): Promise<PreparedAudio> {
  if (!opts.allowLocalFiles) {
    throw new UserFacingError('local_files_disabled', 'This server does not accept file paths. Provide a URL instead.');
  }
  if (!isAbsolute(rawPath)) throw new UserFacingError('bad_path', `Use an absolute file path (got "${rawPath}").`);
  const filePath = resolve(rawPath);
  const inspected = await inspectAudioFile(filePath, basename(filePath));
  return { ...inspected, suggestedTitle: titleFromName(basename(filePath)), cleanup: async () => undefined };
}

async function prepareYoutubeAudio(link: string, opts: SourceOptions, signal?: AbortSignal): Promise<PreparedAudio> {
  const { filePath, video } = await downloadYoutubeAudio(parseYoutubeUrl(link), opts.youtube, opts.tmpDir, signal);
  const cleanup = () => rm(filePath, { force: true });
  try {
    const inspected = await inspectAudioFile(filePath, 'that YouTube download');
    return { ...inspected, suggestedTitle: video.title.slice(0, 120), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** Checks a file on disk is audio within Yoto's per-track size, and hashes it. */
async function inspectAudioFile(filePath: string, where: string): Promise<Omit<PreparedAudio, 'suggestedTitle' | 'cleanup'>> {
  const info = await stat(filePath).catch(() => undefined);
  if (!info?.isFile()) throw new UserFacingError('file_not_found', `No file at ${filePath}.`);
  if (info.size > CARD_LIMITS.maxTrackBytes) {
    throw new UserFacingError('too_large', `${where} is ${Math.round(info.size / 1048576)} MB; a single Yoto track can be at most 100 MB.`);
  }
  const handle = await open(filePath, 'r');
  const head = new Uint8Array(64);
  await handle.read(head, 0, 64, 0);
  await handle.close();
  const detected = sniff(head);
  rejectUnlessAudio(detected, where);

  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return { filePath, sha256: hash.digest('hex'), bytes: info.size, mimeType: detected.mimeType, format: detected.format };
}

/** Loads an image for an icon or cover, verifying it really is an image. */
export async function prepareImage(source: { url: string } | { path: string }, opts: SourceOptions): Promise<PreparedImage> {
  let bytes: Uint8Array<ArrayBuffer>;
  let name: string;
  if ('path' in source) {
    if (!opts.allowLocalFiles) throw new UserFacingError('local_files_disabled', 'This server does not accept file paths. Provide a URL instead.');
    if (!isAbsolute(source.path)) throw new UserFacingError('bad_path', `Use an absolute file path (got "${source.path}").`);
    const info = await stat(source.path).catch(() => undefined);
    if (!info?.isFile()) throw new UserFacingError('file_not_found', `No file at ${source.path}.`);
    if (info.size > MAX_IMAGE_BYTES) throw new UserFacingError('too_large', 'Images must be under 10 MB.');
    bytes = new Uint8Array(await readFile(source.path));
    name = basename(source.path);
  } else {
    const { response, finalUrl } = await guardedFetch(source.url, opts, 'image/*');
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of response.body ?? []) {
      total += (chunk as Uint8Array).length;
      if (total > MAX_IMAGE_BYTES) throw new UserFacingError('too_large', 'Images must be under 10 MB.');
      chunks.push(chunk as Uint8Array);
    }
    bytes = concat(...chunks);
    name = basename(finalUrl.pathname) || 'image';
  }
  const detected = sniff(bytes.subarray(0, 64));
  if (detected.kind !== 'image') {
    const why = detected.kind === 'blocked' ? detected.reason : 'it is not a PNG, JPEG, GIF or WebP image';
    throw new UserFacingError('not_image', `Refused that image: ${why}.`);
  }
  const filename = `${titleFromName(name).replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'image'}.${detected.extension}`;
  return { blob: new Blob([bytes], { type: detected.mimeType }), filename };
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';

import * as z from 'zod/v4';

import { sleep } from '../util/async.js';
import { NotSignedInError, UserFacingError, YotoApiError } from '../util/errors.js';
import { log } from '../util/log.js';
import type { FetchFn, TokenManager } from './auth.js';
import {
  type Card,
  CardListItemSchema,
  type CardListItem,
  CardSchema,
  type Device,
  type DeviceConfig,
  DeviceSchema,
  type DisplayIcon,
  DisplayIconSchema,
  type NewCard,
  type Transcode,
  TranscodeSchema,
} from './types.js';

export interface TranscodedAudio {
  sha256: string;
  duration?: number;
  fileSize?: number;
  channels?: 'stereo' | 'mono';
  format?: string;
}

interface RequestOptions {
  method?: string;
  query?: Record<string, string | number | boolean | undefined>;
  json?: unknown;
  body?: RequestInit['body'];
  headers?: Record<string, string>;
  /** Retries are safe for reads and for idempotent writes only. */
  retry?: boolean;
  timeoutMs?: number;
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Writable top-level card fields; server-owned ones (`_id`, `userId`, …) are not sent back. */
const WRITABLE_CARD_FIELDS = ['cardId', 'title', 'content', 'metadata', 'slug'] as const;

export class YotoClient {
  private publicIcons?: { at: number; icons: DisplayIcon[] };

  constructor(
    private readonly apiBaseUrl: string,
    private readonly tokens: TokenManager,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  // ---------- low-level ----------

  private async request<T>(path: string, schema: z.ZodType<T>, options: RequestOptions = {}): Promise<T> {
    const raw = await this.requestRaw(path, options);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      log.warn('unexpected yoto response shape', { path, issues: parsed.error.issues.slice(0, 5) });
      throw new UserFacingError('unexpected_response', `Yoto returned an unexpected response for ${path}.`);
    }
    return parsed.data;
  }

  private async requestRaw(path: string, options: RequestOptions = {}): Promise<unknown> {
    const method = options.method ?? 'GET';
    const retry = options.retry ?? method === 'GET';
    const maxAttempts = retry ? 4 : 1;
    let authRetried = false;

    for (let attempt = 1; ; attempt++) {
      const url = new URL(path, this.apiBaseUrl);
      for (const [k, v] of Object.entries(options.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
      const token = await this.tokens.getAccessToken();
      const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json', ...options.headers };
      let body = options.body;
      if (options.json !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(options.json);
      }

      let response: Response;
      try {
        response = await this.fetchFn(url, { method, headers, body, signal: AbortSignal.timeout(options.timeoutMs ?? 60_000) });
      } catch (error) {
        if (attempt < maxAttempts) {
          await sleep(backoff(attempt));
          continue;
        }
        throw new UserFacingError('network_error', `Could not reach Yoto: ${(error as Error).message}`);
      }

      if (response.status === 401 && !authRetried) {
        // A token can be revoked before its expiry; refresh once and retry.
        authRetried = true;
        await this.tokens.getAccessToken(true).catch(error => {
          throw error instanceof NotSignedInError ? error : new NotSignedInError();
        });
        continue;
      }

      if (RETRYABLE.has(response.status) && attempt < maxAttempts) {
        const retryAfter = Number(response.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 30_000) : backoff(attempt));
        continue;
      }

      const text = await response.text();
      const data = text ? safeJson(text) : undefined;
      if (!response.ok) {
        const message = (data as { error?: { message?: string } } | undefined)?.error?.message ?? `HTTP ${response.status}`;
        throw new YotoApiError(response.status, `Yoto API ${method} ${path} failed: ${message}`, data);
      }
      return data;
    }
  }

  // ---------- cards ----------

  async listCards(): Promise<CardListItem[]> {
    const data = await this.request('/content/mine', z.looseObject({ cards: z.array(CardListItemSchema).default([]) }));
    return data.cards;
  }

  async getCard(cardId: string): Promise<Card> {
    const data = await this.request(`/content/${encodeURIComponent(cardId)}`, z.looseObject({ card: CardSchema }));
    return data.card;
  }

  /** Creates a card (no `cardId`) or replaces one (with `cardId`). Returns the saved card. */
  async saveCard(card: NewCard | Card): Promise<Card> {
    const payload: Record<string, unknown> = {};
    for (const field of WRITABLE_CARD_FIELDS) {
      const value = (card as Record<string, unknown>)[field];
      if (value !== undefined) payload[field] = value;
    }
    const data = await this.request('/content', z.looseObject({ card: CardSchema }), { method: 'POST', json: payload, retry: false });
    return data.card;
  }

  async deleteCard(cardId: string): Promise<void> {
    await this.requestRaw(`/content/${encodeURIComponent(cardId)}`, { method: 'DELETE', retry: true });
  }

  // ---------- audio ----------

  /**
   * Uploads one local audio file and waits for Yoto to transcode it.
   * Identical files are deduplicated by Yoto via the SHA-256.
   */
  async uploadAudio(
    filePath: string,
    sha256: string,
    mimeType: string,
    opts: { normalizeVolume?: boolean; onPhase?: (phase: 'uploading' | 'transcoding') => void; signal?: AbortSignal } = {},
  ): Promise<TranscodedAudio> {
    const upload = await this.request(
      '/media/transcode/audio/uploadUrl',
      z.looseObject({ upload: z.looseObject({ uploadId: z.string(), uploadUrl: z.string().nullable().optional() }) }),
      { query: { sha256, filename: basename(filePath) } },
    );
    const { uploadId, uploadUrl } = upload.upload;

    if (uploadUrl) {
      opts.onPhase?.('uploading');
      const blob = await openAsBlob(filePath, { type: mimeType });
      const put = await this.fetchFn(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType },
        body: blob,
        signal: opts.signal ?? AbortSignal.timeout(15 * 60_000),
      });
      if (!put.ok) throw new UserFacingError('upload_failed', `Uploading audio to Yoto failed (HTTP ${put.status}).`);
    }

    opts.onPhase?.('transcoding');
    const transcode = await this.waitForTranscode(uploadId, opts.normalizeVolume ?? false, opts.signal);
    const info = transcode.transcodedInfo ?? {};
    return {
      sha256: transcode.transcodedSha256!,
      ...(info.duration !== undefined ? { duration: info.duration } : {}),
      ...(info.fileSize !== undefined ? { fileSize: info.fileSize } : {}),
      ...(normalizeChannels(info.channels) ? { channels: normalizeChannels(info.channels)! } : {}),
      ...(info.format ? { format: info.format } : {}),
    };
  }

  private async waitForTranscode(uploadId: string, loudnorm: boolean, signal?: AbortSignal): Promise<Transcode> {
    // Long recordings can take many minutes; poll gently and give up after 30.
    const deadline = Date.now() + 30 * 60_000;
    let delay = 1_000;
    for (;;) {
      signal?.throwIfAborted();
      try {
        const data = await this.request(
          `/media/upload/${encodeURIComponent(uploadId)}/transcoded`,
          z.looseObject({ transcode: TranscodeSchema }),
          { query: { loudnorm } },
        );
        if (data.transcode.transcodedSha256) return data.transcode;
      } catch (error) {
        // Yoto can answer 404 until the transcoder has registered the upload.
        if (!(error instanceof YotoApiError && error.status === 404)) throw error;
      }
      if (Date.now() > deadline) throw new UserFacingError('transcode_timeout', 'Yoto did not finish transcoding the audio within 30 minutes.');
      await sleep(delay, signal);
      delay = Math.min(delay * 1.5, 10_000);
    }
  }

  // ---------- players ----------

  async listDevices(): Promise<Device[]> {
    const data = await this.request('/device-v2/devices/mine', z.looseObject({ devices: z.array(DeviceSchema).default([]) }));
    return data.devices;
  }

  async getDeviceConfig(deviceId: string): Promise<DeviceConfig> {
    const data = await this.request(
      `/device-v2/${encodeURIComponent(deviceId)}/config`,
      z.looseObject({ device: z.looseObject({ config: z.looseObject({}).default({}), name: z.string().optional() }) }),
    );
    return data.device.config as DeviceConfig;
  }

  /** Writes the whole settings object back (Yoto replaces it), so callers pass the latest settings with their change. */
  async updateDeviceConfig(deviceId: string, config: DeviceConfig): Promise<void> {
    await this.requestRaw(`/device-v2/${encodeURIComponent(deviceId)}/config`, { method: 'PUT', json: { deviceId, config }, retry: true });
  }

  // ---------- icons & covers ----------

  async listPublicIcons(): Promise<DisplayIcon[]> {
    if (this.publicIcons && Date.now() - this.publicIcons.at < 6 * 3_600_000) return this.publicIcons.icons;
    const data = await this.request(
      '/media/displayIcons/user/yoto',
      z.looseObject({ displayIcons: z.array(DisplayIconSchema).default([]) }),
    );
    this.publicIcons = { at: Date.now(), icons: data.displayIcons };
    return data.displayIcons;
  }

  async listMyIcons(): Promise<DisplayIcon[]> {
    const data = await this.request(
      '/media/displayIcons/user/me',
      z.looseObject({ displayIcons: z.array(DisplayIconSchema).default([]) }),
    );
    return data.displayIcons;
  }

  /**
   * Uploads an image as a 16x16 display icon. Returns the `yoto:#…` reference.
   * Yoto converts still images itself; animated GIFs must skip that step
   * (`autoConvert: false`, exactly 16x16) or the animation is flattened.
   */
  async uploadIcon(image: Blob, filename: string, opts: { autoConvert?: boolean } = {}): Promise<string> {
    // Yoto wants the raw image bytes; a multipart form is refused ("A binary image file is required").
    const data = await this.request(
      '/media/displayIcons/user/me/upload',
      z.looseObject({ displayIcon: z.looseObject({ mediaId: z.string() }) }),
      {
        method: 'POST',
        query: { autoConvert: opts.autoConvert ?? true, filename: stripExtension(filename) },
        body: image,
        headers: { 'Content-Type': image.type || 'image/png' },
        retry: true,
      },
    );
    return `yoto:#${data.displayIcon.mediaId}`;
  }

  /** Uploads a cover from bytes or lets Yoto fetch it from a URL. Returns the cover URL for `metadata.cover.imageL`. */
  async uploadCover(source: { image: Blob; filename: string } | { imageUrl: string }, coverType: string): Promise<string> {
    const isUrl = 'imageUrl' in source;
    const data = await this.request(
      '/media/coverImage/user/me/upload',
      z.looseObject({ coverImage: z.looseObject({ mediaUrl: z.string() }) }),
      {
        method: 'POST',
        query: {
          autoconvert: true,
          coverType,
          ...(isUrl ? { imageUrl: source.imageUrl } : { filename: stripExtension(source.filename) }),
        },
        ...(isUrl ? {} : { body: source.image, headers: { 'Content-Type': source.image.type || 'image/png' } }),
        retry: true,
      },
    );
    return data.coverImage.mediaUrl;
  }
}

function backoff(attempt: number): number {
  return Math.min(500 * 2 ** (attempt - 1), 8_000) + Math.floor(Math.random() * 250);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function normalizeChannels(value: unknown): 'stereo' | 'mono' | undefined {
  if (value === 'stereo' || value === 'mono') return value;
  if (value === 1) return 'mono';
  if (typeof value === 'number' && value >= 2) return 'stereo';
  return undefined;
}

function stripExtension(name: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,5}$/, '').slice(0, 100) || 'image';
}

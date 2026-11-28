import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access as fileAccess, mkdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';

import { UserFacingError } from '../util/errors.js';
import { CARD_LIMITS } from '../yoto/types.js';

/**
 * YouTube audio through yt-dlp, run on the parent's own computer.
 *
 * Links are reduced to a video or playlist ID and rebuilt, so nothing the
 * agent typed reaches yt-dlp except an 11-character ID. yt-dlp runs without
 * a shell, without the user's yt-dlp config (which could add cookies), and
 * without browser cookies.
 */

export type YoutubeLink = { kind: 'video'; id: string; url: string } | { kind: 'playlist'; id: string; url: string };

export interface YtDlpResult {
  stdout: string;
  stderr: string;
}

/** Runs yt-dlp with the given arguments; rejects with the process's stderr on failure. */
export type YtDlpRunner = (args: string[], opts: { timeoutMs: number; signal?: AbortSignal }) => Promise<YtDlpResult>;

export interface YoutubeAccess {
  enabled: boolean;
  run: YtDlpRunner;
}

const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be']);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const LIST_ID = /^[A-Za-z0-9_-]{10,64}$/;

export function isYoutubeUrl(raw: string): boolean {
  try {
    return HOSTS.has(new URL(raw).hostname.toLowerCase());
  } catch {
    return false;
  }
}

const videoUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const playlistUrl = (id: string) => `https://www.youtube.com/playlist?list=${id}`;

/**
 * Reads a YouTube link. `prefer: 'playlist'` returns the playlist when a
 * watch link also names one (for listing); otherwise the video wins.
 */
export function parseYoutubeUrl(raw: string, prefer: 'video' | 'playlist' = 'video'): YoutubeLink {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UserFacingError('bad_youtube_link', `"${raw}" is not a link.`);
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new UserFacingError('bad_youtube_link', 'YouTube links start with https://.');
  if (!HOSTS.has(host)) throw new UserFacingError('bad_youtube_link', `${host} is not YouTube.`);

  const segments = url.pathname.split('/').filter(Boolean);
  let video: string | undefined;
  if (host === 'youtu.be') video = segments[0];
  else if (segments[0] === 'watch') video = url.searchParams.get('v') ?? undefined;
  else if (['shorts', 'live', 'embed', 'v'].includes(segments[0] ?? '')) video = segments[1];
  const list = url.searchParams.get('list') ?? undefined;

  const validList = list && LIST_ID.test(list) ? list : undefined;
  if (validList && (prefer === 'playlist' || !video)) return { kind: 'playlist', id: validList, url: playlistUrl(validList) };
  if (video && VIDEO_ID.test(video)) return { kind: 'video', id: video, url: videoUrl(video) };
  throw new UserFacingError(
    'bad_youtube_link',
    'That YouTube link is not a video or a playlist.',
    'Open the video (or the playlist) on YouTube and copy its link. Channel pages are not supported.',
  );
}

/** Common install places, because desktop apps start servers with a short PATH. */
function searchDirs(env: NodeJS.ProcessEnv): string[] {
  const fromPath = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const extra =
    process.platform === 'win32'
      ? [join(env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links')]
      : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', join(homedir(), '.local', 'bin'), join(homedir(), '.deno', 'bin')];
  return [...new Set([...fromPath, ...extra])];
}

export async function findYtDlp(configured: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  if (configured) return configured;
  const name = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  for (const dir of searchDirs(env)) {
    const candidate = join(dir, name);
    if (await fileAccess(candidate, constants.X_OK).then(() => true, () => false)) return candidate;
  }
  return undefined;
}

export const INSTALL_HINT =
  'Install yt-dlp, then restart the app. Mac: `brew install yt-dlp` (it brings Deno along). ' +
  'Windows: `winget install yt-dlp.yt-dlp DenoLand.Deno`. Linux: see github.com/yt-dlp/yt-dlp. ' +
  'To read YouTube, yt-dlp also needs Deno, or Node 22 or newer. ' +
  'If yt-dlp is installed somewhere unusual, set YOTO_YTDLP_PATH to the program.';

/** The real runner: finds yt-dlp once, and runs it with a PATH that also reaches Deno or Node. */
export function ytDlpRunner(configuredPath: string | undefined): YtDlpRunner {
  let binary: Promise<string | undefined> | undefined;
  return async (args, { timeoutMs, signal }) => {
    binary ??= findYtDlp(configuredPath);
    const path = await binary;
    if (!path) {
      binary = undefined; // look again next time, in case it was just installed
      throw new UserFacingError('youtube_unavailable', 'YouTube audio needs yt-dlp, which is not installed on this computer.', INSTALL_HINT);
    }
    const env = { ...process.env, PATH: [dirname(path), ...searchDirs(process.env)].join(delimiter) };
    return new Promise((resolve, reject) => {
      execFile(path, args, { env, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true, ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
        if (error) reject(Object.assign(new Error(String(stderr || error.message)), { stderr: String(stderr), killed: error.killed, code: error.code }));
        else resolve({ stdout: String(stdout), stderr: String(stderr) });
      });
    });
  };
}

/**
 * yt-dlp runs JavaScript from YouTube. It uses Deno by default (sandboxed from
 * files and network); this also allows Node as a fallback when Deno is missing.
 * Our own Node is named by path unless we run inside another app's binary.
 */
const NODE_RUNTIME = /^node(\.exe)?$/i.test(basename(process.execPath)) ? `node:${process.execPath}` : 'node';

const BASE_ARGS = ['--ignore-config', '--no-cookies-from-browser', '--no-update', '--no-warnings', '--no-progress', '--js-runtimes', NODE_RUNTIME];

/** Turns yt-dlp's error output into something a parent can act on. */
export function explainYtDlpError(error: unknown): UserFacingError {
  if (error instanceof UserFacingError) return error;
  const e = error as { stderr?: string; message?: string; killed?: boolean; name?: string };
  if (e.name === 'AbortError') return new UserFacingError('cancelled', 'Cancelled.');
  if (e.killed) return new UserFacingError('youtube_timeout', 'YouTube took too long to answer.', 'Try again in a few minutes.');
  const text = `${e.stderr ?? ''}\n${e.message ?? ''}`;
  const line = /ERROR:\s*(?:\[[^\]]+\]\s*)?(?:[A-Za-z0-9_-]+:\s*)?(.+)/.exec(text)?.[1]?.trim();
  const lower = text.toLowerCase();
  if (lower.includes('confirm your age') || lower.includes('age-restricted')) {
    return new UserFacingError('youtube_age_restricted', 'That video is age-restricted, so it cannot be used.');
  }
  if (lower.includes('not a bot') || lower.includes('http error 429')) {
    return new UserFacingError('youtube_blocked', 'YouTube is asking this computer to prove it is not a bot, so it refused the download.', 'Wait a while and try again.');
  }
  if (lower.includes('private video') || lower.includes('video unavailable') || lower.includes('has been removed') || lower.includes('does not exist')) {
    return new UserFacingError('youtube_unavailable_video', `That video or playlist is not available${line ? ` (${line})` : ''}.`);
  }
  if (lower.includes('http error 403')) {
    return new UserFacingError(
      'youtube_outdated',
      'YouTube refused the download. This almost always means yt-dlp is out of date.',
      'Update yt-dlp (Mac: `brew upgrade yt-dlp`, or `pip install -U yt-dlp` if it was installed with pip), then try again.',
    );
  }
  if (lower.includes('no such option')) {
    return new UserFacingError('youtube_outdated', 'This yt-dlp is too old to use.', 'Update yt-dlp (Mac: `brew upgrade yt-dlp`, or `pip install -U yt-dlp`), then try again.');
  }
  if (lower.includes('requested format is not available')) {
    return new UserFacingError('youtube_no_audio', 'YouTube offers no usable audio for that video.');
  }
  if (lower.includes('no supported javascript runtime') || lower.includes('js runtime') || lower.includes('deno')) {
    return new UserFacingError('youtube_unavailable', 'To read YouTube, yt-dlp needs Deno or Node 22 or newer, and found neither.', INSTALL_HINT);
  }
  return new UserFacingError('youtube_failed', `yt-dlp could not read that: ${line ?? 'unknown error'}.`, 'If this keeps happening, update yt-dlp (YouTube changes often).');
}

export interface YoutubeVideo {
  id: string;
  title: string;
  url: string;
  seconds?: number;
  channel?: string;
  license?: string;
  thumbnail?: string;
  live?: boolean;
}

export interface YoutubeListing {
  kind: 'video' | 'playlist';
  title: string;
  channel?: string;
  /** Total videos in the playlist, when YouTube says. */
  total?: number;
  videos: YoutubeVideo[];
}

type RawEntry = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ') : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);

function toVideo(e: RawEntry): YoutubeVideo | undefined {
  const id = str(e.id);
  if (!id || !VIDEO_ID.test(id)) return undefined;
  const seconds = num(e.duration);
  const channel = str(e.channel) ?? str(e.uploader);
  const license = str(e.license);
  const thumbnails = Array.isArray(e.thumbnails) ? (e.thumbnails as RawEntry[]) : [];
  const thumbnail = str(e.thumbnail) ?? str(thumbnails[thumbnails.length - 1]?.url);
  const live = e.is_live === true || e.live_status === 'is_live' || e.live_status === 'is_upcoming';
  return {
    id,
    title: str(e.title) ?? 'Untitled video',
    url: videoUrl(id),
    ...(seconds !== undefined ? { seconds } : {}),
    ...(channel ? { channel } : {}),
    ...(license ? { license } : {}),
    ...(thumbnail?.startsWith('https://') ? { thumbnail } : {}),
    ...(live ? { live } : {}),
  };
}

/** Lists a video or a playlist without downloading anything. */
export async function readYoutube(link: YoutubeLink, access: YoutubeAccess, page: { offset: number; limit: number }): Promise<YoutubeListing> {
  assertEnabled(access);
  const args = [...BASE_ARGS, '-J'];
  if (link.kind === 'playlist') args.push('--flat-playlist', '-I', `${page.offset + 1}:${page.offset + page.limit}`);
  else args.push('--no-playlist');
  let raw: RawEntry;
  try {
    raw = JSON.parse((await access.run([...args, '--', link.url], { timeoutMs: 120_000 })).stdout) as RawEntry;
  } catch (error) {
    if (error instanceof SyntaxError) throw new UserFacingError('youtube_failed', 'yt-dlp returned something unreadable.');
    throw explainYtDlpError(error);
  }
  if (link.kind === 'video') {
    const video = toVideo(raw);
    if (!video) throw new UserFacingError('youtube_failed', 'yt-dlp did not describe that video.');
    return { kind: 'video', title: video.title, ...(video.channel ? { channel: video.channel } : {}), videos: [video] };
  }
  const entries = Array.isArray(raw.entries) ? (raw.entries as RawEntry[]) : [];
  const channel = str(raw.channel) ?? str(raw.uploader);
  const total = num(raw.playlist_count);
  return {
    kind: 'playlist',
    title: str(raw.title) ?? 'YouTube playlist',
    ...(channel ? { channel } : {}),
    ...(total !== undefined ? { total } : {}),
    videos: entries.map(toVideo).filter((v): v is YoutubeVideo => Boolean(v)),
  };
}

function assertEnabled(access: YoutubeAccess | undefined): asserts access is YoutubeAccess {
  if (!access?.enabled) {
    throw new UserFacingError(
      'youtube_disabled',
      'YouTube audio is only available when this server runs on the family\'s own computer.',
      'Download the audio another way, or use a podcast feed or a direct audio link.',
    );
  }
}

/** Stereo AAC (itag 140) first: Yoto plays stereo, and it is the smallest good-quality choice. */
const AUDIO_FORMAT = '140/bestaudio[ext=m4a][audio_channels<=2]/bestaudio[ext=m4a]';

/**
 * Downloads one video's audio as M4A into `dir`. Returns the file and the
 * video's details; refuses live streams and videos over Yoto's track limits.
 */
export async function downloadYoutubeAudio(
  link: YoutubeLink,
  access: YoutubeAccess | undefined,
  dir: string,
  signal?: AbortSignal,
): Promise<{ filePath: string; video: YoutubeVideo }> {
  assertEnabled(access);
  if (link.kind !== 'video') throw new UserFacingError('bad_youtube_link', 'Add the videos of a playlist one by one: list them with read_youtube first.');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const filePath = join(dir, `${randomUUID()}.m4a`);
  const args = [
    ...BASE_ARGS,
    '--no-playlist',
    '-f', AUDIO_FORMAT,
    '--max-filesize', `${Math.floor(CARD_LIMITS.maxTrackBytes / 1048576)}M`,
    '--match-filter', `!is_live & duration <= ${CARD_LIMITS.maxTrackSeconds}`,
    '--no-part', '--no-mtime',
    '-o', filePath.replaceAll('%', '%%'),
    '--print', 'after_move:%(.{id,title,duration,channel,uploader,license,thumbnail,is_live})j',
    '--', link.url,
  ];
  let stdout: string;
  try {
    ({ stdout } = await access.run(args, { timeoutMs: 15 * 60_000, ...(signal ? { signal } : {}) }));
  } catch (error) {
    await rm(filePath, { force: true });
    throw explainYtDlpError(error);
  }
  const line = stdout.trim().split('\n').pop();
  const exists = await fileExists(filePath);
  if (!line || !exists) {
    await rm(filePath, { force: true });
    throw new UserFacingError(
      'youtube_skipped',
      'That video was not downloaded: it is live, longer than 60 minutes, or larger than 100 MB.',
      'Yoto tracks can be at most 60 minutes. Choose a shorter video, or split the audio yourself first.',
    );
  }
  let video: YoutubeVideo | undefined;
  try {
    video = toVideo(JSON.parse(line) as RawEntry);
  } catch {
    /* fall through */
  }
  return { filePath, video: video ?? { id: link.id, title: 'YouTube audio', url: link.url } };
}

const fileExists = (path: string) => fileAccess(path).then(() => true, () => false);

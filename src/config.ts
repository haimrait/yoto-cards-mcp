import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface Config {
  /** Public PKCE client ID registered at https://dashboard.yoto.dev. */
  clientId: string | undefined;
  /** Must exactly match a callback URL registered for the client. */
  redirectUri: string;
  authBaseUrl: string;
  apiBaseUrl: string;
  /** Tokens, backups, job records and temporary downloads live here. */
  dataDir: string;
  /** Local mode only: accept `path` sources from the machine running the server. */
  allowLocalFiles: boolean;
  /** Testing escape hatch: permit downloads from private/loopback addresses. */
  allowPrivateNetwork: boolean;
  scopes: string[];
  /** YouTube audio through yt-dlp. Local mode only, so it follows allowLocalFiles unless set. */
  allowYoutube: boolean;
  /** Where yt-dlp is, when it is not on PATH or in the usual install places. */
  ytDlpPath: string | undefined;
  /** Opt-in: controlling players needs extra Yoto permissions, and apps using them cannot be verified by Yoto. */
  playerControl: boolean;
}

/**
 * Yoto's API only honours scopes the sign-in explicitly asks for: `manage`
 * does not imply `view` in the token, even though the dashboard says it does.
 */
const DEFAULT_SCOPES = ['openid', 'profile', 'offline_access', 'user:content:view', 'user:content:manage', 'user:icons:manage'];
export const PLAYER_SCOPES = ['family:devices:view', 'family:devices:control', 'family:devices:manage'];

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function defaultDataDir(env: NodeJS.ProcessEnv): string {
  const xdg = env.XDG_CONFIG_HOME;
  const at = (name: string) => (xdg ? join(xdg, name) : join(homedir(), `.${name}`));
  const current = at('cards-for-yoto-mcp');
  // Keep using data written under the project's earlier name, so nobody is signed out or loses backups.
  const earlier = at('yoto-cards-mcp');
  return !existsSync(current) && existsSync(earlier) ? earlier : current;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const playerControl = flag(env.YOTO_PLAYER_CONTROL, false);
  const allowLocalFiles = flag(env.YOTO_ALLOW_LOCAL_FILES, true);
  return {
    clientId: env.YOTO_CLIENT_ID?.trim() || undefined,
    redirectUri: env.YOTO_REDIRECT_URI?.trim() || 'http://127.0.0.1:8787/callback',
    authBaseUrl: env.YOTO_AUTH_URL?.trim() || 'https://login.yotoplay.com',
    apiBaseUrl: env.YOTO_API_URL?.trim() || 'https://api.yotoplay.com',
    dataDir: env.YOTO_DATA_DIR?.trim() || defaultDataDir(env),
    allowLocalFiles,
    allowYoutube: flag(env.YOTO_ALLOW_YOUTUBE, allowLocalFiles),
    ytDlpPath: env.YOTO_YTDLP_PATH?.trim() || undefined,
    allowPrivateNetwork: flag(env.YOTO_ALLOW_PRIVATE_NETWORK, false),
    scopes: env.YOTO_SCOPES?.trim() ? env.YOTO_SCOPES.trim().split(/\s+/) : [...DEFAULT_SCOPES, ...(playerControl ? PLAYER_SCOPES : [])],
    playerControl,
  };
}

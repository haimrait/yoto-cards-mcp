import { join } from 'node:path';

import { CardService } from './cards/service.js';
import type { Config } from './config.js';
import { CoverDrafts } from './covers/drafts.js';
import { appleSearch, type PodcastSearch } from './discovery/discover.js';
import { IconDrafts } from './icons/drafts.js';
import { cachedNotoSource, type SvgSource } from './icons/emoji.js';
import { JobManager } from './jobs/jobs.js';
import { Grants } from './mcp/plans.js';
import type { UploadPlan } from './mcp/uploads.js';
import type { SourceOptions } from './media/source.js';
import { type YtDlpRunner, ytDlpRunner } from './media/youtube.js';
import { mqttLink, type PlayerLink } from './players/link.js';
import { PlayerService } from './players/players.js';
import { Profiles } from './profiles/profiles.js';
import { FileStore, type Store } from './storage/store.js';
import { openInBrowser } from './util/browser.js';
import { type FetchFn, TokenManager } from './yoto/auth.js';
import { YotoClient } from './yoto/client.js';
import { SignInCoordinator } from './yoto/signin.js';

/** Everything one account's tools need. Built once per process in local mode. */
export interface App {
  config: Config;
  store: Store;
  tokens: TokenManager;
  client: YotoClient;
  cards: CardService;
  jobs: JobManager;
  signIn: SignInCoordinator;
  sourceOptions: SourceOptions;
  iconDrafts: IconDrafts;
  coverDrafts: CoverDrafts;
  emojiSource: SvgSource;
  profiles: Profiles;
  podcastSearch: PodcastSearch;
  players: PlayerService;
  /** Opens a page in the browser of the computer this server runs on. */
  openBrowser: (url: string) => Promise<boolean>;
  /** Uploads waiting for the parent's tap on screen. */
  plans: Grants<UploadPlan>;
  /** Episodes shown in a picker, keyed by their number on screen. */
  episodeLists: Grants<Record<number, { url: string; title: string }>>;
}

export function createApp(config: Config, overrides: { store?: Store; fetch?: FetchFn; emojiSource?: SvgSource; podcastSearch?: PodcastSearch; playerLink?: PlayerLink; ytDlp?: YtDlpRunner; openBrowser?: App['openBrowser'] } = {}): App {
  const store = overrides.store ?? new FileStore(config.dataDir);
  const fetchFn = overrides.fetch ?? fetch;
  const tokens = new TokenManager(config, store, fetchFn);
  const client = new YotoClient(config.apiBaseUrl, tokens, fetchFn);
  return {
    config,
    store,
    tokens,
    client,
    cards: new CardService(client, store),
    jobs: new JobManager(store),
    signIn: new SignInCoordinator(config, tokens),
    sourceOptions: {
      tmpDir: join(config.dataDir, 'tmp'),
      allowLocalFiles: config.allowLocalFiles,
      allowPrivateNetwork: config.allowPrivateNetwork,
      youtube: { enabled: config.allowYoutube, run: overrides.ytDlp ?? ytDlpRunner(config.ytDlpPath) },
    },
    iconDrafts: new IconDrafts(store),
    coverDrafts: new CoverDrafts(store),
    emojiSource: overrides.emojiSource ?? cachedNotoSource(join(config.dataDir, 'cache', 'noto-emoji')),
    profiles: new Profiles(store),
    podcastSearch: overrides.podcastSearch ?? appleSearch({ allowPrivateNetwork: config.allowPrivateNetwork }),
    openBrowser: overrides.openBrowser ?? openInBrowser,
    plans: new Grants(store, 'uploads'),
    episodeLists: new Grants(store, 'episodes'),
    players: new PlayerService(client, overrides.playerLink ?? mqttLink(() => tokens.getAccessToken()), store),
  };
}

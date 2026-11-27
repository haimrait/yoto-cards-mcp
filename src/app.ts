import { join } from 'node:path';

import { CardService } from './cards/service.js';
import type { Config } from './config.js';
import { JobManager } from './jobs/jobs.js';
import type { SourceOptions } from './media/source.js';
import { FileStore, type Store } from './storage/store.js';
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
}

export function createApp(config: Config, overrides: { store?: Store; fetch?: FetchFn } = {}): App {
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
    },
  };
}
